/** Isolated real HTTP/file tests. All people/trips are synthetic; no external calls. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const apiRequire = createRequire(path.join(root, 'apps/api/package.json'));
const appRequire = createRequire(path.join(root, 'apps/admin/package.json'));
const { build } = createRequire(appRequire.resolve('vite'))('esbuild');
const express = apiRequire('express');
const source = name => JSON.stringify(path.join(root, name));
const bundle = await build({ stdin: { contents: `
export { createBookingFlowService } from ${source('apps/api/src/modules/bookings/service.ts')};
export { createNewBookingNotifier } from ${source('apps/api/src/modules/bookings/new-booking-notification.ts')};
export { createSmsAlertDelivery, usesRecoverableSms } from ${source('apps/api/src/modules/bookings/sms-alert-delivery.ts')};
export { createBookingOperations } from ${source('apps/api/src/modules/bookings/operations.ts')};
export { FileBookingRepository } from ${source('apps/api/src/modules/bookings/repository.ts')};
export { publicRateLimit } from ${source('apps/api/src/routes/v1/public-rate-limit.ts')};
export { respondToMoniRide } from ${source('apps/api/src/routes/v1/moni-ride.routes.ts')};
export { createCustomerBookingRoutes } from ${source('apps/api/src/routes/v1/customer-booking.routes.ts')};
export { realtimeOrchestratorService } from ${source('apps/api/src/services/realtime-orchestrator.service.ts')};
`, resolveDir: root, loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', external: ['express'] });
function load() {
  const module = { exports: {} };
  new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(apiRequire, module, module.exports);
  return module.exports;
}
async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lvtp-booking-http-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, filename: path.join(directory, 'bookings.json') };
}
async function http(t, module, service) {
  const app = express(); app.use(express.json());
  app.use('/api/v1', module.createCustomerBookingRoutes(service));
  app.post('/moni', module.publicRateLimit(8, 30), module.respondToMoniRide);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  return { base, create: (payload, key) => fetch(base + '/bookings', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(payload),
  }) };
}
const payload = { customerName: 'Synthetic integration customer', customerEmail: 'synthetic@example.invalid',
  pickup: 'Synthetic pickup', destination: 'Synthetic destination',
  scheduleAt: '2030-01-01T12:00:00Z', serviceType: 'standard' };

test('public HTTP booking is persisted before projection, retains identity and survives intake replay after assignment', async t => {
  const f = await fixture(t); const m = load();
  const repository = new m.FileBookingRepository(f.filename);
  const service = m.createBookingFlowService(repository);
  const api = await http(t, m, service);
  const response = await api.create(payload, 'synthetic-idempotency-key');
  assert.equal(response.status, 201);
  const body = await response.json();
  const store = JSON.parse(await readFile(f.filename, 'utf8'));
  assert.equal(store.bookings.length, 1);
  const saved = store.bookings[0];
  const projected = m.realtimeOrchestratorService.listBookings()[0];
  assert.equal(projected.id, saved.id);
  assert.equal(projected.code, body.booking.referenceCode);
  assert.equal(projected.scheduledAt, saved.scheduleAt);
  const eventsBefore = projected.lifecycleEventLog.length;
  const duplicate = await api.create(payload, 'synthetic-idempotency-key');
  assert.equal(duplicate.status, 201);
  assert.deepEqual(await duplicate.json(), body);
  assert.equal(projected.lifecycleEventLog.length, eventsBefore);
  m.realtimeOrchestratorService.updateDriverState({ driverId: 'synthetic-driver', state: 'available' });
  m.realtimeOrchestratorService.assignDriver({ bookingId: saved.id, driverId: 'synthetic-driver', driverName: 'Synthetic driver' });
  const version = projected.version;
  await api.create(payload, 'synthetic-idempotency-key');
  assert.equal(projected.assignedDriverId, 'synthetic-driver');
  assert.equal(projected.status, 'assigned');
  assert.equal(projected.version, version);
  assert.equal(m.realtimeOrchestratorService.listBookings().length, 1);
  const tracking = await fetch(api.base + '/tracking/booking/' + encodeURIComponent(saved.referenceCode));
  assert.equal(tracking.status, 200);
  // Tracking remains authoritative JSON, not the separate in-memory assignment.
  assert.deepEqual((await tracking.json()).booking, { referenceCode: saved.referenceCode, status: 'pending' });
});

test('new references are short, collisions are resolved before saving, and legacy codes still track', async t => {
  const f = await fixture(t); const m = load();
  const repository = new m.FileBookingRepository(f.filename);
  const service = m.createBookingFlowService(repository, () => {});
  const first = await service.createBooking(payload, 'synthetic-short-reference');
  const shape = /^\d{5}$/;
  assert.match(first.referenceCode, shape);
  const legacy = { ...first, referenceCode: 'LV-OLDTEST1-4F7DFF' };
  await repository.update(legacy);
  const second = await repository.create({
    ...legacy, id: 'synthetic-reference-collision',
    lifecycle: { ...legacy.lifecycle, initIdempotencyKey: 'synthetic-reference-collision-key' },
  });
  assert.match(second.referenceCode, shape);
  assert.notEqual(second.referenceCode, legacy.referenceCode);
  const api = await http(t, m, service);
  for (const record of [legacy, second]) {
    const response = await fetch(api.base + '/tracking/booking/' + record.referenceCode);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).booking, { referenceCode: record.referenceCode, status: 'pending' });
  }
});

test('fingerprint duplicate also reuses persisted identity; a fresh runtime rebuilds pending intake from disk once', async t => {
  const f = await fixture(t); const m = load();
  const service = m.createBookingFlowService(new m.FileBookingRepository(f.filename));
  const first = await service.createBooking(payload, 'synthetic-first');
  const second = await service.createBooking(payload, 'synthetic-second');
  assert.equal(first.id, second.id);
  assert.equal(m.realtimeOrchestratorService.listBookings().length, 1);
  const restarted = load();
  assert.equal(restarted.realtimeOrchestratorService.listBookings().length, 0);
  const recovered = restarted.createBookingFlowService(new restarted.FileBookingRepository(f.filename));
  await recovered.listBookings();
  assert.equal(restarted.realtimeOrchestratorService.listBookings()[0].id, first.id);
  const count = restarted.realtimeOrchestratorService.listBookings()[0].lifecycleEventLog.length;
  await recovered.listBookings();
  assert.equal(restarted.realtimeOrchestratorService.listBookings()[0].lifecycleEventLog.length, count);
});

test('a deduplicated HTTP intake key still resolves to the same booking after restart and fingerprint expiry', async t => {
  const f = await fixture(t);
  const m = load();
  const repository = new m.FileBookingRepository(f.filename);
  const notifications = [];
  const notify = async event => { notifications.push(event); };
  const api = await http(t, m, m.createBookingFlowService(repository, undefined, notify));
  const original = await api.create(payload, 'synthetic-original-intake');
  assert.equal(original.status, 201);
  const confirmation = await original.json();
  const duplicate = await api.create(payload, 'synthetic-duplicate-intake');
  assert.equal(duplicate.status, 201);
  assert.deepEqual(await duplicate.json(), confirmation);

  const [booked] = await repository.list();
  t.mock.method(Date, 'now', () => Date.parse(booked.createdAt) + 121_000);
  const restarted = load();
  const recoveredRepository = new restarted.FileBookingRepository(f.filename);
  const recovered = await http(t, restarted, restarted.createBookingFlowService(recoveredRepository, undefined, notify));
  const retry = await recovered.create(payload, 'synthetic-duplicate-intake');
  assert.equal(retry.status, 201);
  assert.deepEqual(await retry.json(), confirmation);
  assert.deepEqual(await recoveredRepository.list(), [booked]);
  assert.deepEqual(notifications.map(event => event.referenceCode), [booked.referenceCode]);

  const newRequest = await recovered.create(payload, 'synthetic-intake-after-window');
  assert.equal(newRequest.status, 201);
  const newReference = (await newRequest.json()).booking.referenceCode;
  assert.notEqual(newReference, booked.referenceCode);
  assert.deepEqual(notifications.map(event => event.referenceCode), [booked.referenceCode, newReference]);
});

test('a persisted intake key rejects a different trip after restart', async t => {
  const f = await fixture(t);
  const first = load();
  const api = await http(t, first, first.createBookingFlowService(new first.FileBookingRepository(f.filename)));
  const key = 'synthetic-reused-intake-key';
  const original = await api.create(payload, key);
  assert.equal(original.status, 201);
  const confirmation = await original.json();

  const restarted = load();
  const repository = new restarted.FileBookingRepository(f.filename);
  const recovered = await http(t, restarted, restarted.createBookingFlowService(repository));
  const changedTrip = { ...payload, destination: 'Different synthetic destination' };
  const conflict = await recovered.create(changedTrip, key);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, 'BOOKING_REQUEST_CONFLICT');
  assert.equal((await repository.list()).length, 1);
  assert.deepEqual(await (await recovered.create(payload, key)).json(), confirmation);
  assert.equal((await recovered.create(changedTrip, 'synthetic-new-intake-key')).status, 201);
  assert.equal((await repository.list()).length, 2);
});

test('notification is sent once after atomic intake and stays silent on replay after restart', async t => {
  const f = await fixture(t);
  const m = load();
  const scheduled = { ...payload, scheduleAt: '2030-01-01T13:00:00+01:00' };
  const repository = new m.FileBookingRepository(f.filename);
  const deliveries = [];
  const send = m.createNewBookingNotifier({
    LVTP_N8N_BOOKING_WEBHOOK_URL: 'https://notifier.example.invalid/webhook/lvtp-new-booking',
    LVTP_N8N_BOOKING_WEBHOOK_TOKEN: 'synthetic-token',
  }, async (_url, request) => {
    deliveries.push({ store: await readFile(f.filename, 'utf8'), body: JSON.parse(request.body) });
    return new Response(null, { status: 204 });
  });
  const pending = [];
  const notify = event => {
    const delivery = send(event);
    pending.push(delivery);
    return delivery;
  };
  const service = m.createBookingFlowService(repository, undefined, notify);
  const keys = ['synthetic-concurrent-first', 'synthetic-concurrent-second'];
  const [first, alias, replay] = await Promise.all([...keys, keys[0]].map(key => service.createBooking(scheduled, key)));
  await Promise.all(pending);
  assert.equal(deliveries.length, 1);
  const stored = JSON.parse(deliveries[0].store).bookings;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, first.id);
  assert.deepEqual([alias, replay], [stored[0], stored[0]]);
  assert.deepEqual(deliveries[0].body, { referenceCode: first.referenceCode, scheduleAt: '2030-01-01T12:00:00.000Z' });

  t.mock.method(Date, 'now', () => Date.parse(first.createdAt) + 121_000);
  const restarted = load();
  const recovered = restarted.createBookingFlowService(new restarted.FileBookingRepository(f.filename), undefined, notify);
  for (const key of keys) assert.deepEqual(await recovered.createBooking(scheduled, key), stored[0]);
  assert.deepEqual(await recovered.listBookings(), stored);
  assert.equal(pending.length, 1);

  const next = await recovered.createBooking(scheduled, 'synthetic-new-after-window');
  await Promise.all(pending);
  assert.notEqual(next.id, first.id);
  assert.deepEqual(deliveries.map(({ body }) => body.referenceCode), [first.referenceCode, next.referenceCode]);
});

test('notification failure leaves the booking durable without delaying confirmation', async t => {
  const f = await fixture(t);
  const m = load();
  const delivery = Promise.withResolvers();
  const notify = t.mock.fn(() => delivery.promise);
  const service = m.createBookingFlowService(new m.FileBookingRepository(f.filename), undefined, notify);
  const key = 'synthetic-notification-failure';
  const booked = await service.createBooking(payload, key);
  assert.equal(notify.mock.callCount(), 1);
  delivery.reject(new Error('Synthetic delivery failure'));

  const restarted = load();
  const repository = new restarted.FileBookingRepository(f.filename);
  const recovered = restarted.createBookingFlowService(repository, undefined, notify);
  assert.deepEqual((await repository.list()).map(booking => booking.id), [booked.id]);
  assert.deepEqual(await recovered.getPublicBookingStatus(booked.referenceCode), {
    referenceCode: booked.referenceCode, status: 'pending',
  });
  assert.equal((await recovered.createBooking(payload, key)).id, booked.id);
  assert.equal(notify.mock.callCount(), 1);
});

test('notification is skipped on storage failure and emitted after a successful retry', async t => {
  const f = await fixture(t);
  const m = load();
  const blocker = path.join(f.directory, 'blocked');
  await writeFile(blocker, 'Synthetic obstruction');
  const repository = new m.FileBookingRepository(path.join(blocker, 'bookings.json'));
  const project = t.mock.fn();
  const notify = t.mock.fn(async () => {});
  const service = m.createBookingFlowService(repository, project, notify);
  const key = 'synthetic-retry-after-storage-failure';
  await assert.rejects(service.createBooking(payload, key), { code: 'ENOTDIR' });
  assert.equal(project.mock.callCount(), 0);
  assert.equal(notify.mock.callCount(), 0);

  await rm(blocker);
  const booked = await service.createBooking(payload, key);
  assert.equal((await repository.list())[0].id, booked.id);
  assert.equal(notify.mock.callCount(), 1);
});

test('active assignments reject a second driver and cancellation survives a fresh runtime', async t => {
  const f = await fixture(t);
  const m = load();
  const repository = new m.FileBookingRepository(f.filename);
  const service = m.createBookingFlowService(repository);
  const api = await http(t, m, service);
  assert.equal((await api.create(payload, 'synthetic-assignment-intake')).status, 201);
  const [booked] = await repository.list();

  const admin = { userId: 'synthetic-tower', role: 'admin', status: 'active' };
  const firstDriver = { userId: 'synthetic-driver-one', role: 'driver', status: 'active' };
  const secondDriver = { ...firstDriver, userId: 'synthetic-driver-two' };
  const resolveDriver = async id => ({ id, name: id });
  const now = () => new Date('2026-11-15T12:00:00Z');
  const operations = m.createBookingOperations(repository, resolveDriver, now);
  const own = operations.createVehicle(admin, { registration: 'SYN-1', name: 'Synthetic vehicle one', fleetType: 'own' });
  const external = operations.createVehicle(admin, { registration: 'SYN-2', name: 'Synthetic vehicle two', fleetType: 'external' });
  await operations.presence(firstDriver, { availability: 'available', vehicleId: own.id });
  await operations.presence(secondDriver, { availability: 'available', vehicleId: external.id });
  const assigned = await operations.assign(admin, booked.id,
    { driverId: firstDriver.userId, expectedVersion: 1 }, 'synthetic-first-assignment');
  operations.transition(firstDriver, booked.id,
    { status: 'accepted', expectedVersion: 2 }, 'synthetic-accept-first-assignment');
  await assert.rejects(operations.assign(admin, booked.id,
    { driverId: secondDriver.userId, expectedVersion: 3 }, 'synthetic-attempted-replacement'),
  { status: 409, code: 'BOOKING_ALREADY_ASSIGNED' });
  assert.deepEqual(operations.listBookings(admin)[0].assignment, assigned.booking.assignment);
  assert.deepEqual(operations.listBookings(secondDriver), []);

  const cancellation = { status: 'cancelled', expectedVersion: 3 };
  const cancelKey = 'synthetic-assigned-cancellation';
  const cancelled = operations.transition(admin, booked.id, cancellation, cancelKey);
  const restarted = load();
  const recoveredRepository = new restarted.FileBookingRepository(f.filename);
  const recovered = restarted.createBookingOperations(recoveredRepository, resolveDriver, now);
  const replay = recovered.transition(admin, booked.id, cancellation, cancelKey);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.operation, cancelled.operation);
  assert.deepEqual(replay.booking.transitions.map(entry => entry.to), ['pending', 'assigned', 'accepted', 'cancelled']);
  assert.equal(recovered.ownDriver(firstDriver).status, 'available');

  const recoveredApi = await http(t, restarted, restarted.createBookingFlowService(recoveredRepository));
  const tracking = await fetch(`${recoveredApi.base}/tracking/booking/${booked.referenceCode}`);
  assert.equal(tracking.status, 200);
  assert.deepEqual((await tracking.json()).booking, { referenceCode: booked.referenceCode, status: 'cancelled' });
});

test('projection failure after durable write still acknowledges the booking and retries without duplicate persistence', async t => {
  const f = await fixture(t); const m = load();
  const repository = new m.FileBookingRepository(f.filename);
  let calls = 0;
  const failing = m.createBookingFlowService(repository, booking => {
    assert.ok(booking.id); calls++; throw new Error('Synthetic unavailable projection');
  });
  const api = await http(t, m, failing);
  const response = await api.create(payload, 'synthetic-recovery-key');
  assert.equal(response.status, 201);
  const original = await response.json();
  assert.equal(calls, 1);
  const store = JSON.parse(await readFile(f.filename, 'utf8'));
  const recovered = await m.createBookingFlowService(repository).createBooking(payload, 'synthetic-recovery-key');
  assert.equal(recovered.id, store.bookings[0].id);
  assert.equal(recovered.referenceCode, original.booking.referenceCode);
  assert.equal((await repository.list()).length, 1);
  assert.equal(m.realtimeOrchestratorService.listBookings()[0].id, recovered.id);
});

test('failed persistence never projects, notifies or returns successful HTTP confirmation', async t => {
  const m = load(); let projected = false;
  const notify = t.mock.fn(async () => {});
  const repository = {
    findByIdempotencyKey: async () => null,
    findRecentDuplicateFingerprint: async () => null,
    createWithResult: async () => { throw new Error('Synthetic disk failure'); },
    list: async () => [], update: async () => { throw new Error('unused'); },
  };
  const api = await http(t, m, m.createBookingFlowService(repository, () => { projected = true; }, notify));
  assert.equal((await api.create(payload, 'synthetic-disk-key')).status, 500);
  assert.equal(projected, false);
  assert.equal(notify.mock.callCount(), 0);
  assert.equal(m.realtimeOrchestratorService.listBookings().length, 0);
});

test('rehydration never manufactures an assigned booking without persisted driver identity', async t => {
  const f = await fixture(t); const m = load();
  const repository = new m.FileBookingRepository(f.filename);
  const service = m.createBookingFlowService(repository);
  const booking = await service.createBooking(payload, 'synthetic-old-key');
  booking.status = 'assigned'; booking.lifecycle.state = 'assigned'; await repository.update(booking);
  const restarted = load();
  await restarted.createBookingFlowService(new restarted.FileBookingRepository(f.filename)).listBookings();
  assert.equal(restarted.realtimeOrchestratorService.listBookings().length, 0);
  assert.equal((await repository.list())[0].id, booking.id);
});

test('public tracking uses read-only lookup and bounds requests independently of MONI', async t => {
  const f = await fixture(t);
  const m = load();
  const repository = new m.FileBookingRepository(f.filename);
  let projected = 0;
  const api = await http(t, m, m.createBookingFlowService(repository, () => projected++));
  const result = await (await api.create(payload, 'synthetic-track-limits')).json();
  const tracking = api.base + '/tracking/booking/' + result.booking.referenceCode;
  const initial = await fetch(tracking);
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await initial.json()).booking, result.booking);
  assert.equal(projected, 1, 'tracking must not rebuild operational projections');

  const stored = (await repository.list())[0];
  await repository.update({ ...stored, referenceCode: 'LV-SYNTHETIC-A1B2C3' });
  const legacy = await fetch(api.base + '/tracking/booking/lv-synthetic-a1b2c3');
  assert.equal(legacy.status, 200);
  for (let i = 0; i < 28; i++) {
    assert.equal((await fetch(tracking)).status, 404);
  }
  const throttled = await fetch(tracking);
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) > 0);
  const moniUrl = new URL('/moni', api.base);
  for (let i = 0; i < 8; i++) {
    assert.equal((await fetch(moniUrl, { method: 'POST' })).status, 400);
  }
  assert.equal((await fetch(moniUrl, { method: 'POST' })).status, 429);
});

test('public limiter bounds total budget and resets after its fixed window', () => {
  const m = load();
  let tick = 1000;
  const limiter = m.publicRateLimit(2, 3, () => tick);
  function decision(ip) {
    const res = { statusCode: 429, set() { return this; }, status(status) { this.statusCode = status; return this; }, json() {} };
    limiter({ ip }, res, () => { res.statusCode = 200; });
    return res.statusCode;
  }
  assert.equal(decision('client-a'), 200);
  assert.equal(decision('client-a'), 200);
  assert.equal(decision('client-a'), 429);
  assert.equal(decision('client-b'), 200);
  assert.equal(decision('client-c'), 429);
  tick += 60_000;
  assert.equal(decision('client-a'), 200);
});

test('SMS delivery survives outage and restart without re-queuing the booking', async t => {
  const f = await fixture(t);
  const m = load();
  const endpoint = 'http://127.0.0.1:1234/webhook/lvtp-new-booking-sms';
  assert.equal(m.usesRecoverableSms(endpoint), true);
  assert.equal(m.usesRecoverableSms(endpoint.replace('sms', 'telegram')), false);
  const repository = new m.FileBookingRepository(f.filename);
  const service = m.createBookingFlowService(repository, () => {}, undefined, true);
  const api = await http(t, m, service);
  const created = await api.create(payload, 'synthetic-sms-recovery');
  assert.equal(created.status, 201);
  const { booking } = await created.json();
  assert.deepEqual(Object.values(repository.snapshot().pendingSmsAlerts), [
    { referenceCode: booking.referenceCode, scheduleAt: '2030-01-01T12:00:00.000Z' },
  ]);
  let status = 503;
  const attempts = [];
  const notify = m.createNewBookingNotifier({
    LVTP_N8N_BOOKING_WEBHOOK_URL: endpoint,
    LVTP_N8N_BOOKING_WEBHOOK_TOKEN: 'synthetic-test-token',
  }, async (_url, options) => {
    attempts.push(JSON.parse(options.body));
    return new Response(null, { status });
  });
  await assert.rejects(m.createSmsAlertDelivery(repository, notify), /not acknowledged/);
  const restarted = new m.FileBookingRepository(f.filename);
  assert.equal(Object.keys(restarted.snapshot().pendingSmsAlerts).length, 1);
  status = 204;
  const recovered = m.createSmsAlertDelivery(restarted, notify);
  await Promise.all([recovered(), recovered()]);
  assert.equal((await api.create(payload, 'synthetic-sms-recovery')).status, 201);
  await recovered();
  assert.equal(Object.keys(restarted.snapshot().pendingSmsAlerts).length, 0);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
});
