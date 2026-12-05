import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../apps/web/public/service-worker.js', import.meta.url), 'utf8');
const origin = 'https://lvtransport.example.invalid';

function worker(scope = '/') {
  const handlers = new Map(), deleted = [];
  runInNewContext(source, {
    URL, Response,
    fetch: async () => { throw new TypeError('Synthetic disconnect'); },
    caches: { delete: async name => deleted.push(name) },
    self: {
      registration: { scope: origin + scope },
      addEventListener: (name, handler) => handlers.set(name, handler),
      clients: { claim: async () => {} },
    },
  });
  return {
    deleted,
    navigate(path, method = 'GET', mode = 'navigate') {
      let response;
      handlers.get('fetch')({
        request: { url: new URL(path, origin).href, mode, method },
        respondWith(result) { response = result; },
      });
      return response;
    },
    activate() {
      let activation;
      handlers.get('activate')({ waitUntil(result) { activation = result; } });
      return activation;
    },
  };
}

test('offline navigation returns a 503 without a booking form or cached data', async () => {
  const production = worker();
  const response = await production.navigate('/booking/');
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const html = await response.text();
  assert.match(html, /Geen verbinding/);
  assert.doesNotMatch(html, /<form|Aanvraag ontvangen/);
  assert.equal(production.navigate('/booking/', 'POST'), undefined);
  assert.equal(production.navigate('/api/v1/customer/bookings', 'GET', 'cors'), undefined);
});

test('production and Recorrido workers keep separate navigation and cache scope', async () => {
  const production = worker();
  const recorrido = worker('/aceptacion-lv/recorrido/');
  assert.equal(production.navigate('/aceptacion-lv/recorrido/booking/'), undefined);
  assert.equal(recorrido.navigate('/booking/'), undefined);
  assert.equal((await recorrido.navigate('/aceptacion-lv/recorrido/booking/')).status, 503);
  await production.activate();
  await recorrido.activate();
  assert.deepEqual(production.deleted, ['lvtransport-v3']);
  assert.deepEqual(recorrido.deleted, []);
});
