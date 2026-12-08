import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultEtaCalculator } from '../packages/maps/src/eta/eta-calculator.ts';

const route = {
  routeId: 'synthetic-route', tripId: 'synthetic-trip', version: 1, source: 'manual',
  totalDistanceMeters: 2000, totalDurationSeconds: 200,
  segments: [
    { id: 'first', kind: 'enroute', polyline: [{ lat: 51, lng: 4 }, { lat: 51.01, lng: 4 }],
      distanceMeters: 1000, durationSeconds: 100 },
    { id: 'second', kind: 'enroute', polyline: [{ lat: 51.01, lng: 4 }, { lat: 51.02, lng: 4 }],
      distanceMeters: 1000, durationSeconds: 100 },
  ],
};

function calculate({
  lat = 51, lng = 4, observedAt = new Date().toISOString(),
  status = 'on_trip', speedKph, tripRoute = route,
} = {}) {
  const coordinate = { lat, lng };
  return defaultEtaCalculator.calculate({
    route: tripRoute,
    driver: { driverId: 'synthetic-driver', coordinate, speedKph, status },
    telemetry: { coordinate, observedAt },
  });
}

test('a position on the route reflects distance along it, including start and arrival', () => {
  const start = calculate();
  assert.equal(start.progress.completedDistanceMeters, 0);
  assert.equal(start.etaSeconds, 200);
  assert.equal(start.diagnostics.fallbackToRouteDuration, true);

  const middle = calculate({ lat: 51.015, speedKph: 36 });
  assert.equal(Math.round(middle.progress.completedDistanceMeters), 1500);
  assert.equal(middle.progress.currentSegmentId, 'second');
  assert.equal(middle.etaSeconds, 50);
  assert.equal(middle.diagnostics.fallbackToRouteDuration, false);

  assert.equal(calculate({ lat: 51.02 }).etaSeconds, 0);
});

test('ETA stays unavailable when the device or route lacks valid evidence', () => {
  const now = Date.now();
  for (const context of [
    { lng: 4.01 },
    { observedAt: 'invalid' },
    { observedAt: new Date(now - 21_000).toISOString() },
    { observedAt: new Date(now + 5000).toISOString() },
    { status: 'offline' },
    { tripRoute: { ...route, segments: [] } },
    { tripRoute: { ...route, totalDurationSeconds: -1 } },
  ]) {
    const result = calculate(context);
    assert.equal(result.etaSeconds, undefined);
    assert.equal(result.diagnostics.estimatedArrivalAt, undefined);
  }
});
