import { closeSync, constants, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createReferenceCode } from './reference-code.js';
import { dirname, resolve } from 'node:path';
import { DomainError } from '../../errors/domain-error.js';
import type { BookingRecord } from './dto.js';
import type { NewBookingNotification } from './new-booking-notification.js';
import { createBookingDuplicateFingerprint } from './fingerprint.js';

export interface BookingRepository {
  create(record: BookingRecord, duplicateWindowMs?: number): Promise<BookingRecord>;
  createWithResult(record: BookingRecord, duplicateWindowMs?: number, queueNotification?: boolean): Promise<{ booking: BookingRecord; inserted: boolean }>;
  update(record: BookingRecord): Promise<BookingRecord>;
  findByIdempotencyKey(idempotencyKey: string): Promise<BookingRecord | null>;
  findRecentDuplicateFingerprint(fingerprint: string, maxAgeMs: number): Promise<BookingRecord | null>;
  list(): Promise<BookingRecord[]>;
}

export type OperationalVehicle = {
  id: string; registration: string; name: string; fleetType: 'own' | 'external'; enabled: boolean;
};
export type OperationalDriver = {
  id: string; name: string; vehicleId: string; availability: 'available' | 'unavailable';
  lastSeenAt: string; lastChangeAt: string;
};
export type DriverApplication = {
  driverId: string;
  vehicleId: string;
  version: number;
  status: 'pending' | 'approved' | 'corrections' | 'rejected' | 'suspended';
  driverValidUntil: string;
  vehicleValidUntil: string;
  history: Array<{ status: DriverApplication['status']; actorId: string; at: string; reason?: string;
    vehicleId: string; driverValidUntil: string; vehicleValidUntil: string }>;
};
export type OperationReceipt = {
  id: string; bookingId: string; version: number; state: string; appliedAt: string;
};
export type BookingStore = {
  bookings: BookingRecord[];
  idempotencyIndex: Record<string, string>;
  fingerprintIndex?: Record<string, { bookingId: string; createdAt: string }>;
  vehicles?: Record<string, OperationalVehicle>;
  drivers?: Record<string, OperationalDriver>;
  driverApplications?: Record<string, DriverApplication>;
  operations?: Record<string, { digest: string; receipt: OperationReceipt }>;
  pendingSmsAlerts?: Record<string, NewBookingNotification>;
};

const maxReadinessBytes = 16 * 1024 * 1024;

function parseBookingStore(raw: string): BookingStore {
  const parsed = JSON.parse(raw) as Partial<BookingStore>;
  if (!parsed || !Array.isArray(parsed.bookings)) throw new Error('Invalid booking storage');
  return {
    ...parsed,
    bookings: parsed.bookings,
    idempotencyIndex: parsed.idempotencyIndex ?? {},
    fingerprintIndex: parsed.fingerprintIndex ?? {},
  };
}

export class FileBookingRepository implements BookingRepository {
  constructor(private readonly storageFile = resolve(process.cwd(), '.data', 'bookings.json')) {}

  private ensureFile(): void {
    const folder = dirname(this.storageFile);
    if (!existsSync(folder)) mkdirSync(folder, { recursive: true });
    if (!existsSync(this.storageFile)) {
      this.writeStore({ bookings: [], idempotencyIndex: {} });
    }
  }

  private readStore(): BookingStore {
    this.ensureFile();
    return parseBookingStore(readFileSync(this.storageFile, 'utf-8'));
  }

  /** Read an existing store without initializing it or testing writes. */
  async probeReadability(): Promise<boolean> {
    const file = await open(this.storageFile, constants.O_RDONLY | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!file) return false;
    try {
      // Check and read the same descriptor so a concurrent atomic replacement is safe.
      const stats = await file.stat();
      const { size } = stats;
      if (!stats.isFile() || size > maxReadinessBytes) throw new Error('Booking storage cannot be probed');
      const buffer = Buffer.alloc(size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset !== size) throw new Error('Booking storage changed during read');
      parseBookingStore(buffer.toString('utf8', 0, offset));
      return true;
    } finally {
      await file.close();
    }
  }

