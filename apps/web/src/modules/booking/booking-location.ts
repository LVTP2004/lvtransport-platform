import { useEffect, useState } from 'react';

const MAX_LOCATION_AGE_MS = 120_000;
const terminalStatuses = new Set(['completed', 'cancelled', 'failed']);

export type BookingLocation = { lat: number; lng: number; capturedAt: string; receivedAt?: string };
type LocatedBooking = { id: string; status: string; location?: BookingLocation | null };

export function useFreshBookingLocations(bookings: LocatedBooking[], refreshFailed: boolean) {
  const [, refreshClock] = useState(0);
  const now = Date.now();
  let nextExpiry = Infinity;
  const locations = new Map<string, BookingLocation>();

  if (!refreshFailed) {
    for (const booking of bookings) {
      const point = booking.location;
      if (!point || terminalStatuses.has(booking.status)) continue;
      const captured = Date.parse(point.capturedAt);
      const received = Date.parse(point.receivedAt ?? point.capturedAt);
      const expiresAt = Math.min(captured, received) + MAX_LOCATION_AGE_MS;
      if (!(expiresAt > now && received <= now && captured <= now + 30_000)
        || !Number.isFinite(point.lat) || Math.abs(point.lat) > 90
        || !Number.isFinite(point.lng) || Math.abs(point.lng) > 180) continue;
      locations.set(booking.id, point);
      nextExpiry = Math.min(nextExpiry, expiresAt);
    }
  }

  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(() => refreshClock(value => value + 1), Math.max(0, nextExpiry - Date.now()));
    return () => clearTimeout(timer);
  }, [nextExpiry]);

  return locations;
}
