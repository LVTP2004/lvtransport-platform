import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
const require = createRequire(path.join(process.cwd(), 'apps/admin/package.json'));
const { build } = createRequire(require.resolve('vite'))('esbuild');
const output = await build({ stdin: {
  contents: `
    export { readBookingStatus } from './apps/web/src/modules/moni/services/booking-status-client';
    export { bookingUnconfirmedMessage, createBookingRequestKeys, submitGuestBooking } from './apps/web/src/modules/booking/booking-request';
  `,
  resolveDir: process.cwd(),
},
  bundle: true, write: false, platform: 'node', format: 'cjs' });
const module = { exports: {} };
new Function('require','module','exports',output.outputFiles[0].text)(require,module,module.exports);
const { bookingUnconfirmedMessage, createBookingRequestKeys, readBookingStatus, submitGuestBooking } = module.exports;
const reference = 'LV-SYNTHETIC-12AB34';
const response = (body, status=200) => new Response(JSON.stringify(body), { status });

test('Moni reads the actual matching reference/status without inventing driver, ETA or payment', async () => {
  let requested;
  const status = await readBookingStatus('  lv-synthetic-12ab34 ', 'https://synthetic.invalid/api/v1/', async (url, options) => {
    requested = { url, options };
    return response({ success:true,booking:{referenceCode:reference,status:'in_progress',driver:'must-not-be-returned',eta:5} });
  });
  assert.deepEqual(status,{referenceCode:reference,status:'in_progress'});
  assert.equal(requested.url, 'https://synthetic.invalid/api/v1/tracking/booking/' + reference);
  assert.equal(requested.options.cache,'no-store');
});

test('tracking accepts five-digit references and preserves leading zeros', async () => {
  const code = '00427';
  const status = await readBookingStatus(code, 'https://synthetic.invalid', async url => {
    assert.equal(url, 'https://synthetic.invalid/api/v1/tracking/booking/' + code);
    return response({ success: true, booking: { referenceCode: code, status: 'pending' } });
  });
  assert.deepEqual(status, { referenceCode: code, status: 'pending' });
});

test('unknown, mismatched and failed tracking is never reported as a confirmed booking status', async () => {
  for (const body of [{success:false}, {success:true,booking:{referenceCode:'LV-OTHER',status:'completed'}},
    {success:true,booking:{referenceCode:reference,status:'paid'}}, {success:true}]) {
    await assert.rejects(readBookingStatus(reference,'https://synthetic.invalid',async()=>response(body)));
  }
  await assert.rejects(readBookingStatus(reference,'https://synthetic.invalid',async()=>response({},404)));
  for (const invalid of ['../escape', '123456', 'LV-SYNTHETIC-TEST', 'LV-TOOLONGGGGGGGGGGG-12AB34']) {
    await assert.rejects(readBookingStatus(invalid, 'https://synthetic.invalid', async () => {
      assert.fail('an invalid reference must not be sent to tracking');
    }), { message: 'Voer een geldige referentiecode in.' });
  }
});

test('tracking distinguishes an unknown reference from connection failures and malformed responses', async () => {
  const api = 'https://synthetic.invalid';
  const unavailable = { message: 'De aanvraagstatus kan nu niet worden bevestigd.' };
  await assert.rejects(readBookingStatus(reference, api, async () => response({}, 404)),
    { message: 'Aanvraag niet gevonden.' });
  await assert.rejects(readBookingStatus(reference, api, async () => {
    throw new TypeError('Failed to fetch');
  }), unavailable);
  await assert.rejects(readBookingStatus(reference, api, async () => {
    throw new DOMException('The operation timed out', 'TimeoutError');
  }), unavailable);
  await assert.rejects(readBookingStatus(reference, api, async () => new Response('<html>')), unavailable);
});

test('a guest request with a lost response keeps its original key after another form attempt', async () => {
  const keys = createBookingRequestKeys(() => crypto.randomUUID());
  const payload = JSON.stringify({ pickup: 'Antwerpen-Centraal', destination: 'Zaventem' });
  const saved = new Map();
  async function send(url, options) {
    assert.equal(url, 'https://synthetic.invalid/api/v1/bookings');
    assert.equal(options.body, payload);
    assert.ok(options.signal instanceof AbortSignal);
    const key = options.headers['Idempotency-Key'];
    if (!saved.has(key)) {
      saved.set(key, { referenceCode: '00427', status: 'pending' });
      throw new DOMException('Synthetic timeout after save', 'TimeoutError');
    }
    return response({ success: true, booking: saved.get(key) }, 201);
  }
  const api = 'https://synthetic.invalid/api/v1';
  await assert.rejects(submitGuestBooking(api, payload, keys(payload, null), send),
    { message: bookingUnconfirmedMessage });
  keys(JSON.stringify({ pickup: 'Gent', destination: 'Zaventem' }), null);
  assert.throws(() => keys(payload, 'another-customer'), /hetzelfde account/);
  assert.deepEqual(await submitGuestBooking(api, payload, keys(payload, null), send),
    { referenceCode: '00427', status: 'pending' });
  assert.equal(saved.size, 1);
});

test('guest intake distinguishes invalid values from an unverified server response', async () => {
  const send = async (result, status) => submitGuestBooking('https://synthetic.invalid/api/v1', '{}', 'synthetic-key',
    async () => response(result, status));
  await assert.rejects(send({ message: 'Vul uw vertrekadres in.' }, 400), /Vul uw vertrekadres in/);
  await assert.rejects(send({ message: 'Do not expose an internal error' }, 500), { message: bookingUnconfirmedMessage });
  await assert.rejects(send({ success: false, booking: { referenceCode: '00427', status: 'pending' } }, 201),
    { message: bookingUnconfirmedMessage });
});

test('tracking reports a server rate limit and only displays a usable retry interval', async () => {
  const api = 'https://synthetic.invalid';
  for (const [retryAfter, message] of [
    ['17', 'Te veel statuscontroles. Probeer het over 17 seconden opnieuw.'],
    ['1', 'Te veel statuscontroles. Probeer het over 1 seconde opnieuw.'],
    [null, 'Te veel statuscontroles. Probeer het later opnieuw.'],
    ['0', 'Te veel statuscontroles. Probeer het later opnieuw.'],
    ['later', 'Te veel statuscontroles. Probeer het later opnieuw.'],
  ]) {
    await assert.rejects(readBookingStatus(reference, api, async () => new Response(null, {
      status: 429, headers: retryAfter ? { 'Retry-After': retryAfter } : {},
    })), { message });
  }
});
