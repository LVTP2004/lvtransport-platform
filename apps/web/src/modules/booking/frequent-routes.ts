export type BookingRoute = { pickup: string; destination: string };

type Journey = { pickup?: unknown; destination?: unknown; scheduleAt?: unknown; status?: unknown };
type FrequentRoute = BookingRoute & { key: string; count: number; latest: number };

export function frequentBookingRoutes(bookings: Journey[]): FrequentRoute[] {
  const routes = new Map<string, FrequentRoute>();
  const addressKey = (address: string) => address.replace(/\s+/gu, ' ').toLocaleLowerCase('nl-BE').normalize('NFC');
  for (const booking of bookings) {
    if (booking.status !== 'completed' || typeof booking.pickup !== 'string'
      || typeof booking.destination !== 'string') continue;
    const pickup = booking.pickup.trim();
    const destination = booking.destination.trim();
    if (!pickup || !destination) continue;
    const key = JSON.stringify([addressKey(pickup), addressKey(destination)]);
    const scheduled = typeof booking.scheduleAt === 'string' ? Date.parse(booking.scheduleAt) : NaN;
    const latest = Number.isFinite(scheduled) ? scheduled : -Infinity;
    const existing = routes.get(key);
    routes.set(key, existing && existing.latest > latest
      ? { ...existing, count: existing.count + 1 }
      : { key, count: (existing?.count ?? 0) + 1, pickup, destination, latest });
  }
  return [...routes.values()].filter(route => route.count >= 2)
    .sort((a, b) => b.count - a.count || b.latest - a.latest || a.key.localeCompare(b.key, 'nl-BE'))
    .slice(0, 3);
}
