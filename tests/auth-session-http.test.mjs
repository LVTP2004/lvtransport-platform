import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';

const root = process.cwd();
const apiRequire = createRequire(path.join(root, 'apps/api/package.json'));
const adminRequire = createRequire(path.join(root, 'apps/admin/package.json'));
const { build } = createRequire(adminRequire.resolve('vite'))('esbuild');
const result = await build({
  stdin: { resolveDir: root, contents: `
    export { createAuthSessionRoutes } from './apps/api/src/routes/v1/auth-session.routes.ts';
    export { createFirebaseEmailCodeService } from './apps/api/src/auth/services/email-code.service.ts';
    export { createEmailCodeService } from './apps/api/src/auth/services/email-code.service.ts';
  ` },
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['express'],
});
const module = { exports: {} };
new Function('require', 'module', 'exports', result.outputFiles[0].text)(apiRequire, module, module.exports);
const express = apiRequire('express');

test('email codes expire, enforce attempt limits and recheck revoked driver access before minting', async () => {
  let now = 1_000_000;
  let deliveredCode;
  let minted = 0;
  const account = { uid: 'synthetic-driver', email: 'driver@example.invalid', emailVerified: true,
    disabled: false, role: 'driver', status: 'active' };
  const service = module.exports.createEmailCodeService({
    signingKey: randomBytes(32),
    async lookup() { return account; },
    async send(_email, code) { deliveredCode = code; },
    async mintSession() { minted++; return 'synthetic-session'; },
  }, () => now);
  const issue = async () => {
    const challenge = service.issue(account.email, 'driver');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(deliveredCode, /^\d{6}$/);
    return challenge;
  };
  const expired = await issue();
  now += 5 * 60_000;
  assert.equal(await service.redeem(account.email, 'driver', expired, deliveredCode), undefined);

  const exhausted = await issue();
  const correct = deliveredCode;
  const wrong = correct === '000000' ? '000001' : '000000';
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal(await service.redeem(account.email, 'driver', exhausted, wrong), undefined);
  }
  assert.equal(await service.redeem(account.email, 'driver', exhausted, correct), undefined);

  now += 60_000;
  const revoked = await issue();
  account.status = 'suspended';
  assert.equal(await service.redeem(account.email, 'driver', revoked, deliveredCode), undefined);
  assert.equal(minted, 0);

  account.status = 'active';
  now += 60_000;
  const valid = await issue();
  assert.equal(await service.redeem(account.email, 'founder', valid, deliveredCode), undefined);
  assert.equal(await service.redeem(account.email, 'driver', valid, deliveredCode), 'synthetic-session');
  assert.equal(minted, 1);
});

test('HTTP session endpoint requires verified identity and never returns the bearer', async () => {
  const app = express();
  let calls = 0;
  app.use('/api/v1/auth', module.exports.createAuthSessionRoutes(async token => {
    calls++;
    if (token !== 'synthetic-valid-token') throw new Error('synthetic verification rejection');
    return { userId: 'synthetic-driver', role: 'driver', status: 'active' };
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/api/v1/auth/session`;
  try {
    const absent = await fetch(endpoint + '?role=super_admin');
    assert.equal(absent.status, 401);
    assert.equal(calls, 0);
    assert.equal(absent.headers.get('cache-control'), 'no-store');
    const rejected = await fetch(endpoint, { headers: { Authorization: 'Bearer synthetic-invalid' } });
    assert.equal(rejected.status, 401);
    const accepted = await fetch(endpoint + '?role=super_admin', {
      headers: { Authorization: 'Bearer synthetic-valid-token' },
    });
    assert.equal(accepted.status, 200);
    const body = await accepted.json();
    assert.deepEqual(body, { success: true, identity: {
      userId: 'synthetic-driver', role: 'driver', status: 'active', permissions: ['driver:update_status'],
    } });
    assert.doesNotMatch(JSON.stringify(body), /synthetic-valid-token|super_admin/);
    assert.equal(accepted.headers.get('cache-control'), 'no-store');
    const method = await fetch(endpoint, { method: 'POST' });
    assert.equal(method.status, 404);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('scoped customer session cannot unlock the strict operational session', async () => {
  const app = express();
  app.use('/api/v1/auth', module.exports.createAuthSessionRoutes(
    async () => { throw new Error('Synthetic account has no operational grant'); },
    async token => {
      if (token !== 'synthetic-customer-token') throw new Error('Synthetic invalid identity');
      return { userId:'synthetic-customer',role:'customer',status:'active' };
    },
  ));
  const server = app.listen(0,'127.0.0.1'); await once(server,'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/auth`;
  try {
    const options = { headers:{Authorization:'Bearer synthetic-customer-token'} };
    const customer = await fetch(base + '/customer-session?role=admin', options);
    assert.equal(customer.status,200);
    const body = await customer.json();
    assert.equal(body.identity.scope,'customer');
    assert.equal(body.identity.role,'customer');
    assert.deepEqual(body.identity.permissions,['book:ride','manage:profile']);
    assert.equal((await fetch(base + '/session',options)).status,401);
    assert.equal((await fetch(base + '/customer-session')).status,401);
  } finally { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); }
});

test('email code is delivered to a verified account, bound to its portal and consumed only once', async () => {
  const app = express();
  const email = 'driver@example.invalid';
  let code;
  const delivery = Promise.withResolvers();
  const codeAvailable = Promise.withResolvers();
  const minted = [];
  const account = { uid: 'staging-driver', email, emailVerified: true, disabled: false,
    customClaims: { role: 'driver', status: 'active' } };
  const emailCodes = module.exports.createFirebaseEmailCodeService({
    async getUserByEmail(address) {
      assert.equal(address, email);
      return account;
    },
    async createCustomToken(uid) {
      minted.push(uid);
      return 'fixture-custom-token';
    },
  }, {
    signingKey: randomBytes(32),
    async send(address, sentCode, portal) {
      assert.equal(address, email);
      assert.equal(portal, 'driver');
      code = sentCode;
      codeAvailable.resolve();
      await delivery.promise;
    },
  });
  app.use(express.json());
  app.use('/auth', module.exports.createAuthSessionRoutes(async () => { throw Error('Unexpected bearer token'); }, undefined, emailCodes));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/auth`;
  const post = (route, body) => fetch(base + '/email-code/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    assert.deepEqual(await (await fetch(base + '/sign-in-methods')).json(), { emailCode: true });
    const issued = await post('request', { email, portal: 'driver' });
    assert.equal(issued.status, 202);
    const { challengeId } = await issued.json();
    await codeAvailable.promise;
    assert.match(code, /^\d{6}$/);
    const redeem = { email, portal: 'driver', challengeId, code };
    assert.equal((await post('redeem', { ...redeem, portal: 'admin' })).status, 401);
    assert.equal((await post('redeem', redeem)).status, 401);
    assert.deepEqual(minted, []);
    delivery.resolve();
    const results = await Promise.all([post('redeem', redeem), post('redeem', redeem)]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 401]);
    const accepted = results.find(result => result.status === 200);
    assert.equal(accepted.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await accepted.json(), { success: true, token: 'fixture-custom-token' });
    assert.deepEqual(minted, ['staging-driver']);
  } finally {
    delivery.resolve();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
