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
      export { createDriverGpsService } from './driver/src/modules/tracking/services/driver-gps.service';
      export { BookingOperations } from './admin/src/app/BookingOperations';
      export { useFreshBookingLocations } from './web/src/modules/booking/booking-location';
    `,
    resolveDir: fileURLToPath(apps),
  },
  bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
  external: ['react', 'react/*', 'react-dom', 'react-router-dom'],
  define: { 'import.meta.env': '{}' },
});

function loadOperations(react, navigator) {
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'window', 'navigator', bundle.outputFiles[0].text)(
    name => name === 'react' ? react : appRequire(name), module, module.exports,
    { location: { href: 'https://portal.example.invalid/' } }, navigator,
  );
  return module.exports;
}

test('Drive keeps GPS timeouts recoverable and sends the first position of a new watch', () => {
  let success, failure;
  const cleared = [];
  const navigator = { geolocation: {
    watchPosition(onSuccess, onFailure) { success = onSuccess; failure = onFailure; return 3; },
    clearWatch(id) { cleared.push(id); },
  } };
  const { createDriverGpsService } = loadOperations(React, navigator);
  const gps = createDriverGpsService();
  const sent = [], errors = [];
  const start = () => gps.start(position => sent.push(position), (message, fatal) => errors.push(fatal));
  const position = { timestamp: Date.UTC(2026, 11, 5), coords: { latitude: 51.2, longitude: 4.4 } };
  start();
  failure({ code: 3, PERMISSION_DENIED: 1 });
  success(position);
  success(position);
  failure({ code: 1, PERMISSION_DENIED: 1 });
  assert.deepEqual(errors, [false, true]);
  assert.equal(sent.length, 1);
  gps.stop();
  start();
  success(position);
  assert.equal(sent.length, 2);
  assert.deepEqual(cleared, [3]);
});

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

test('Drive offers the existing LVTransport help channels for the current trip', () => {
  const active = { ...arrived, referenceCode: '12345', customerName: 'Private passenger' };
  const completed = { ...arrived, id: 'completed', status: 'completed', referenceCode: '54321' };
  const markup = renderWithState('DriverOperations', [[active, completed], false]);
  assert.match(markup, /href="tel:\+32466487936"/);
  assert.match(markup, /href="mailto:info@lvtransport.be\?subject=Vraag%20over%20mijn%20rit%2012345"/);
  assert.doesNotMatch(markup, /mailto:[^"]*(54321|Private)/);
  assert.doesNotMatch(renderWithState('DriverOperations', [[completed], false]), /Hulp nodig/);
});

test('Tower offers reassignment before acceptance and gates absence review on the server capability', () => {
  const offered = { ...arrived, id: 'offered', status: 'assigned' };
  const accepted = { ...arrived, id: 'accepted', status: 'accepted' };
  const availableDrivers = [{ id: 'driver-two', name: 'Test driver', status: 'available', vehicleId: 'vehicle-two' }];
  const render = (booking, enabled) =>
    renderWithState('BookingOperations', ['reservations', [booking], enabled, [], availableDrivers]);
  assert.match(render(offered, false), />Reassign driver<\/button>/);
  assert.doesNotMatch(render(accepted, false), />Reassign driver<\/button>/);
  const offline = { id: offered.assignment.driverId, name: 'Assigned driver', status: 'unknown' };
  const renderWithOfflineDriver = booking => renderWithState('BookingOperations',
    ['reservations', [booking], false, [], [...availableDrivers, offline]]);
  assert.match(renderWithOfflineDriver(offered), /has not checked in recently/);
  assert.doesNotMatch(renderWithOfflineDriver(accepted), /has not checked in recently/);
  assert.doesNotMatch(render(offered, false), /has not checked in recently/);
  const underReview = { ...arrived, passengerAbsence: absenceReport };
  assert.match(render(underReview, true), /Confirm absence and cancel/);
  assert.match(render(underReview, true), /Dismiss report/);
  assert.doesNotMatch(render(underReview, true), />Cancel booking<\/button>/);
  assert.doesNotMatch(render(underReview, false), /Confirm absence and cancel|Dismiss report/);
});

test('Tower disables assignment from a stale dispatch snapshot', () => {
  const offered = { ...arrived, status: 'assigned' };
  const drivers = [{ id: 'driver-two', name: 'Test driver', status: 'available', vehicleId: 'vehicle-two' }];
  const states = ['reservations', [offered], false, [], drivers, [], null, { ride: 'driver-two' }];
  const render = refreshError => renderWithState('BookingOperations', [
    ...states, undefined, false, '', '', new Date('2026-11-16T12:00:00Z'), refreshError,
  ]);
  assert.match(render(false), /<button type="button">Reassign driver<\/button>/);
  const stale = render(true);
  assert.match(stale, /Operational data could not be refreshed/);
  assert.match(stale, /<button type="button" disabled="">Reassign driver<\/button>/);
});

test('Drive only confirms GPS receipt for the active session and ignores an older failed send', async () => {
  let onPosition;
  const navigator = { geolocation: {
    watchPosition(callback) { onPosition = callback; return 3; },
    clearWatch() {},
  } };
  const notices = [];
  const effects = [];
  let stateIndex = 0;
  const { DriverOperations } = loadOperations({
    ...React,
    useState(initial) {
      const index = stateIndex++;
      if (index === 0) return React.useState([arrived]);
      if (index === 10) return React.useState({ bookingId: arrived.id, sessionId: 'session' });
      if (index === 11) return [initial, notice => notices.push(notice)];
      return React.useState(initial);
    },
    useEffect(effect) { effects.push(effect); },
  }, navigator);
  const requests = [];
  const client = {
    request(route, { body }) {
      assert.equal(route, '/operations/bookings/ride/location');
      if (body.sharing === false) return Promise.resolve({});
      return new Promise((resolve, reject) => requests.push({ body, resolve, reject }));
    },
  };
  renderToStaticMarkup(createElement(DriverOperations, { client }));
  const stop = effects.at(-1)();
  try {
    const initialTime = Date.UTC(2026, 11, 5);
    const position = offset => onPosition({
      timestamp: initialTime + offset, coords: { latitude: 51.2, longitude: 4.4 },
    });
    const settle = () => new Promise(resolve => setImmediate(resolve));
    position(0);
    requests[0].resolve({ sharing: true, sessionId: 'another-session' });
    await settle();
    assert.match(notices.at(-1), /Locatie kon niet worden bevestigd/);
    position(9000);
    position(18000);
    requests[2].resolve({ sharing: true, sessionId: 'session', location: {
      capturedAt: requests[2].body.position.capturedAt,
      receivedAt: new Date(initialTime + 19000).toISOString(),
    } });
    await settle();
    assert.match(notices.at(-1), /Laatste door de server bevestigde locatie/);
    requests[1].reject(new Error('Older request failed'));
    await settle();
    assert.equal(notices.length, 2);
  } finally {
    stop();
  }
});

test('Tower suppresses coordinates in both the map and reservation row when locations are stale', () => {
  const now = Date.now();
  const stamp = age => new Date(now - age).toISOString();
  const fresh = { lat: 51.2, lng: 4.4, receivedAt: stamp(5000), capturedAt: stamp(10000) };
  const render = (point, refreshError = false, status = 'arrived') =>
    renderWithState('BookingOperations', [
      'reservations', [{ ...arrived, location: point, status }], false, [], [], [], null, {},
      undefined, false, '', '', new Date(), refreshError,
    ]);
  const available = render(fresh);
  assert.match(available, /1 fresh shared positions/);
  assert.match(available, /Driver-reported location/);
  for (const hidden of [
    render({ ...fresh, capturedAt: stamp(121000) }),
    render({ ...fresh, receivedAt: stamp(121000) }),
    render(fresh, true),
    render(fresh, false, 'completed'),
  ]) {
    assert.match(hidden, /No fresh shared positions/);
    assert.doesNotMatch(hidden, /Driver-reported location|51\.20000/);
  }
});

test('the shared location expires at the capture deadline without a new server response', t => {
  const now = Date.UTC(2026, 11, 5);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  let effect;
  let rendersRequested = 0;
  const { useFreshBookingLocations } = loadOperations({
    ...React,
    useState() { return [0, update => { rendersRequested = update(rendersRequested); }]; },
    useEffect(callback) { effect = callback; },
  });
  const point = {
    lat: 51.2,
    lng: 4.4,
    capturedAt: new Date(now - 119000).toISOString(),
    receivedAt: new Date(now).toISOString(),
  };
  const bookings = [{ ...arrived, location: point }];
  assert.equal(useFreshBookingLocations(bookings, false).get(arrived.id), point);
  const cleanup = effect();
  try {
    t.mock.timers.tick(999);
    assert.equal(rendersRequested, 0);
    t.mock.timers.tick(1);
    assert.equal(rendersRequested, 1);
    assert.equal(useFreshBookingLocations(bookings, false).has(arrived.id), false);
  } finally {
    cleanup();
  }
});
