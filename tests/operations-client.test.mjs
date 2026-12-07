import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const require = createRequire(path.join(process.cwd(), 'apps/admin/package.json'));
const { build } = createRequire(require.resolve('vite'))('esbuild');
const result = await build({ entryPoints: [path.join(process.cwd(), 'packages/auth/src/services/operations-client.ts')],
  bundle: true, write: false, platform: 'node', format: 'cjs' });
const module = { exports: {} };
const artifact = process.argv.find(arg => arg.startsWith('--artifact='))?.slice('--artifact='.length);
new Function('require', 'module', 'exports', artifact ? readFileSync(artifact, 'utf8') : result.outputFiles[0].text)(require, module, module.exports);
const { VerifiedOperationsClient } = module.exports;
const identity = { userId: 'synthetic-driver', role: 'driver', status: 'active', permissions: ['driver:update_status'] };
function provider() {
  return { signInWithGoogle: async () => ({ isAuthenticated: true }),
    getSession: async () => ({ authenticated: true, token: 'synthetic-token' }),
    signOut: async () => {} };
}
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('Microsoft sign-in remembers the opt-in and still requires a verified Driver role', async () => {
  const calls = [];
  const auth = {
    ...provider(),
    rememberSession: async remember => { calls.push(remember); },
    signInWithMicrosoft: async () => { calls.push('microsoft'); return { isAuthenticated: true }; },
    signInWithGoogle: async () => assert.fail('Google must not be called'),
  };
  const driver = new VerifiedOperationsClient(auth, 'https://synthetic.invalid/api/v1', 'driver', async (url, options) => {
    assert.equal(new URL(url).pathname, '/api/v1/auth/session');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
    return response({ success: true, identity });
  });
  assert.deepEqual(await driver.connect(undefined, true, 'microsoft'), identity);
  assert.deepEqual(calls, [true, 'microsoft']);

  const customer = { ...identity, role: 'customer' };
  const ride = new VerifiedOperationsClient(auth, 'https://synthetic.invalid/api/v1', 'customer', async url => {
    assert.equal(new URL(url).pathname, '/api/v1/auth/customer-session');
    return response({ success: true, identity: customer });
  });
  assert.deepEqual(await ride.connect(undefined, false, 'microsoft'), customer);

  const denied = new VerifiedOperationsClient(auth, 'https://synthetic.invalid/api/v1', 'driver', async () => {
    return response({ success: true, identity: { ...identity, role: 'customer' } });
  });
  await assert.rejects(denied.connect(undefined, false, 'microsoft'), { code: 'PORTAL_ACCESS_DENIED' });

  for (const role of ['admin', 'founder']) {
    const restricted = new VerifiedOperationsClient(auth, 'https://synthetic.invalid/api/v1', role, async () => {
      assert.fail('The restricted portal must not send an API request');
    });
    const previousCalls = calls.length;
    await assert.rejects(restricted.connect(undefined, false, 'microsoft'), { code: 'PORTAL_ACCESS_DENIED' });
    assert.equal(calls.length, previousCalls);
  }
});

test('Microsoft linking targets the existing Firebase UID and revalidates it with the API', async () => {
  const linkedTo = [];
  const auth = { ...provider(), linkMicrosoftAccount: async userId => { linkedTo.push(userId); } };
  let serverIdentity = identity;
  const driver = new VerifiedOperationsClient(auth, 'https://synthetic.invalid/api/v1', 'driver', async () => {
    return response({ success: true, identity: serverIdentity });
  });
  const signedIn = await driver.connect();
  await driver.linkMicrosoftAccount(signedIn.userId);
  serverIdentity = { ...identity, userId: 'another-driver' };
  await assert.rejects(driver.linkMicrosoftAccount(signedIn.userId), { code: 'PORTAL_ACCESS_DENIED' });
  assert.deepEqual(linkedTo, [identity.userId, identity.userId]);
});

test('a remembered session revalidates the portal role without starting another sign-in', async () => {
  const events = [];
  const p = {
    ...provider(),
    rememberSession: async remember => { events.push(['remember', remember]); },
    signInWithGoogle: async () => { events.push('google'); return { isAuthenticated: true }; },
    signOut: async () => { events.push('signout'); },
  };
  let serverRole = 'driver';
  const fetchSession = async url => {
    assert.match(url, /\/auth\/session$/);
    return response({ success: true, identity: { ...identity, role: serverRole } });
  };
  const createClient = () => new VerifiedOperationsClient(p, 'https://synthetic.invalid/api/v1', 'driver', fetchSession);
  const first = createClient();
  await first.connect(undefined, true);
  await first.disconnect(false);
  const reopened = createClient();
  assert.deepEqual(await reopened.verifySession(), identity);
  serverRole = 'admin';
  await assert.rejects(reopened.verifySession(), { code: 'PORTAL_ACCESS_DENIED' });
  await reopened.disconnect();
  assert.deepEqual(events, [['remember', true], 'google', 'signout']);
});