  private writeStore(store: BookingStore): void {
    const temp = `${this.storageFile}.${randomUUID()}.tmp`;
    const encoded = JSON.stringify(store, null, 2);
    try {
      const fd = openSync(temp, 'wx', 0o600);
      try {
        writeFileSync(fd, encoded, 'utf-8');
        fsyncSync(fd);
      } finally { closeSync(fd); }
      renameSync(temp, this.storageFile);
      const directory = openSync(dirname(this.storageFile), 'r');
      try { fsyncSync(directory); } finally { closeSync(directory); }
      if (readFileSync(this.storageFile, 'utf-8') !== encoded) throw new Error('Booking persistence verification failed');
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
  }

  /** Synchronous read/validate/write: atomic between requests in this API process.
   * The file repository requires one writer process, as before; not a distributed transaction.
   */
  transact<T>(change: (store: BookingStore) => T): T {
    const store = this.readStore();
    const result = change(store);
    this.writeStore(store);
    return result;
  }

  snapshot(): BookingStore { return this.readStore(); }

  async create(record: BookingRecord, duplicateWindowMs?: number): Promise<BookingRecord> {
    return (await this.createWithResult(record, duplicateWindowMs)).booking;
  }

  async createWithResult(record: BookingRecord, duplicateWindowMs?: number, queueNotification = false) {
    const store = this.readStore();
    const idempotencyKey = record.lifecycle.initIdempotencyKey;
    const existingId = store.idempotencyIndex[idempotencyKey];
    const existing = existingId ? store.bookings.find(booking => booking.id === existingId) : undefined;
    const fingerprint = createBookingDuplicateFingerprint(record);
    // Resolve duplicates within the same synchronous write as the request key.
    const matched = existing ?? (fingerprint && duplicateWindowMs !== undefined
      ? this.findRecentDuplicate(store, fingerprint, duplicateWindowMs)
      : null);
    if (matched && ((matched.customerIdentityVerified === true) !== (record.customerIdentityVerified === true)
        || (record.customerIdentityVerified === true && matched.customerId !== record.customerId))) {
      throw new Error('Booking identity scope conflict');
    }
    if (existing) {
      if (fingerprint !== createBookingDuplicateFingerprint(existing)
        || existing.pickup.trim().toLowerCase() !== record.pickup.trim().toLowerCase()
        || existing.destination.trim().toLowerCase() !== record.destination.trim().toLowerCase()
        || existing.scheduleAt !== record.scheduleAt || existing.serviceType !== record.serviceType) {
        throw new DomainError('BOOKING_REQUEST_CONFLICT', 'Deze aanvraagcode hoort bij een andere rit.', 409);
      }
      return { booking: existing, inserted: false };
    }

    store.idempotencyIndex = { ...store.idempotencyIndex, [idempotencyKey]: matched?.id ?? record.id };
    if (matched) {
      this.writeStore(store);
      return { booking: matched, inserted: false };
    }

    const used = new Set(store.bookings.map(booking => booking.referenceCode));
    const referenceCode = used.has(record.referenceCode) ? createReferenceCode(used) : record.referenceCode;
    const saved = referenceCode === record.referenceCode ? record : { ...record, referenceCode };
    store.bookings.unshift(saved);
    if (queueNotification) {
      store.pendingSmsAlerts ??= {};
      store.pendingSmsAlerts[saved.id] = {
        referenceCode: saved.referenceCode,
        scheduleAt: new Date(saved.scheduleAt).toISOString(),
      };
    }
    if (fingerprint) {
      store.fingerprintIndex ??= {};
      store.fingerprintIndex[fingerprint] = { bookingId: record.id, createdAt: record.createdAt };
    }
    this.writeStore(store);
    return { booking: saved, inserted: true };
  }

  async update(record: BookingRecord): Promise<BookingRecord> {
    const store = this.readStore();
    const index = store.bookings.findIndex((booking) => booking.id === record.id);
    if (index === -1) throw new Error('Booking not found');
    store.bookings[index] = record;
    this.writeStore(store);
    return record;
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<BookingRecord | null> {
    const store = this.readStore();
    const id = store.idempotencyIndex[idempotencyKey];
    if (!id) return null;
    return store.bookings.find((b) => b.id === id) ?? null;
  }

  async list(): Promise<BookingRecord[]> {
    const store = this.readStore();
    return [...store.bookings];
  }

  async findRecentDuplicateFingerprint(fingerprint: string, maxAgeMs: number): Promise<BookingRecord | null> {
    return this.findRecentDuplicate(this.readStore(), fingerprint, maxAgeMs);
  }

  private findRecentDuplicate(store: BookingStore, fingerprint: string, maxAgeMs: number): BookingRecord | null {
    const entry = store.fingerprintIndex?.[fingerprint];
    if (!entry) return null;
    const age = Date.now() - new Date(entry.createdAt).getTime();
    if (age > maxAgeMs) return null;
    return store.bookings.find((booking) => booking.id === entry.bookingId) ?? null;
  }
}

export const fileBookingRepository = new FileBookingRepository();
export const bookingRepository: BookingRepository = fileBookingRepository;
