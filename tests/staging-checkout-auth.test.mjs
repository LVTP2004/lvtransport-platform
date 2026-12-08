import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { duplexPair, Writable } from 'node:stream';
import test from 'node:test';

const apiRequire = createRequire(new URL('../apps/api/package.json', import.meta.url));
const adminRequire = createRequire(new URL('../apps/admin/package.json', import.meta.url));
const { build } = createRequire(adminRequire.resolve('vite'))('esbuild');
const bundle = await build({
  entryPoints: ['apps/api/src/staging-checkout-server.ts'],
  bundle: true, write: false, platform: 'node', format: 'cjs',
  external: ['express', 'firebase-admin/app', 'firebase-admin/auth'],
});
const runEntry = new Function('require', 'process', 'fetch', bundle.outputFiles[0].text);

const projectId = 'synthetic-staging';
const smtp = {
  SMTP_HOST: 'mail.example.invalid', SMTP_PORT: '465',
  SMTP_USER: 'sender@example.invalid', SMTP_PASS: 'synthetic-password',
};
const authPath = '/api/v1/auth';

// Use Node's HTTP parser and Express routing with a socket pair made of streams.
function send(server, path, body) {
  const [client, peer] = duplexPair();
  server.emit('connection', peer);
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request({
      path, createConnection: () => client,
      method: payload === undefined ? 'GET' : 'POST',
      headers: payload === undefined ? {} : {
        'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload),
      },
    }, async res => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        const text = Buffer.concat(chunks).toString();
        resolve({ status: res.statusCode, headers: res.headers,
          body: res.headers['content-type']?.includes('application/json') ? JSON.parse(text) : text });
      } catch (error) {
        reject(error);
      }
    });
    req.once('error', reject);
    req.end(payload);
  }).finally(() => { client.destroy(); peer.destroy(); });
}

function fixture(t) {
  const root = mkdtempSync('/tmp/lvtp-checkout-auth-');
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const credentials = join(root, 'credentials.json');
  writeFileSync(credentials, JSON.stringify({ type: 'service_account', project_id: projectId }), { mode: 0o600 });
  const accounts = new Map();
  const deliveries = new EventEmitter();
  const minted = [];
  const lookups = [];
  const readinessLookups = [];
  const firebase = {
    async getUsers(identifiers) {
      readinessLookups.push(identifiers);
      return { users: [], notFound: identifiers };
    },
    async getUserByEmail(email) {
      lookups.push(email);
      return accounts.get(email);
    },
    async createCustomToken(uid) {
      minted.push(uid);
      return `synthetic-token-${uid}`;
    },
  };
  const app = {};
  const credential = {};
  let server;
  const mailByDirectory = new Map();
  const dependencies = {
    express: Object.assign(function () {
      const application = apiRequire('express')();
      application.listen = (port, host) => {
        assert.equal(port, 41001);
        assert.equal(host, '127.0.0.1');
        server = createServer(application);
        return server;
      };
      return application;
    }, apiRequire('express')),
    'firebase-admin/app': {
      applicationDefault: () => credential,
      initializeApp(options) {
        assert.deepEqual(options, { projectId, credential });
        return app;
      },
    },
    'firebase-admin/auth': {
      getAuth(value) {
        assert.equal(value, app);
        return firebase;
      },
    },
    'node:fs/promises': {
      ...fsPromises,
      async rm(directory, options) {
        await fsPromises.rm(directory, options);
        const mail = mailByDirectory.get(directory);
        if (mail) {
          mailByDirectory.delete(directory);
          // Wait until the sender finishes its cleanup and marks the challenge delivered.
          setImmediate(() => deliveries.emit('mail', mail));
        }
      },
    },
    'node:child_process': {
      spawn(file, args) {
        assert.equal(file, '/usr/bin/curl');
        assert.deepEqual(args, ['-q', '--config', '-']);
        const child = new EventEmitter();
        child.stdin = new Writable({
          write(buffer, _encoding, done) {
            const config = buffer.toString();
            const file = config.match(/^upload-file = "([^"]+)"$/m)[1];
            mailByDirectory.set(dirname(file), { config, message: readFileSync(file, 'utf8') });
            setImmediate(() => child.emit('close', 0));
            done();
          },
        });
        return child;
      },
    },
  };
  return {
    accounts, deliveries, minted, lookups, readinessLookups, root,
    start(overrides = {}) {
      runEntry(id => dependencies[id] ?? apiRequire(id), {
        cwd: () => root, env: {
          LVTP_FIREBASE_MODE: 'staging', LVTP_STAGING_FIREBASE_PROJECT_ID: projectId,
          GOOGLE_APPLICATION_CREDENTIALS: credentials,
          STRIPE_STAGING_CHECKOUT_ORIGIN: 'http://127.0.0.1:41000', PORT: '41001',
          ...overrides,
        },
      }, () => assert.fail('Unexpected outbound fetch'));
      assert.ok(server);
      return (path, body) => send(server, path, body);
    },
  };
}

