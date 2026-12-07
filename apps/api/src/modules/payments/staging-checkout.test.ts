import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import express from 'express';
import { createBookingOperations } from '../bookings/operations.js';
import { createBookingOperationsRoutes } from '../../routes/v1/booking-operations.routes.js';
import { FileBookingRepository } from '../bookings/repository.js';
import { createBookingFlowService } from '../bookings/service.js';
import { createCustomerAccountRoutes } from '../../routes/v1/customer-account.routes.js';
import { createCustomerBookingRoutes } from '../../routes/v1/customer-booking.routes.js';
import { createStagingCheckout, isStagingCheckoutOrigin } from './staging-checkout.js';
import { createStagingCheckoutWebhooks } from './staging-checkout-webhooks.js';
import type { IdentityVerifier } from '../../auth/middleware/authenticate.js';

async function fixture(t: TestContext, origin = 'http://localhost:43210') {
  const root = await mkdtemp(join(tmpdir(), 'lvtp-checkout-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'bookings.json');
  const checkoutDirectory = join(root, 'checkout');
  async function setRide(status: string, fareQuote: object | null = { fareTotal: 35.25 }) {
    await writeFile(path, JSON.stringify({ bookings: [{
      id: 'ride', referenceCode: '12345', status, lifecycle: { state: status, version: 1, transitions: [] },
      assignment: { driverId: 'driver', vehicleId: 'vehicle' }, customerId: 'customer', customerIdentityVerified: true,
      ...(fareQuote ? { fareQuote } : {}),
    }], idempotencyIndex: {} }));
  }
  await setRide('pending');
  const verifier: IdentityVerifier = async token => {
    if (!['admin', 'finance', 'customer', 'other', 'driver', 'other-driver', 'founder'].includes(token)) throw Error('Unknown fixture');
    return { userId: token, role: ['admin', 'finance'].includes(token) ? 'admin' : token.endsWith('driver') ? 'driver' : token === 'founder' ? 'founder' : 'customer', status: 'active' };
  };
  type Intent = { id: string; status: string; amount: number; currency: string; amount_capturable: number; amount_received: number };
  type Session = { id: string; amount_total: number; currency: string; status: string; url: string; payment_intent?: Intent };
  const sessions: Session[] = [];
  const returnUrls: { success: string | null; cancel: string | null }[] = [];
  const writes: Array<{ operation: string; key: string | null }> = [];
  const providerCalls: string[] = [];
  const providerRefunds = new Map<string, { id: string; status: string; amount: number; payment_intent: string | null; currency: string }>();
  let loseRefundResponse = false;
  const fakeStripe: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    providerCalls.push(url.pathname);
    const parts = url.pathname.split('/');
    const action = parts.at(-1);
    const json = (body: object) => Response.json({ ...body, livemode: false });
    if (options?.method === 'POST') writes.push({ operation: action ?? '', key: new Headers(options.headers).get('Idempotency-Key') });
    if (action === 'refunds') {
      assert.equal(options?.method, 'POST');
      const fields = options?.body as URLSearchParams;
      const key = new Headers(options.headers).get('Idempotency-Key');
      assert.ok(key);
      const refund = { id: 're_' + writes.length, status: 'succeeded', amount: Number(fields.get('amount')),
        payment_intent: fields.get('payment_intent'), currency: 'eur' };
      const previous = providerRefunds.get(key);
      if (previous) {
        assert.equal(previous.amount, refund.amount);
        assert.equal(previous.payment_intent, refund.payment_intent);
        return json(previous);
      }
      providerRefunds.set(key, refund);
      if (loseRefundResponse) {
        loseRefundResponse = false;
        throw new TypeError('Synthetic response lost after refund');
      }
      return json(refund);
    }
    if (action === 'sessions') {
      const fields = options?.body as URLSearchParams;
      const amount = Number(fields.get('line_items[0][price_data][unit_amount]'));
      returnUrls.push({ success: fields.get('success_url'), cancel: fields.get('cancel_url') });
      const id = 'cs_test_' + (sessions.length + 1);
      const created = { id, amount_total: amount, currency: 'eur', status: 'open', url: 'https://checkout.stripe.com/c/pay/' + id };
      sessions.push(created);
      return json(created);
    }
    if (action === 'expire') {
      const session = sessions.find(item => item.id === parts.at(-2));
      assert.ok(session);
      session.status = 'expired';
      return json(session);
    }
    if (action === 'cancel' || action === 'capture') {
      const intent = sessions.find(item => item.payment_intent?.id === parts.at(-2))?.payment_intent;
      assert.ok(intent);
      assert.equal(intent.status, 'requires_capture');
      intent.status = action === 'cancel' ? 'canceled' : 'succeeded';
      intent.amount_capturable = 0;
      intent.amount_received = action === 'capture' ? intent.amount : 0;
      return json(intent);
    }
    const session = sessions.find(item => item.id === action);
    assert.ok(session);
    return json(session);
  };
  function createApp(webhooks?: ReturnType<typeof createStagingCheckoutWebhooks>) {
    const app = express();
    const repository = new FileBookingRepository(path);
    const operations = createBookingOperations(repository, async id => ({ id, name: 'Synthetic driver' }));
    const flow = createBookingFlowService(repository, () => {});
    if (webhooks) app.use(webhooks.router);
    app.use(express.json());
    app.use(createStagingCheckout(repository, checkoutDirectory, 'sk_test_fixture',
      origin, verifier, verifier, fakeStripe, webhooks, new Set(['finance'])));
    app.use(createCustomerBookingRoutes(flow));
    app.use('/customer', createCustomerAccountRoutes(verifier, flow, operations));
    app.use('/operations', createBookingOperationsRoutes(verifier, operations, true));
    return app;
  }
  async function start(webhooks?: ReturnType<typeof createStagingCheckoutWebhooks>) {
    const app = createApp(webhooks);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return {
      origin: 'http://127.0.0.1:' + address.port,
      close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
      async call(route: string, actor: string, body?: object, key?: string) {
        const response = await fetch('http://127.0.0.1:' + address.port + route, {
          method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + actor, 'Content-Type': 'application/json',
            ...(key ? { 'Idempotency-Key': key } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
        return { status: response.status, body: await response.json().catch(() => null) };
      },
    };
  }
  return { checkoutDirectory, sessions, writes, providerCalls, providerRefunds, returnUrls, start, createApp, setRide,
    loseNextRefundResponse() { loseRefundResponse = true; },
    authorize(index: number) {
    const session = sessions[index];
    session.status = 'complete';
    session.payment_intent = { id: 'pi_' + (index + 1), status: 'requires_capture', amount: session.amount_total, currency: 'eur',
      amount_capturable: session.amount_total, amount_received: 0 };
  } };
}
const customer = '/customer/staging-checkout/ride';
const confirm = '/operations/staging-checkout/ride/confirm';
const accepts = (expectedAmountMinor: number, expectedRevision: number) => ({ expectedAmountMinor, expectedRevision });

test('Stripe return destinations stay in the selected acceptance portal', async t => {
  for (const origin of ['https://lvtransport.be/aceptacion-lv', 'https://lvtransport.be/aceptacion-lv/recorrido']) {
    assert.equal(isStagingCheckoutOrigin(origin), true);
    const f = await fixture(t, origin);
    const running = await f.start();
    try {
      const confirmed = await running.call(confirm, 'admin', { amountMinor: 4250 });
      assert.equal(confirmed.status, 200);
      assert.equal((await running.call(customer, 'customer', accepts(4250, confirmed.body.revision))).status, 200);
      assert.deepEqual(f.returnUrls, [{ success: origin + '/ride?checkout=ride', cancel: origin + '/ride?checkout=ride' }]);
    } finally { await running.close(); }
  }
  for (const invalid of ['https://lvtransport.be', 'https://lvtransport.be/aceptacion-lv/recorrido/',
    'https://lvtransport.be/aceptacion-lv/recorrido?next=/', 'https://lvtransport.be.attacker.invalid/aceptacion-lv/recorrido',
    'http://192.168.1.10:43210']) {
    assert.equal(isStagingCheckoutOrigin(invalid), false);
  }
  assert.equal(isStagingCheckoutOrigin('http://127.0.0.1:43210'), true);
});

test('one verified booking keeps its reference across dispatch, tracking, capture and a restart', async t => {
  const f = await fixture(t);
  let running = await f.start();
  t.after(() => running.close());
  const { call } = running;
  const intake = await call('/customer/bookings', 'other', {
    pickup: 'Antwerpen-Centraal', destination: 'Zaventem', scheduleAt: '2030-01-08T10:00:00.000Z',
    customerName: 'Synthetic passenger', customerEmail: 'fixture@example.invalid', serviceType: 'airport',
  }, 'synthetic-intake');
  assert.equal(intake.status, 201);
  const code = intake.body.booking.referenceCode;
  const { bookings } = (await call('/customer/bookings', 'other')).body;
  const [ride] = bookings;
  assert.equal(ride.referenceCode, code);

  const checkout = '/customer/staging-checkout/' + ride.id;
  const quote = await call('/operations/staging-checkout/' + ride.id + '/confirm', 'admin', { amountMinor: 4250 });
  assert.equal(quote.status, 200);
  assert.equal((await call(checkout, 'customer')).status, 404);
  assert.equal((await call(checkout, 'other', accepts(4250, quote.body.revision))).status, 200);
  f.authorize(0);

  const vehicle = await call('/operations/vehicles', 'admin', {
    registration: 'SYN-123', name: 'Synthetic vehicle', fleetType: 'own',
  });
  assert.equal(vehicle.status, 200);
  assert.equal((await call('/operations/drivers/me/presence', 'other-driver',
    { availability: 'available', vehicleId: vehicle.body.vehicle.id })).status, 200);
  const operations = '/operations/bookings/' + ride.id;
  const assignment = await call(operations + '/assignment', 'admin',
    { driverId: 'other-driver', expectedVersion: 1 }, 'synthetic-assign');
  assert.equal(assignment.status, 200);
  assert.equal(assignment.body.booking.referenceCode, code);

  let version = assignment.body.booking.version;
  for (const status of ['accepted', 'en_route', 'arrived', 'in_progress', 'completed']) {
    const updated = await call(operations + '/status', 'other-driver',
      { status, expectedVersion: version }, 'synthetic-trip-' + status);
    assert.equal(updated.status, 200);
    assert.equal(updated.body.booking.referenceCode, code);
    version = updated.body.booking.version;
  }
  const tracking = await call('/tracking/booking/' + code, 'other');
  assert.deepEqual(tracking.body.booking, { referenceCode: code, status: 'completed' });
  const paid = await call(checkout, 'other');
  assert.equal(paid.body.payment.status, 'captured');
  assert.equal(paid.body.payment.amountMinor, 4250);
  assert.equal(paid.body.payment.receipt, 'pi_1');
  assert.equal(f.writes.filter(write => write.operation === 'capture').length, 1);
  await running.close();
  running = await f.start();
  assert.deepEqual((await running.call(checkout, 'other')).body.payment, paid.body.payment);
  const founder = await running.call('/operations/staging-checkout/finance', 'founder');
  assert.equal(founder.body.payments.find((payment: { reference: string }) => payment.reference === code).capturedMinor, 4250);
  assert.equal(f.writes.filter(write => write.operation === 'capture').length, 1);
});

// Exercise the real Express routes with temporary stores and no listening socket.
function dispatch(app: ReturnType<typeof express>) {
  return (route: string, actor: string, body?: object, headers?: Record<string, string>) => new Promise<{ status: number; body: any }>(resolve => {
    const raw = Buffer.isBuffer(body);
    const req = Object.assign(new IncomingMessage(new Socket()), {
      method: body ? 'POST' : 'GET', url: route,
      headers: { authorization: 'Bearer ' + actor, ...headers },
      body: raw ? undefined : body,
    });
    if (raw) {
      req.push(body);
      req.push(null);
    }
    const res = new ServerResponse(req);
    res.end = ((data?: string | Buffer) => {
      const json = String(res.getHeader('Content-Type')).startsWith('application/json');
      resolve({ status: res.statusCode, body: json && data ? JSON.parse(data.toString()) : null });
      return res;
    }) as typeof res.end;
    app(req, res);
  });
}

test('persisted fare reads respect portal roles and separate estimates, revisions, captures and refunds', async t => {
  const f = await fixture(t);
  const call = dispatch(f.createApp());
  const rideFare = customer + '?view=fare';
  const finance = '/operations/staging-checkout/finance';
  const components = { base: 12, distanceCharge: 23.25, durationCharge: 0 };
  const quote = { fareTotal: 35.25, breakdown: { ...components, total: 35.25, internalField: 17 } };
  const estimate = { total: 35.25, components };
  await f.setRide('pending', quote);

  for (const actor of ['other', 'admin', 'founder', 'driver']) assert.equal((await call(rideFare, actor)).status, 404);
  for (const actor of ['customer', 'founder', 'driver']) assert.equal((await call(confirm, actor)).status, 403);
  for (const actor of ['customer', 'admin', 'driver']) assert.equal((await call(finance, actor)).status, 403);
  assert.equal((await call(rideFare, 'invalid')).status, 401);

  assert.deepEqual((await call(rideFare, 'customer')).body, { success: true, estimatedFare: estimate });
  assert.deepEqual((await call(confirm, 'admin')).body,
    { success: true, estimatedFare: estimate, confirmedFare: null, settlement: null });
  const founderFare = { id: 'ride', reference: '12345', estimatedFare: estimate, confirmedFare: null };
  const pending = (await call(finance, 'founder')).body;
  assert.deepEqual(pending.fares, [founderFare]);
  assert.deepEqual(pending.payments, []);
  assert.equal(f.providerCalls.length, 0);

  assert.equal((await call(confirm, 'admin', {})).body.amountMinor, 3525);
  const supplements = [{ label: 'Extra stop', amountMinor: 500 }];
  assert.equal((await call(confirm, 'admin', { amountMinor: 4210, supplements })).body.revision, 2);
  const confirmed = { amountMinor: 4210, revision: 2, supplements };
  assert.deepEqual((await call(confirm, 'admin')).body.confirmedFare, confirmed);
  assert.deepEqual((await call(finance, 'founder')).body.fares, [{ ...founderFare, confirmedFare: confirmed }]);
  assert.equal(f.providerCalls.length, 0);

  assert.equal((await call(customer, 'customer', accepts(4210, 2))).status, 200);
  f.authorize(0);
  await f.setRide('completed', quote);
  assert.deepEqual((await call(customer, 'customer')).body.payment, { status: 'captured', ...confirmed, receipt: 'pi_1' });
  const refunds = '/operations/staging-checkout/ride/refunds';
  assert.equal((await call(refunds, 'admin', { requestId: 'partial-refund', amountMinor: 1000, reason: 'Synthetic refund' })).status, 200);
  assert.equal((await call(refunds + '/partial-refund/approve', 'finance', {})).status, 200);

  const calls = f.providerCalls.length;
  const afterRestart = dispatch(f.createApp());
  assert.deepEqual((await afterRestart(rideFare, 'customer')).body.estimatedFare, estimate);
  assert.deepEqual((await afterRestart(confirm, 'admin')).body,
    { success: true, estimatedFare: estimate, confirmedFare: confirmed, settlement: { capturedMinor: 4210, refundedMinor: 1000 } });
  const settled = (await afterRestart(finance, 'founder')).body;
  assert.deepEqual(settled.fares, [{ ...founderFare, confirmedFare: confirmed }]);
  assert.deepEqual(settled.totals, { capturedMinor: 4210, refundedMinor: 1000, netMinor: 3210 });
  assert.equal(f.providerCalls.length, calls);
});

test('older bookings expose only the estimate fields that were persisted', async t => {
  const f = await fixture(t);
  const call = dispatch(f.createApp());
  const path = customer + '?view=fare';
  assert.deepEqual((await call(path, 'customer')).body.estimatedFare, { total: 35.25, components: {} });
  await f.setRide('pending', { fareTotal: 35.25, breakdown: { durationCharge: 0, distanceCharge: '15' } });
  assert.deepEqual((await call(path, 'customer')).body.estimatedFare, { total: 35.25, components: { durationCharge: 0 } });
  await f.setRide('pending', null);
  assert.equal((await call(path, 'customer')).body.estimatedFare, null);
  assert.equal((await call(confirm, 'admin', {})).status, 409);
  assert.equal((await call(confirm, 'admin', { amountMinor: 4210 })).body.amountMinor, 4210);
  assert.equal(f.providerCalls.length, 0);
});

test('included supplements are validated and a changed breakdown requires fresh approval even at the same total', async t => {
  const f = await fixture(t);
  const call = dispatch(f.createApp());
  const supplements = [{ label: 'Extra stop', amountMinor: 500 }, { label: 'Waiting time', amountMinor: 250 }];
  const fare = { amountMinor: 3525, revision: 1, supplements };
  for (const invalid of [null, {}, Array(11).fill(supplements[0]), [{ label: ' ', amountMinor: 1 }],
    [{ label: 'x'.repeat(81), amountMinor: 1 }], [{ label: 'Invalid', amountMinor: 1.5 }],
    [{ label: 'Invalid', amountMinor: 0 }], [{ label: 'Invalid', amountMinor: 3526 }],
    [{ label: 'Extra stop', amountMinor: 3525 }, { label: 'Waiting time', amountMinor: 1 }]]) {
    assert.equal((await call(confirm, 'admin', { supplements: invalid })).status, 400);
  }
  assert.equal((await call(confirm, 'customer', { supplements })).status, 403);
  assert.deepEqual((await call(confirm, 'admin', { supplements: [{ ...supplements[0], label: ' Extra stop ' }, supplements[1]] })).body,
    { success: true, ...fare });
  assert.deepEqual((await call(confirm, 'admin', {})).body, { success: true, ...fare });
  assert.equal((await call(confirm, 'admin', { amountMinor: 749 })).status, 409);
  assert.deepEqual((await call(customer, 'customer')).body.payment, { status: 'ready', ...fare });
  assert.equal((await call(customer, 'customer', accepts(3525, 1))).status, 200);
  f.authorize(0);
  assert.deepEqual((await call(confirm, 'admin', { supplements })).body, { success: true, ...fare });
  assert.equal(f.sessions[0].payment_intent?.status, 'requires_capture');

  const revised = { amountMinor: 3525, revision: 2, supplements: [{ label: 'Extra stop', amountMinor: 750 }] };
  assert.deepEqual((await call(confirm, 'admin', { supplements: revised.supplements })).body, { success: true, ...revised });
  assert.equal(f.sessions[0].payment_intent?.status, 'canceled');
  const afterRestart = dispatch(f.createApp());
  assert.deepEqual((await afterRestart(customer, 'customer')).body.payment, { status: 'ready', ...revised });
  assert.equal((await afterRestart(customer, 'customer', accepts(3525, 1))).status, 409);
  assert.equal((await afterRestart(customer, 'customer', accepts(3525, 2))).status, 200);
  assert.equal(f.sessions[1].amount_total, 3525);

  const cleared = { amountMinor: 3525, revision: 3 };
  assert.deepEqual((await afterRestart(confirm, 'admin', { supplements: [] })).body, { success: true, ...cleared });
  assert.equal(f.sessions[1].status, 'expired');
  assert.deepEqual((await afterRestart(customer, 'customer')).body.payment, { status: 'ready', ...cleared });
  assert.equal((await afterRestart(customer, 'customer', accepts(3525, 2))).status, 409);

  const recordFile = join(f.checkoutDirectory, createHash('sha256').update('ride').digest('hex') + '.json');
  const record = JSON.parse(await readFile(recordFile, 'utf8'));
  assert.deepEqual(record.previous, [fare, revised].map((item, index) => ({
    amount: item.amountMinor, revision: item.revision, session: f.sessions[index].id, supplements: item.supplements,
  })));
  assert.deepEqual(f.writes.map(entry => entry.operation), ['sessions', 'cancel', 'sessions', 'expire']);
});

test('staging refunds require separate finance approval and preserve the remaining balance across retries', async t => {
  const f = await fixture(t);
  const app = await f.start();
  t.after(app.close);
  await app.call(confirm, 'admin', {});
  await app.call(customer, 'customer', accepts(3525, 1));
  f.authorize(0);
  await f.setRide('completed');
  const receipt = (await app.call(customer, 'customer')).body.payment.receipt;
  const financePath = '/operations/staging-checkout/finance';
  assert.equal((await app.call(financePath, 'admin')).status, 403);
  const cash = await app.call(financePath, 'founder');
  assert.equal(cash.status, 200);
  assert.deepEqual(cash.body.totals, { capturedMinor: 3525, refundedMinor: 0, netMinor: 3525 });
  assert.equal(cash.body.payments[0].receipt, receipt);
  const path = '/operations/staging-checkout/ride/refunds';
  const partial = { requestId: 'partial-1', amountMinor: 1000, reason: 'Partial service adjustment' };
  assert.equal((await app.call(path, 'customer', partial)).status, 403);
  assert.equal((await app.call(path, 'admin', partial)).status, 200);
  assert.equal((await app.call(path, 'admin', partial)).status, 200);
  const approve = path + '/partial-1/approve';
  assert.equal((await app.call(approve, 'admin', {})).status, 403);
  const approvals = await Promise.all([app.call(approve, 'finance', {}), app.call(approve, 'finance', {})]);
  assert.deepEqual(approvals.map(result => result.status), [200, 200]);
  assert.equal(approvals[0].body.refund.approval.by, 'finance');
  assert.equal(approvals[0].body.refund.requestedBy, 'admin');
  assert.deepEqual((await app.call(customer, 'customer')).body.payment,
    { status: 'captured', amountMinor: 3525, revision: 1, receipt, refundedMinor: 1000, netPaidMinor: 2525 });
  assert.equal((await app.call(path, 'admin', { ...partial, requestId: 'too-much', amountMinor: 2526 })).status, 409);
  assert.equal((await app.call(path, 'admin', { ...partial, requestId: 'remaining', amountMinor: 2525 })).status, 200);
  assert.equal((await app.call(path + '/remaining/approve', 'finance', {})).status, 200);
  assert.equal((await app.call(customer, 'customer')).body.payment.netPaidMinor, 0);
  const net = await app.call(financePath, 'founder');
  assert.deepEqual(net.body.totals, { capturedMinor: 3525, refundedMinor: 3525, netMinor: 0 });
  assert.equal(net.body.payments[0].reference, '12345');

  assert.equal(f.writes.filter(entry => entry.operation === 'refunds').length, 2);
});

test('an approved refund survives a lost provider response and API restart without another charge adjustment', async t => {
  const f = await fixture(t);
  const refunds = '/operations/staging-checkout/ride/refunds';
  const approval = refunds + '/recovery/approve';
  const app = await f.start();
  try {
    assert.equal((await app.call(confirm, 'admin', {})).status, 200);
    assert.equal((await app.call(customer, 'customer', accepts(3525, 1))).status, 200);
    f.authorize(0);
    await f.setRide('completed');
    assert.equal((await app.call(customer, 'customer')).body.payment.status, 'captured');
    assert.equal((await app.call(refunds, 'admin', { requestId: 'recovery', amountMinor: 1000, reason: 'Synthetic adjustment' })).status, 200);
    f.loseNextRefundResponse();
    assert.equal((await app.call(approval, 'finance', {})).status, 503);
    assert.equal(f.providerRefunds.size, 1);
  } finally { await app.close(); }

  const restarted = await f.start();
  t.after(restarted.close);
  const retried = await restarted.call(approval, 'finance', {});
  assert.equal(retried.status, 200);
  assert.equal(retried.body.refund.approval.by, 'finance');
  assert.equal(retried.body.refund.provider.status, 'succeeded');
  const attempts = f.writes.filter(entry => entry.operation === 'refunds');
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0].key);
  assert.equal(attempts[0].key, attempts[1].key);
  assert.equal(f.providerRefunds.size, 1);
  assert.equal((await restarted.call(customer, 'customer')).body.payment.netPaidMinor, 2525);
});

test('Checkout reconciles stored notifications in the background without a Ride return', async t => {
  const f = await fixture(t);
  const root = await mkdtemp(join(tmpdir(), 'lvtp-checkout-notification-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const secret = 'whsec_fixture';
  const webhooks = createStagingCheckoutWebhooks(root, secret);
  const app = await f.start(webhooks);
  t.after(app.close);
  assert.equal((await app.call(confirm, 'admin', {})).status, 200);
  assert.equal((await app.call(customer, 'customer', accepts(3525, 1))).status, 200);
  f.authorize(0);
  await f.setRide('completed');
  const body = JSON.stringify({ id: 'evt_complete', object: 'event', type: 'checkout.session.completed', livemode: false,
    data: { object: { id: f.sessions[0].id, object: 'checkout.session' } } });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex');
  const response = await fetch(app.origin + '/staging-checkout/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=' + timestamp + ',v1=' + signature },
    body,
  });
  assert.equal(response.status, 204);
  const file = join(root, 'evt_complete.json');
  const deadline = Date.now() + 8000;
  let processedAt: string | undefined;
  while (!processedAt && Date.now() < deadline) {
    processedAt = JSON.parse(await readFile(file, 'utf-8')).processedAt;
    if (!processedAt) await setTimeout(50);
  }
  assert.ok(processedAt);
  assert.deepEqual(f.writes.map(entry => entry.operation), ['sessions', 'capture']);
  const payment = await app.call(customer, 'customer');
  assert.deepEqual(payment.body.payment, { status: 'captured', amountMinor: 3525, revision: 1, receipt: 'pi_1' });
});

test('an absence review releases the authorization once and preserves both actors', async t => {
  const f = await fixture(t);
  const app = await f.start();
  t.after(app.close);
  assert.equal((await app.call(confirm, 'admin', {})).status, 200);
  assert.equal((await app.call(customer, 'customer', accepts(3525, 1))).status, 200);
  f.authorize(0);
  await f.setRide('arrived');
  const path = '/operations/bookings/ride/passenger-absence';
  const report = { expectedVersion: 1, reason: 'Passenger not at pickup' };
  assert.equal((await app.call(path, 'other-driver', report, 'absence-report')).status, 403);
  assert.equal((await app.call(path, 'driver', report, 'absence-report')).status, 200);
  assert.equal((await app.call('/operations/bookings/ride/status', 'driver',
    { expectedVersion: 2, status: 'in_progress' }, 'start-while-pending')).status, 409);
  assert.equal((await app.call(customer, 'customer')).body.payment.status, 'authorized');
  const review = { expectedVersion: 2, decision: 'confirmed', reason: 'Pickup confirmed by dispatch' };
  assert.equal((await app.call(path + '/review', 'driver', review, 'absence-review')).status, 403);
  const first = await app.call(path + '/review', 'admin', review, 'absence-review');
  assert.equal(first.status, 200);
  assert.equal(first.body.booking.passengerAbsence.reportedBy, 'driver');
  assert.equal(first.body.booking.passengerAbsence.resolution.by, 'admin');
  const duplicate = await app.call(path + '/review', 'admin', review, 'absence-review');
  assert.equal(duplicate.body.replayed, true);
  assert.equal(duplicate.body.operation.id, first.body.operation.id);
  assert.equal((await app.call(customer, 'customer')).body.payment.status, 'released');
  assert.equal((await app.call(customer, 'customer')).body.payment.status, 'released');
  assert.equal(f.sessions[0].payment_intent?.amount_received, 0);
  assert.deepEqual(f.writes.map(entry => entry.operation), ['sessions', 'cancel']);
});

test('signed Checkout deliveries survive restart and retry without processing duplicate event IDs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lvtp-webhook-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const secret = 'whsec_fixture';
  const inbox = createStagingCheckoutWebhooks(root, secret);
  const app = express();
  app.use(inbox.router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const { port } = address;
  async function send(id: string, type: string, signingSecret = secret, age = 0, livemode = false) {
    const body = JSON.stringify({ id, object: 'event', type, livemode,
      data: { object: { id: 'cs_test_1', object: 'checkout.session' } } });
    const timestamp = Math.floor(Date.now() / 1000) - age;
    const signature = createHmac('sha256', signingSecret).update(timestamp + '.' + body).digest('hex');
    const response = await fetch('http://127.0.0.1:' + port + '/staging-checkout/webhook', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=' + timestamp + ',v1=' + signature },
      body,
    });
    await response.text();
    return response.status;
  }
  assert.equal(await send('evt_b', 'checkout.session.expired'), 204);
  assert.equal(await send('evt_a', 'checkout.session.completed'), 204);
  assert.equal(await send('evt_a', 'checkout.session.completed'), 204);
  assert.equal(await send('evt_bad', 'checkout.session.completed', 'wrong'), 400);
  assert.equal(await send('evt_stale', 'checkout.session.completed', secret, 301), 400);
  assert.equal(await send('evt_live', 'checkout.session.completed', secret, 0, true), 400);
  await inbox.reconcile(async () => { throw Error('Stripe temporarily unavailable'); });
  const restarted = createStagingCheckoutWebhooks(root, secret);
  const reconciled: string[] = [];
  const processSession = async (session: string) => { reconciled.push(session); return true; };
  await restarted.reconcile(processSession);
  await restarted.reconcile(processSession);
  assert.deepEqual(reconciled, ['cs_test_1', 'cs_test_1']);
});

test('a delayed signed Checkout delivery recovered after restart preserves the newer capture', async t => {
  const f = await fixture(t);
  const inbox = await mkdtemp(join(tmpdir(), 'lvtp-checkout-recovery-'));
  t.after(() => rm(inbox, { recursive: true, force: true }));
  const secret = 'whsec_fixture';
  const finance = '/operations/staging-checkout/finance';
  const supplements = [{ label: 'Waiting time', amountMinor: 250 }];

  function start() {
    const webhooks = createStagingCheckoutWebhooks(inbox, secret);
    // Run each worker pass explicitly so the app is recreated between acknowledgement and reconciliation.
    const interval = t.mock.method(globalThis, 'setInterval', (_sweep: () => Promise<void>) => ({ unref() {} }));
    try {
      const call = dispatch(f.createApp(webhooks));
      const [sweep] = interval.mock.calls[0].arguments;
      return { call, sweep };
    } finally { interval.mock.restore(); }
  }
  async function send(call: ReturnType<typeof dispatch>, id: string, type: string, created: number, paymentStatus: string, sessionId = f.sessions[1].id) {
    const body = Buffer.from(JSON.stringify({ id, object: 'event', type, livemode: false, created,
      data: { object: { id: sessionId, object: 'checkout.session', payment_status: paymentStatus } } }));
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', secret).update(timestamp + '.').update(body).digest('hex');
    const response = await call('/staging-checkout/webhook', '', body, {
      'content-type': 'application/json', 'content-length': String(body.length),
      'stripe-signature': 't=' + timestamp + ',v1=' + signature,
    });
    assert.equal(response.status, 204);
  }
  async function delivery(id: string) {
    return JSON.parse(await readFile(join(inbox, id + '.json'), 'utf8'));
  }

  const initial = start();
  const older = 'evt_delayed';
  const newer = 'evt_newer';
  const superseded = 'evt_superseded';
  const created = Math.floor(Date.now() / 1000) - 10;
  assert.equal((await initial.call(confirm, 'admin', {})).status, 200);
  assert.equal((await initial.call(customer, 'customer', accepts(3525, 1))).status, 200);
  assert.equal((await initial.call(confirm, 'admin', { supplements })).body.revision, 2);
  assert.equal((await initial.call(customer, 'customer', accepts(3525, 2))).status, 200);
  f.authorize(1);
  await f.setRide('completed');
  await send(initial.call, newer, 'checkout.session.async_payment_succeeded', created + 1, 'paid');
  await initial.sweep();
  const newerDelivery = await delivery(newer);
  assert.ok(newerDelivery.processedAt);
  const captured = await initial.call(finance, 'founder');
  assert.equal(captured.status, 200);
  assert.deepEqual(captured.body.totals, { capturedMinor: 3525, refundedMinor: 0, netMinor: 3525 });
  assert.deepEqual(captured.body.payments.map((payment: { receipt: string }) => payment.receipt), ['pi_2']);

  await send(initial.call, older, 'checkout.session.completed', created, 'unpaid');
  const pendingDelivery = await delivery(older);
  assert.equal(pendingDelivery.processedAt, undefined);
  await send(initial.call, superseded, 'checkout.session.expired', created, 'unpaid', f.sessions[0].id);
  assert.equal((await delivery(superseded)).processedAt, undefined);

  const restarted = start();
  assert.deepEqual(await delivery(older), pendingDelivery);
  await restarted.sweep();
  const recovered = await delivery(older);
  assert.ok(recovered.processedAt);
  const supersededDelivery = await delivery(superseded);
  assert.ok(supersededDelivery.processedAt);
  assert.deepEqual(await restarted.call(finance, 'founder'), captured);

  await send(restarted.call, older, 'checkout.session.completed', created, 'unpaid');
  assert.deepEqual(await delivery(older), recovered);
  await restarted.sweep();
  assert.deepEqual(await delivery(older), recovered);
  assert.deepEqual(await delivery(newer), newerDelivery);
  assert.deepEqual(await delivery(superseded), supersededDelivery);
  assert.deepEqual((await restarted.call(customer, 'customer')).body.payment,
    { status: 'captured', amountMinor: 3525, revision: 2, supplements, receipt: 'pi_2' });
  assert.deepEqual(f.writes.map(entry => entry.operation), ['sessions', 'expire', 'sessions', 'capture']);
});

test('a revised fare cancels the old authorization and only captures the newly accepted amount', async t => {
  const f = await fixture(t);
  const app = await f.start();
  t.after(app.close);
  assert.equal((await app.call(confirm, 'admin', {})).body.revision, 1);
  assert.equal((await app.call(customer, 'other', accepts(3525, 1))).status, 404);
  assert.equal((await app.call(customer, 'customer', accepts(3525, 1))).status, 200);
  f.authorize(0);
  assert.equal((await app.call(confirm, 'admin', { amountMinor: 4210 })).body.revision, 2);
  assert.equal(f.sessions[0].payment_intent?.status, 'canceled');
  assert.equal((await app.call(customer, 'customer', accepts(3525, 1))).status, 409);
  assert.equal((await app.call(customer, 'customer', accepts(4210, 2))).status, 200);
  f.authorize(1);
  await f.setRide('completed');
  const receipts = await Promise.all([app.call(customer, 'customer'), app.call(customer, 'customer')]);
  assert.deepEqual(receipts.map(result => result.body.payment), Array(2).fill({ status: 'captured', amountMinor: 4210, revision: 2, receipt: 'pi_2' }));
  assert.equal(f.writes.filter(entry => entry.operation === 'capture').length, 1);
  assert.equal(f.sessions[0].payment_intent?.amount_received, 0);
});

test('cancelling an authorized ride releases Checkout once across repeated reads and a restart', async t => {
  const f = await fixture(t);
  const app = await f.start();
  try {
    assert.equal((await app.call(confirm, 'admin', {})).status, 200);
    assert.equal((await app.call(customer, 'customer', accepts(3525, 1))).status, 200);
    f.authorize(0);
    await f.setRide('cancelled');
    const released = { status: 'released', amountMinor: 3525, revision: 1 };
    const results = await Promise.all([app.call(customer, 'customer'), app.call(customer, 'customer')]);
    for (const result of results) {
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.payment, released);
    }
  } finally {
    await app.close();
  }

  const restarted = await f.start();
  t.after(restarted.close);
  const result = await restarted.call(customer, 'customer');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.payment, { status: 'released', amountMinor: 3525, revision: 1 });
  assert.equal(f.sessions[0].payment_intent?.amount_received, 0);
  assert.deepEqual(f.writes.map(entry => entry.operation), ['sessions', 'cancel']);
});

