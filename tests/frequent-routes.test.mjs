import assert from 'node:assert/strict';
import test from 'node:test';
import { frequentBookingRoutes } from '../apps/web/src/modules/booking/frequent-routes.ts';

test('Ride ranks repeat journeys by direction, completed count and most recent date', () => {
  const ride = (pickup, destination, day, status = 'completed') =>
    ({ pickup, destination, scheduleAt: `2030-01-${String(day).padStart(2, '0')}T12:00:00Z`, status });
  const result = frequentBookingRoutes([
    ride('Antwerpen  Centraal', 'Zaventem', 2),
    ride(' antwerpen centraal ', 'zaventem', 4),
    ride('Zaventem', 'Antwerpen Centraal', 5),
    ride('Antwerpen Centraal', 'Zaventem', 6, 'cancelled'),
    ride('Gent', 'Brussel', 1),
    ride('Gent', 'Brussel', 7),
    ride('Brussel', 'Gent', 3),
    ride('Brussel', 'Gent', 6),
    ride('Brussel', 'Gent', 7),
    ride('Brussel', 'Gent', 9, 'pending'),
  ]);
  assert.deepEqual(result.map(({ pickup, destination, count }) => ({ pickup, destination, count })), [
    { pickup: 'Brussel', destination: 'Gent', count: 3 },
    { pickup: 'Gent', destination: 'Brussel', count: 2 },
    { pickup: 'antwerpen centraal', destination: 'zaventem', count: 2 },
  ]);
});

test('older completed records without usable addresses do not break Ride', () => {
  const historical = [
    { status: 'completed', pickup: null, destination: 'Zaventem' },
    { status: 'completed', pickup: 'Antwerpen', destination: '  ' },
    { status: 'completed', pickup: 'Antwerpen', destination: 'Gent' },
    { status: 'completed', pickup: 'Antwerpen', destination: 'Gent', scheduleAt: 'unknown' },
    { status: 'completed', pickup: 'Brussel', destination: 'Gent', scheduleAt: '2029-01-01T10:00:00Z' },
    { status: 'completed', pickup: 'Brussel', destination: 'Gent', scheduleAt: '2029-01-02T10:00:00Z' },
  ];
  assert.deepEqual(frequentBookingRoutes(historical).map(route => [route.pickup, route.count]), [
    ['Brussel', 2],
    ['Antwerpen', 2],
  ]);
});