test('Google success alone does not open operations without verified server identity', async () => {
  for (const body of [{ success: true }, { success: true, identity: { ...identity, role: 'admin' } },
    { success: true, identity: { ...identity, status: 'inactive' } }]) {
    const client = new VerifiedOperationsClient(provider(), 'https://synthetic.invalid/api/v1', 'driver', async () => response(body));
    await assert.rejects(client.connect());
  }
  const denied = new VerifiedOperationsClient(provider(), 'https://synthetic.invalid/api/v1', 'driver', async () => response({ success: false }, 401));
  await assert.rejects(denied.connect());
});

test('Founder OS and Tower require distinct server-verified access', async () => {
  const founder = { ...identity, userId: 'synthetic-founder', role: 'founder', permissions: ['founder:read'] };
  const admin = { ...identity, userId: 'synthetic-admin', role: 'admin', permissions: ['founder:read'] };
  const createClient = (portal, account) => new VerifiedOperationsClient(provider(), 'https://synthetic.invalid/api/v1', portal, async url => {
    assert.match(url, /\/auth\/session$/);
    return response({ success: true, identity: account });
  });
  assert.deepEqual(await createClient('founder', founder).verifySession(), founder);
  await assert.rejects(createClient('founder', { ...founder, permissions: [] }).verifySession(), { code: 'PORTAL_ACCESS_DENIED' });
  await assert.rejects(createClient('founder', admin).verifySession(), { code: 'PORTAL_ACCESS_DENIED' });
  await assert.rejects(createClient('admin', founder).verifySession(), { code: 'PORTAL_ACCESS_DENIED' });
});

test('browser fetch is called without the operations client as receiver', async () => {
  const admin = { ...identity, role: 'admin' };
  const client = new VerifiedOperationsClient(provider(), 'https://synthetic.invalid/api/v1', 'admin',
    async function () {
      assert.equal(this, undefined);
      return response({ success: true, identity: admin });
    });
  assert.deepEqual(await client.connect(), admin);
});

test('verified requests use the current SDK bearer, no-store and stable operation key', async () => {
  const p = provider(); const calls = [];
  const client = new VerifiedOperationsClient(p, 'https://synthetic.invalid/api/v1', 'driver', async (url, options) => {
    calls.push({ url, options }); return response(url.endsWith('/auth/session') ? { success: true, identity } : { success: true });
  });
  assert.deepEqual(await client.connect(), identity);
  p.getSession = async () => ({ authenticated: true, token: 'synthetic-refreshed' });
  await client.request('/operations/bookings/synthetic/status', { body: { status: 'accepted', expectedVersion: 2 }, key: 'synthetic-stable-key' });
  assert.equal(calls[1].options.headers.Authorization, 'Bearer synthetic-refreshed');
  assert.equal(calls[1].options.headers['Idempotency-Key'], 'synthetic-stable-key');
  assert.equal(calls[1].options.cache, 'no-store');
  assert.equal(calls[1].options.method, 'POST');
  assert.doesNotMatch(calls[1].options.body, /synthetic-refreshed|role/);
  await assert.rejects(client.request('https://other.invalid/'));
  await assert.rejects(client.request('/operations/../secret'));
});

test('revoked session unmount callback fires and subsequent requests fail closed', async () => {
  let revoked = false, closed = 0;
  const client = new VerifiedOperationsClient(provider(), 'https://synthetic.invalid/api/v1', 'driver', async () =>
    revoked ? response({ success: false }, 401) : response({ success: true, identity }), () => closed++);
  await client.connect(); revoked = true;
  await assert.rejects(client.request('/operations/bookings'));
  assert.equal(closed, 1);
  await assert.rejects(client.request('/operations/bookings'), error => error.code === 'SESSION_CLOSED');
});

test('non-JSON unauthorized responses revoke the session before parsing the body', async () => {
  for (const content of ['<html>Unauthorized</html>', '', '{invalid']) {
    let closed = 0, signedOut = 0, calls = 0;
    const p = provider(); p.signOut = async () => { signedOut++; };
    const client = new VerifiedOperationsClient(p, 'https://synthetic.invalid/api/v1', 'driver', async () => {
      calls++;
      return new Response(content, { status: 401 });
    }, () => { closed++; });
    await assert.rejects(client.request('/operations/bookings'));
    assert.equal(closed, 1);
    assert.equal(signedOut, 1);
    await assert.rejects(client.request('/operations/bookings'), error => error.code === 'SESSION_CLOSED');
    assert.equal(calls, 1);
  }
});

test('a failing unauthorized callback cannot prevent provider sign-out', async () => {
  let signedOut = 0;
  const p = provider(); p.signOut = async () => { signedOut++; };
  const client = new VerifiedOperationsClient(p, 'https://synthetic.invalid/api/v1', 'driver',
    async () => response({ success: false }, 401), () => { throw new Error('synthetic presentation failure'); });
  await assert.rejects(client.request('/operations/bookings'), /synthetic presentation failure/);
  assert.equal(signedOut, 1);
  await assert.rejects(client.request('/operations/bookings'), error => error.code === 'SESSION_CLOSED');
});

