import assert from 'node:assert/strict';
import test from 'node:test';
import { createNewBookingNotifier } from '../apps/api/src/modules/bookings/new-booking-notification.ts';

const event = { referenceCode: '12345', scheduleAt: '2030-01-01T13:00:00+01:00' };
const endpoint = 'https://notifier.example.invalid/webhook/lvtp-new-booking';
const token = 'synthetic-notifier-token';
const config = url => ({ LVTP_N8N_BOOKING_WEBHOOK_URL: url, LVTP_N8N_BOOKING_WEBHOOK_TOKEN: token });

test('notification is disabled without configuration and rejects incomplete configuration', async () => {
  const unexpectedRequest = () => assert.fail('Unexpected notification request');
  await createNewBookingNotifier({}, unexpectedRequest)(event);
  for (const env of [config(undefined), { ...config(endpoint), LVTP_N8N_BOOKING_WEBHOOK_TOKEN: ' ' }]) {
    await assert.rejects(createNewBookingNotifier(env, unexpectedRequest)(event), /Incomplete booking notification configuration/);
  }
});

test('notification posts a minimal authenticated event with redirects disabled and a five-second timeout', async t => {
  const signal = new AbortController().signal;
  const timeout = t.mock.method(AbortSignal, 'timeout', () => signal);
  const request = t.mock.fn(async () => new Response(null, { status: 204 }));
  await createNewBookingNotifier(config(endpoint), request)({ ...event, customerEmail: 'synthetic@example.invalid' });
  assert.equal(request.mock.callCount(), 1);
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url.href, endpoint);
  assert.equal(options.method, 'POST');
  assert.deepEqual(options.headers, { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` });
  assert.deepEqual(JSON.parse(options.body), { referenceCode: event.referenceCode, scheduleAt: '2030-01-01T12:00:00.000Z' });
  assert.equal(options.redirect, 'error');
  assert.equal(options.signal, signal);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[5000]]);
});

test('notification URL accepts HTTP on loopback and rejects insecure or decorated endpoints', async () => {
  const delivered = [];
  const request = async url => {
    delivered.push(url.hostname);
    return new Response(null, { status: 204 });
  };
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    await createNewBookingNotifier(config(`http://${host}:8080/webhook`), request)(event);
  }
  for (const url of ['http://notifier.example.invalid/webhook', 'https://user:pass@notifier.example.invalid/webhook',
    `${endpoint}?query=1`, `${endpoint}#fragment`]) {
    await assert.rejects(createNewBookingNotifier(config(url), request)(event), /Invalid booking notification URL/);
  }
  assert.deepEqual(delivered, ['localhost', '127.0.0.1', '[::1]']);
});

test('notification requires a 204 acknowledgement', async () => {
  for (const status of [200, 302, 500]) {
    const request = async () => new Response('Synthetic response', { status });
    await assert.rejects(createNewBookingNotifier(config(endpoint), request)(event), /Booking notification not acknowledged/);
  }
});