test('staging entry point delivers and redeems codes only for the matching portal', { timeout: 5000 }, async t => {
  const { start, accounts, deliveries, minted, lookups } = fixture(t);
  const call = start({ ...smtp, STRIPE_TEST_SECRET_KEY: 'sk_test_Synthetic' });
  assert.deepEqual((await call('/health')).body, { staging: true, payments: 'stripe-test' });
  const methods = await call(authPath + '/sign-in-methods');
  assert.equal(methods.status, 200);
  assert.equal(methods.headers['cache-control'], 'no-store');
  assert.deepEqual(methods.body, { emailCode: true });

  const issue = body => call(authPath + '/email-code/request', body);
  const redeem = body => call(authPath + '/email-code/redeem', body);
  const portals = ['customer', 'driver', 'admin', 'founder'];
  for (const portal of portals) {
    const email = portal + '@example.invalid';
    const uid = 'synthetic-' + portal;
    accounts.set(email, { uid, email, emailVerified: true, disabled: false,
      customClaims: portal === 'customer' ? {} : { role: portal, status: 'active' } });

    const mail = once(deliveries, 'mail', { signal: AbortSignal.timeout(2000) });
    const issued = await issue({ email, portal });
    assert.equal(issued.status, 202);
    const { challengeId } = issued.body;
    const [{ config, message }] = await mail;
    assert.match(config, /^url = "smtps:\/\/mail\.example\.invalid:465"$/m);
    assert.match(config, /^ssl-reqd$/m);
    assert.ok(message.includes('To: ' + email + '\r\n'));
    const code = message.match(new RegExp(portal + ' sign-in code is: (\\d{6})'))[1];
    const input = { email, portal, challengeId, code };
    assert.equal((await redeem({ ...input, portal: portal === 'admin' ? 'founder' : 'admin' })).status, 401);
    const accepted = await redeem(input);
    assert.equal(accepted.status, 200);
    assert.deepEqual(accepted.body, { success: true, token: 'synthetic-token-' + uid });
    assert.equal((await redeem(input)).status, 401);
  }

  const email = 'driver-without-admin-grant@example.invalid';
  accounts.set(email, { uid: 'other-driver', email, emailVerified: true, disabled: false,
    customClaims: { role: 'driver', status: 'active' } });
  deliveries.on('mail', () => assert.fail('Driver must not receive an admin code'));
  const denied = await issue({ email, portal: 'admin' });
  assert.equal(denied.status, 202);
  assert.equal(lookups.at(-1), email);
  assert.equal((await redeem({ email, portal: 'admin', challengeId: denied.body.challengeId, code: '000000' })).status, 401);
  assert.deepEqual(minted, portals.map(portal => 'synthetic-' + portal));
});

test('staging readiness is an explicit read-only dependency check', async t => {
  const { start, root, readinessLookups } = fixture(t);
  writeFileSync(join(root, 'bookings.json'), '{"bookings":[],"idempotencyIndex":{}}', { mode: 0o600 });
  const call = start();
  const response = await call('/api/v1/health/readiness');
  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.body, {
    ok: true, status: 'ready', health: 'READY', verification: 'READ_ONLY',
    dependencies: { firebaseAuth: 'passed', bookingPersistence: 'passed' },
    service: '@lvtransport/api', scope: 'dependency-readiness', environment: 'staging',
    time: response.body.time,
  });
  assert.ok(Number.isFinite(Date.parse(response.body.time)));
  assert.equal(readinessLookups.length, 1);
  assert.match(readinessLookups[0][0].uid, /^lvtp-staging-readiness-[a-f0-9-]{36}$/);
});

test('staging readiness returns a sanitized 503 when persistence is absent', async t => {
  const { start } = fixture(t);
  const response = await start()('/api/v1/health/readiness');
  assert.equal(response.status, 503);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.body.health, 'NOT_READY');
  assert.deepEqual(response.body.dependencies, { firebaseAuth: 'passed', bookingPersistence: 'absent' });
  assert.equal(response.body.environment, 'staging');
});

test('staging entry point keeps email code routes disabled without valid explicit SMTP', async t => {
  for (const config of [{}, { ...smtp, SMTP_PASS: undefined }, { ...smtp, SMTP_PORT: 'invalid' }]) {
    const { start, lookups } = fixture(t);
    const call = start(config);
    assert.deepEqual((await call('/health')).body, { staging: true, payments: 'disabled' });
    assert.deepEqual((await call(authPath + '/sign-in-methods')).body, { emailCode: false });
    for (const route of ['request', 'redeem']) {
      assert.equal((await call(authPath + '/email-code/' + route, { email: 'driver@example.invalid', portal: 'driver' })).status, 404);
    }
    assert.deepEqual(lookups, []);
  }
});

test('staging entry point rejects unsafe Firebase and Stripe configuration', t => {
  const { start } = fixture(t);
  assert.throws(() => start({ ...smtp, LVTP_FIREBASE_MODE: 'production' }), /Isolated staging project/);
  for (const overrides of [
    { LVTP_STAGING_FIREBASE_PROJECT_ID: 'lv-tranport' },
    { GCLOUD_PROJECT: 'lv-tranport' },
    { GOOGLE_CLOUD_PROJECT: 'lv-tranport' },
    { FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' },
  ]) {
    assert.throws(() => start({ ...smtp, ...overrides }), /Invalid isolated Firebase staging configuration/);
  }
  assert.throws(() => start({ ...smtp, LVTP_STAGING_FIREBASE_PROJECT_ID: 'other-staging' }), /Staging Firebase service account project mismatch/);
  assert.throws(() => start({ ...smtp, STRIPE_TEST_SECRET_KEY: 'sk_live_Synthetic' }), /requires a Stripe test key/);
});