test('logout cancels delayed login; driver availability is withdrawn before sign-out', async () => {
  let release;
  const p = provider(); p.signInWithGoogle = () => new Promise(resolve => { release = resolve; });
  const client = new VerifiedOperationsClient(p, 'https://synthetic.invalid/api/v1', 'driver', async () => assert.fail('closed login must not fetch'));
  const pending = client.connect(); await client.disconnect(); release({ isAuthenticated: true }); await assert.rejects(pending);
  const calls = [];
  const q = provider(); q.signOut = async () => { calls.push('signout'); };
  const driver = new VerifiedOperationsClient(q, 'https://synthetic.invalid/api/v1', 'driver', async (url, options) => {
    if (url.endsWith('/auth/session')) return response({ success: true, identity });
    calls.push(JSON.parse(options.body).availability);
    return response({ success: true, driver: { vehicleId: 'synthetic-vehicle' } });
  });
  await driver.connect();
  await driver.request('/operations/drivers/me/presence', { body: { availability: 'available', vehicleId: 'synthetic-vehicle' } });
  await driver.disconnect();
  assert.deepEqual(calls, ['available', 'unavailable', 'signout']);
});

test('customer sign-in uses the explicitly scoped session endpoint before requesting own resources', async () => {
  const calls = [];
  const client = new VerifiedOperationsClient(provider(), 'https://synthetic.invalid/api/v1', 'customer', async (url) => {
    calls.push(url);
    return response(url.endsWith('/auth/customer-session')
      ? { success:true, identity: { ...identity, role:'customer', permissions:['book:ride'], scope:'customer' } }
      : { success:true,bookings:[] });
  });
  assert.equal((await client.connect()).role, 'customer');
  await client.request('/customer/bookings');
  assert.ok(calls[0].endsWith('/auth/customer-session'));
  assert.ok(calls[1].endsWith('/customer/bookings'));
});

test('failed GPS stop does not skip availability withdrawal or local sign-out', async () => {
  const calls = [];
  const p = provider();
  p.signOut = async () => { calls.push('signout'); };
  const client = new VerifiedOperationsClient(p, 'https://synthetic.invalid/api/v1', 'driver', async (url, options) => {
    if (url.endsWith('/auth/session')) return response({ success: true, identity });
    const body = JSON.parse(options.body);
    if (url.endsWith('/location')) {
      if (body.sharing) return response({ success: true, sharing: true, sessionId: 'synthetic-session' });
      calls.push('stop-gps');
      throw new TypeError('synthetic network failure');
    }
    calls.push(body.availability);
    return response({ success: true, driver: { vehicleId: 'synthetic-vehicle' } });
  });
  await client.connect();
  await client.request('/operations/drivers/me/presence', { body: { availability: 'available', vehicleId: 'synthetic-vehicle' } });
  await client.request('/operations/bookings/synthetic-booking/location', { body: { sharing: true } });
  await client.disconnect();
  assert.deepEqual(calls, ['available', 'stop-gps', 'unavailable', 'signout']);
  await assert.rejects(client.request('/operations/bookings'), error => error.code === 'SESSION_CLOSED');
});

test('a response body arriving after logout cannot return operational data', async () => {
  let releaseBody, readingBody;
  const bodyStarted = new Promise(resolve => { readingBody = resolve; });
  const client = new VerifiedOperationsClient(provider(), 'https://synthetic.invalid/api/v1', 'driver', async () => ({
    ok: true, status: 200,
    json() {
      readingBody();
      return new Promise(resolve => { releaseBody = resolve; });
    },
  }));
  const pending = client.request('/operations/bookings');
  await bodyStarted;
  await client.disconnect();
  const rejected = assert.rejects(pending, { code: 'SESSION_CLOSED' });
  releaseBody({ success: true, bookings: [{ id: 'synthetic-private-booking' }] });
  await rejected;
});

test('session revocation also rejects an earlier response still reading its body', async () => {
  let releaseBody, readingBody, signedOut = 0;
  const bodyStarted = new Promise(resolve => { readingBody = resolve; });
  const p = provider();
  p.signOut = async () => { signedOut++; };
  const client = new VerifiedOperationsClient(p, 'https://synthetic.invalid/api/v1', 'driver', async url => {
    if (url.endsWith('/auth/session')) return response({ success: false }, 401);
    return { ok: true, status: 200, json() {
      readingBody();
      return new Promise(resolve => { releaseBody = resolve; });
    } };
  });
  const pending = client.request('/operations/bookings');
  await bodyStarted;
  await assert.rejects(client.verifySession());
  assert.equal(signedOut, 1);
  const rejected = assert.rejects(pending, { code: 'SESSION_CLOSED' });
  releaseBody({ success: true, bookings: [{ id: 'synthetic-private-booking' }] });
  await rejected;
});
