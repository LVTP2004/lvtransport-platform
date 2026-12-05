import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const web = new URL('../apps/web/', import.meta.url);
const appRequire = createRequire(new URL('package.json', web));
const { build } = createRequire(appRequire.resolve('vite'))('esbuild');
const { createElement } = appRequire('react');
const { renderToPipeableStream } = appRequire('react-dom/server');
const { StaticRouter } = appRequire('react-router-dom');

const bundle = await build({
  stdin: {
    contents: `
      export { default as PublicBooking } from './PublicBooking';
      export { default as RideAccess } from './RideAccess';
      export { default as DriverApplication } from './DriverApplication';
      export { RideSupport } from '../modules/booking/RideSupport';
    `,
    resolveDir: fileURLToPath(new URL('src/pages/', web)),
  },
  bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
  external: ['react', 'react/*', 'react-router-dom'],
  define: { 'import.meta.env': '{}' },
});
const module = { exports: {} };
new Function('require', 'module', 'exports', 'window', bundle.outputFiles[0].text)(
  appRequire, module, module.exports, { location: { href: 'https://portal.example.invalid/' } },
);
const { PublicBooking, RideAccess, DriverApplication, RideSupport } = module.exports;

function renderPage(Page, pathname) {
  return new Promise((resolve, reject) => {
    const stream = renderToPipeableStream(
      createElement(StaticRouter, { location: pathname }, createElement(Page)),
      {
        // Wait for Public Booking's lazy account panel to be included in the markup.
        onAllReady() {
          resolve(text(stream.pipe(new PassThrough())));
        },
        onError: reject,
      },
    );
  });
}

function assertOneMain(markup) {
  assert.equal((markup.match(/<main\b|\srole="main"/g) ?? []).length, 1, 'one main landmark');
}

for (const [pathname, Page, title] of [
  ['/ride', RideAccess, 'MONI Ride'],
  ['/booking', PublicBooking, 'Reserveer uw rit'],
]) {
  test(`${pathname} renders one main and a named account section`, async () => {
    const markup = await renderPage(Page, pathname);
    assert.match(markup, /Mijn reserveringen/);
    assertOneMain(markup);
    assert.deepEqual([...markup.matchAll(/<h1\b[^>]*>([^<]+)<\/h1>/g)].map(([, heading]) => heading), [title]);
    const headingId = markup.match(/<h2\b[^>]*\sid="([^"]+)"[^>]*>Mijn reserveringen<\/h2>/)?.[1];
    assert.ok(headingId, 'the account panel has a secondary heading with an ID');
    assert.ok((markup.match(/<section\b[^>]*>/g) ?? []).some(section => section.includes(`aria-labelledby="${headingId}"`)),
      'the account section is named by its heading');
  });
}

test('public booking fields render explicit names and the submit button retains its text', async () => {
  const markup = await renderPage(PublicBooking, '/booking');
  const booking = markup.match(/<form\b[\s\S]*?<\/form>/)?.[0];
  assert.ok(booking);

  const fieldNames = [...booking.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)]
    .map(([control]) => control.match(/\saria-label="([^"]+)"/)?.[1]);
  assert.deepEqual(fieldNames, [
    'Naam klant', 'Telefoon / WhatsApp', 'E-mail', 'Vertrekadres', 'Bestemming',
    'Vertrekdatum', 'Vertrektijd', 'Rittype', 'Opmerking',
  ]);
  assert.match(booking, /<button\b[^>]*\stype="submit"[^>]*>Maak ritaanvraag<\/button>/);
});

test('public tracking has a named reference field and retains its button text', async () => {
  const markup = await renderPage(PublicBooking, '/booking');
  const tracking = markup.match(/<section\b[^>]*\bid="tracking"[\s\S]*?<\/section>/)?.[0];
  assert.ok(tracking);
  assert.match(tracking, /<input\b[^>]*\saria-label="Ritcode"/);
  assert.match(tracking, /<button\b[^>]*\stype="button"[^>]*>Controleer status<\/button>/);
  assert.match(tracking, /href="tel:\+32466487936"/);
  assert.match(tracking, /href="mailto:info@lvtransport.be\?subject=Vraag%20over%20mijn%20rit"/);
});

test('ride support puts only the confirmed reference in the email subject', async () => {
  const markup = await renderPage(() => createElement(RideSupport, { referenceCode: '00427' }), '/ride');
  assert.match(markup, /href="mailto:info@lvtransport.be\?subject=Vraag%20over%20mijn%20rit%2000427"/);
  assert.match(markup, /aria-label="E-mail LVTransport over rit 00427"/);
});

test('a destination price is presented as an example next to the unconfirmed trip price', async () => {
  const markup = await renderPage(PublicBooking, {
    pathname: '/booking',
    state: { pickup: 'Gent', destination: 'Luchthaven Zaventem' },
  });
  const pricing = markup.match(/<section\b[^>]*\bdata-booking-price[\s\S]*?<\/section>/)?.[0];
  assert.ok(pricing);
  assert.match(pricing, /Prijs voor uw rit: nog te bevestigen/);
  assert.match(pricing.replaceAll('<!-- -->', ''), /Gepubliceerde voorbeeldprijs voor Zaventem/);
  assert.match(pricing, /€80/);
});

test('the standalone driver application still has a main and a page heading', async () => {
  const markup = await renderPage(DriverApplication, '/driver/aanmelden');
  assertOneMain(markup);
  assert.match(markup, /^<main\b[^>]*><h1\b[^>]*>Aanmelden als chauffeur<\/h1>/);
});