test('expired authorization requires explicit acceptance again and survives a restart', async t => {
  const f = await fixture(t);
  const initial = await f.start();
  await initial.call(confirm, 'admin', {});
  await initial.call(customer, 'customer', accepts(3525, 1));
  f.authorize(0);
  f.sessions[0].payment_intent!.status = 'canceled';
  await initial.close();
  const restarted = await f.start();
  t.after(restarted.close);
  assert.deepEqual((await restarted.call(customer, 'customer')).body.payment, { status: 'expired', amountMinor: 3525, revision: 1 });
  assert.equal(f.sessions.length, 1);
  const renewals = await Promise.all(Array.from({ length: 2 }, () => restarted.call(customer, 'customer', accepts(3525, 1))));
  assert.deepEqual(renewals.map(result => result.status).sort(), [200, 409]);
  assert.equal((await restarted.call(customer, 'customer')).body.payment.revision, 2);
  assert.equal(f.sessions.length, 2);
  assert.equal(new Set(f.writes.filter(entry => entry.operation === 'sessions').map(entry => entry.key)).size, 2);
});

test('a captured Stripe intent cannot be replaced even before booking status catches up', async t => {
  const f = await fixture(t);
  const app = await f.start();
  t.after(app.close);
  await app.call(confirm, 'admin', {});
  await app.call(customer, 'customer', accepts(3525, 1));
  f.authorize(0);
  const intent = f.sessions[0].payment_intent!;
  intent.status = 'succeeded';
  intent.amount_received = 3525;
  assert.equal((await app.call(confirm, 'admin', { amountMinor: 4000 })).status, 409);
  assert.equal((await app.call(customer, 'customer', accepts(3525, 1))).status, 409);
  assert.equal(f.sessions.length, 1);
});

