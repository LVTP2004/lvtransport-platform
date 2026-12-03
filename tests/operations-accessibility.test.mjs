import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const apps = new URL('../apps/', import.meta.url);
const appRequire = createRequire(new URL('web/package.json', apps));
const { build } = createRequire(appRequire.resolve('vite'))('esbuild');
const React = appRequire('react');
const { renderToStaticMarkup } = appRequire('react-dom/server');
const { createElement } = React;

const bundle = await build({
  stdin: {
    contents: `
      export { DriverOperations } from './driver/src/app/DriverOperations';
      export { BookingOperations } from './admin/src/app/BookingOperations';
    `,
    resolveDir: fileURLToPath(apps),
  },
  bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
  external: ['react', 'react/*', 'react-dom', 'react-router-dom'],
  define: { 'import.meta.env': '{}' },
});

function loadOperations(react) {
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'window', bundle.outputFiles[0].text)(
    name => name === 'react' ? react : appRequire(name), module, module.exports,
    { location: { href: 'https://portal.example.invalid/' } },
  );
  return module.exports;
}

const client = { request() { assert.fail('rendering fixtures must not make requests'); } };
const tripStates = [
  ['pending', 'Aanvraag ontvangen'],
  ['assigned', 'Toegewezen', 'Accepteer rit'],
  ['accepted', 'Geaccepteerd', 'Onderweg naar ophalen'],
  ['en_route', 'Onderweg naar ophaalpunt', 'Aangekomen'],
  ['arrived', 'Aangekomen bij het ophaalpunt', 'Start rit'],
  ['in_progress', 'Rit bezig', 'Rit afronden'],
  ['completed', 'Afgerond'],
  ['cancelled', 'Geannuleerd'],
  ['failed', 'Niet uitgevoerd'],
  ['future_state', 'Onbekende ritstatus'],
];

test('Drive renders Dutch trip status headings alongside the existing lifecycle actions', () => {
  const bookings = tripStates.map(([status], index) => ({
    id: String(index), referenceCode: String(10000 + index), status,
    pickup: 'Test pickup', destination: 'Test destination',
    scheduleAt: '2026-11-16T12:00:00Z', version: 1, assignment: null,
  }));
  // Effects do not run in the server renderer. Seed the booking state only.
  let seedBookings = true;
  const { DriverOperations } = loadOperations({
    ...React,
    useState(initial) {
      if (seedBookings) {
        assert.deepEqual(initial, []);
        seedBookings = false;
        return React.useState(bookings);
      }
      return React.useState(initial);
    },
  });
  const markup = renderToStaticMarkup(createElement(DriverOperations, { client }));
  assert.match(markup, /^<div\b[^>]*\slang="nl"/);
  const trips = [...markup.matchAll(/<article\b[^>]*>(.*?)<\/article>/g)];
  assert.equal(trips.length, tripStates.length);
  for (const [index, [, label, action]] of tripStates.entries()) {
    const body = trips[index][1];
    assert.ok(body.includes(`<h3>${10000 + index} · ${label}</h3>`), label);
    const actions = [...body.matchAll(/<button\b[^>]*>([^<]+)<\/button>/g)].map(([, text]) => text);
    assert.deepEqual(actions, action === 'Accepteer rit' ? [action, 'Weigeren'] : action ? [action] : []);
  }
});

test('Control Tower scopes English content and controls within a Dutch host', () => {
  const { BookingOperations } = loadOperations(React);
  const markup = renderToStaticMarkup(createElement('main', { lang: 'nl' },
    createElement('h1', null, 'Beheer'),
    createElement(BookingOperations, { client }),
  ));
  assert.match(markup, /^<main lang="nl"><h1>Beheer<\/h1><div\b[^>]*\slang="en"[^>]*>/);
  assert.match(markup, /<nav\b[^>]*\saria-label="Dispatch"/);
  assert.match(markup, /<h2\b[^>]*>Bookings and dispatch<\/h2>/);
  assert.match(markup, /<button\b[^>]*>Refresh<\/button>/);
});

const arrived = {
  id: 'ride', referenceCode: '12345', status: 'arrived', version: 5,
  pickup: 'Test pickup', destination: 'Test destination', scheduleAt: '2026-11-16T12:00:00Z',
  assignment: { driverId: 'driver-one', vehicleId: 'vehicle-one' }, transitions: [],
};
const absenceReport = {
  reason: 'Synthetic absence', reportedBy: 'driver-one', reportedAt: '2026-11-16T12:00:00Z',
};

function renderWithState(component, initialState) {
  // The static renderer skips refresh effects. Seed the data returned by the API.
  let stateIndex = 0;
  const operations = loadOperations({
    ...React,
    useState(initial) { return React.useState(initialState[stateIndex++] ?? initial); },
  });
  return renderToStaticMarkup(createElement(operations[component], { client }));
}

test('Drive shows the absence report only with the server capability and waits for review', () => {
  assert.doesNotMatch(renderWithState('DriverOperations', [[arrived], false]), /Meld afwezige passagier/);
  assert.match(renderWithState('DriverOperations', [[arrived], true]), /Meld afwezige passagier/);
  const underReview = { ...arrived, passengerAbsence: absenceReport };
  const pending = renderWithState('DriverOperations', [[underReview], true]);
  assert.match(pending, /Wacht op Control Tower/);
  assert.doesNotMatch(pending, /Start rit|Meld afwezige passagier/);
  const dismissed = { ...arrived, passengerAbsence: { ...absenceReport, resolution: { decision: 'dismissed' } } };
  assert.match(renderWithState('DriverOperations', [[dismissed], true]), /Start rit/);
});

test('Tower offers reassignment before acceptance and gates absence review on the server capability', () => {
  const offered = { ...arrived, id: 'offered', status: 'assigned' };
  const accepted = { ...arrived, id: 'accepted', status: 'accepted' };
  const availableDrivers = [{ id: 'driver-two', name: 'Test driver', status: 'available', vehicleId: 'vehicle-two' }];
  const render = (booking, enabled) =>
    renderWithState('BookingOperations', ['reservations', [booking], enabled, [], availableDrivers]);
  assert.match(render(offered, false), />Reassign driver<\/button>/);
  assert.doesNotMatch(render(accepted, false), />Reassign driver<\/button>/);
  const underReview = { ...arrived, passengerAbsence: absenceReport };
  assert.match(render(underReview, true), /Confirm absence and cancel/);
  assert.match(render(underReview, true), /Dismiss report/);
  assert.doesNotMatch(render(underReview, true), />Cancel booking<\/button>/);
  assert.doesNotMatch(render(underReview, false), /Confirm absence and cancel|Dismiss report/);
});
