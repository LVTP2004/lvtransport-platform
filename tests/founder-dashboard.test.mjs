import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
const require = createRequire(path.join(process.cwd(), 'apps/web/package.json'));
const { build } = createRequire(require.resolve('vite'))('esbuild');
const result = await build({ entryPoints: [path.join(process.cwd(), 'apps/web/src/pages/FounderDashboard.tsx')], bundle: true, write: false,
  platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react', 'react/jsx-runtime', 'react-dom/*', 'react-router-dom'], loader: { '.css': 'empty' }, define: { 'import.meta.env': '{"BASE_URL":"/aceptacion-lv/"}' } });
const module = { exports: {} };
new Function('require', 'module', 'exports', 'window', result.outputFiles[0].text)(
  require, module, module.exports, { location: { href: 'https://portal.example.invalid/founder/' } },
);
const { default: Dashboard, completedInPeriod, currentLocations, FounderBookingFares, FounderTripChart } = module.exports;

test('unauthenticated Founder presentation exposes no operator data or implied governance authority', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { StaticRouter } = require('react-router-dom');
  const markup = renderToStaticMarkup(React.createElement(StaticRouter, {
    basename: '/aceptacion-lv/', location: '/aceptacion-lv/founder',
  }, React.createElement(Dashboard)));
  assert.match(markup, /href="\/aceptacion-lv\/admin"/);
  assert.match(markup, /href="\/aceptacion-lv\/"/);
  assert.match(markup, /src="\/aceptacion-lv\/brand\/lv-logo-header.svg"/);
  assert.doesNotMatch(markup, /href="\/(?:admin)?"/);
  for (const label of ['Executive Overview', 'Attention Queue', 'MONI CORE ASSISTANT', 'Not connected', 'Financial source not connected']) assert.ok(markup.includes(label), label);
  assert.ok(markup.includes('No approval provider connected. No decisions can be approved from this view.'));
  assert.match(markup, /Sign in to view completed trips/);
  assert.doesNotMatch(markup, /fd-trip-chart/);
  assert.doesNotMatch(markup, /Leonardo Vannoni|1,248,950|98\.6%|Full Access|Secure · Encrypted · Compliant|\/api\/founder\/assistant/);
  assert.match(markup, /<input[^>]*disabled/);
});

test('ride KPI counts actual completed transitions within the selected period, never scheduled or future completions', () => {
  const now = Date.parse('2026-11-16T12:00:00Z');
  const b = (status, to, occurredAt) => ({ status, transitions: [{ to, occurredAt }] });
  const bookings = [b('completed', 'completed', '2026-11-15T12:00:00Z'), b('pending', 'completed', '2026-11-15T12:00:00Z'),
    b('completed', 'assigned', '2026-11-15T12:00:00Z'), b('completed', 'completed', '2026-10-16T12:00:00Z'),
    b('completed', 'completed', '2026-11-17T12:00:00Z'), b('completed', 'completed', 'invalid')];
  assert.equal(completedInPeriod(bookings, 7, now), 1);
  assert.equal(completedInPeriod(bookings, 90, now), 2);
});

test('Founder trip chart renders one dated, readable value per interval, including zero counts', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const clock = Date.parse('2026-11-16T12:00:00Z');
  const trip = (occurredAt, status = 'completed', to = 'completed') => ({ status, transitions: [{ to, occurredAt }] });
  const bookings = [
    trip('2026-11-09T12:00:00Z'),
    trip('2026-11-14T12:00:00Z'),
    trip('2026-11-16T00:00:00Z'), trip('2026-11-16T12:00:00Z'),
    trip('2026-11-09T11:59:59Z'), trip('2026-11-16T12:00:01Z'), trip('invalid'),
    trip('2026-11-16T11:00:00Z', 'cancelled'),
    trip('2026-11-16T11:00:00Z', 'completed', 'accepted'),
  ];
  const markup = renderToStaticMarkup(React.createElement(FounderTripChart, { bookings, days: 7, clock }));
  assert.match(markup, /^<ol\b[^>]*role="list"[^>]*aria-label="Completed trips by time interval"/);
  const rows = [...markup.matchAll(/<li\b[^>]*>(.*?)<\/li>/g)];
  assert.equal(rows.length, 7);
  for (const [index, count] of [1, 0, 0, 0, 1, 0, 2].entries()) {
    const body = rows[index][1];
    assert.ok(body.includes(`<span aria-hidden="true">${count}</span>`));
    assert.ok(body.includes(`<div aria-hidden="true" style="height:${count * 50}%"></div>`));
    const accessibleValue = body.match(/<span class="sr-only">(.*?)<\/span>/)?.[1];
    const end = `2026-11-${10 + index}T12:00:00.000Z`;
    assert.ok(accessibleValue?.includes(`${count} ${count === 1 ? 'trip' : 'trips'} in the interval ending <time dateTime="${end}">`));
    assert.match(accessibleValue, /November 2026.*<\/time>$/);
  }
});

test('location observations disappear when stale, terminal, invalid or future-dated', () => {
  const now = Date.parse('2026-11-16T12:00:00Z');
  const sample = { status: 'in_progress', location: { lat: 51.2, lng: 4.4, capturedAt: '2026-11-16T11:59:30Z' } };
  assert.equal(currentLocations([sample], now).length, 1);
  assert.equal(currentLocations([sample], now + 120000).length, 0);
  for (const status of ['completed', 'failed', 'cancelled']) assert.equal(currentLocations([{ ...sample, status }], now).length, 0);
  assert.equal(currentLocations([{ ...sample, location: { ...sample.location, lat: 95 } }], now).length, 0);
  assert.equal(currentLocations([{ ...sample, location: { ...sample.location, capturedAt: '2026-11-16T12:05:00Z' } }], now).length, 0);
});

test('Founder lists estimates before capture and distinguishes confirmed revisions from persisted components', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const render = fares => renderToStaticMarkup(React.createElement(FounderBookingFares, { fares }));
  const estimatedFare = { total: 35.25, components: { base: 12, durationCharge: 0 } };
  const fare = { id: 'ride', reference: '12345', estimatedFare, confirmedFare: null };
  const pending = render([fare]);
  assert.match(pending, /12345.*Estimated fare.*Base fare.*Duration charge.*0[.,]00.*Estimated total.*35[.,]25/);
  assert.doesNotMatch(pending, /Distance charge|Confirmed test fare|Captured|Refunded/);
  const revised = render([{ ...fare, confirmedFare: { amountMinor: 4210, revision: 2 } }]);
  assert.match(revised, /Estimated total.*35[.,]25.*Confirmed test fare.*42[.,]10.*Payment revision 2/);
  assert.match(render([{ ...fare, estimatedFare: { total: 35.25, components: {} } }]), /Estimated total.*35[.,]25/);
  assert.match(render(undefined), /Booking fare data is unavailable/);
});