test('changing the fare expires an unpaid Checkout link instead of allowing stale payment', async t => {
  const f = await fixture(t);
  const app = await f.start();
  t.after(app.close);
  await app.call(confirm, 'admin', {});
  await app.call(customer, 'customer', accepts(3525, 1));
  assert.equal((await app.call(confirm, 'admin', { amountMinor: 4000 })).body.revision, 2);
  assert.equal(f.sessions[0].status, 'expired');
  assert.equal((await app.call(customer, 'customer', accepts(4000, 1))).status, 409);
  assert.equal((await app.call(customer, 'customer', accepts(4000, 2))).status, 200);
  assert.equal(f.sessions.at(-1)?.amount_total, 4000);
});

for (const finalState of ['completed', 'cancelled'] as const) {
  test(`background reconciliation settles a ${finalState} ride without a customer return or webhook`, async t => {
    const f = await fixture(t);
    function restart() {
      const interval = t.mock.method(globalThis, 'setInterval', (_sweep: () => Promise<void>) => ({ unref() {} }));
      try {
        const call = dispatch(f.createApp());
        assert.equal(interval.mock.calls.length, 1);
        const [sweep, delay] = interval.mock.calls[0].arguments;
        assert.equal(delay, 5000);
        return { call, sweep };
      } finally { interval.mock.restore(); }
    }
    const initial = restart();
    assert.equal((await initial.call(confirm, 'admin', {})).status, 200);
    assert.equal((await initial.call(customer, 'customer', accepts(3525, 1))).status, 200);
    f.authorize(0);
    await initial.sweep();
    assert.deepEqual(f.writes.map(write => write.operation), ['sessions']);

    // The customer closes Ride. Only the persisted trip state and worker change.
    await f.setRide(finalState);
    const recovered = restart();
    await recovered.sweep();
    const action = finalState === 'completed' ? 'capture' : 'cancel';
    assert.deepEqual(f.writes.map(write => write.operation), ['sessions', action]);
    assert.equal(f.sessions[0].payment_intent?.amount_received, finalState === 'completed' ? 3525 : 0);
    await recovered.sweep();
    const restartedAgain = restart();
    await restartedAgain.sweep();
    assert.deepEqual(f.writes.map(write => write.operation), ['sessions', action]);

    const founder = await restartedAgain.call('/operations/staging-checkout/finance', 'founder');
    assert.equal(founder.status, 200);
    assert.deepEqual(founder.body.totals, {
      capturedMinor: finalState === 'completed' ? 3525 : 0,
      refundedMinor: 0,
      netMinor: finalState === 'completed' ? 3525 : 0,
    });
    // Reopening Ride observes the settled state without another provider mutation.
    const returned = await restartedAgain.call(customer, 'customer');
    assert.deepEqual(returned.body.payment, {
      status: finalState === 'completed' ? 'captured' : 'released', amountMinor: 3525, revision: 1,
      ...(finalState === 'completed' ? { receipt: 'pi_1' } : {}),
    });
    assert.deepEqual(f.writes.map(write => write.operation), ['sessions', action]);
  });
}
