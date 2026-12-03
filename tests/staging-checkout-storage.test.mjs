import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import * as fs from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const apiRequire = createRequire(new URL('../apps/api/package.json', import.meta.url));
const projectId = 'synthetic-staging';
const webhookSecret = 'whsec_Synthetic';
const bookings = '/api/v1/customer/bookings';
const webhook = '/api/v1/staging-checkout/webhook';

// Each child loads the same bundled entry with real filesystem and HTTP handlers.
// The socket pair lets those handlers run in shells that deny a TCP bind.
async function runChild(action, id) {
  const bundle = fs.readFileSync(0, 'utf8');
  const express = apiRequire('express');
  let server;
  const dependencies = {
    express: Object.assign(() => {
      const app = express();
      app.listen = (port, host) => {
        assert.equal(port, 41001);
        assert.equal(host, '127.0.0.1');
        return (server = createServer(app));
      };
      return app;
    }, express),
    'firebase-admin/app': {
      applicationDefault: () => ({}),
      initializeApp: options => {
        assert.equal(options.projectId, projectId);
        return {};
      },
    },
    'firebase-admin/auth': {
      getAuth: () => ({
        async verifyIdToken(uid, checkRevoked) {
          assert.equal(checkRevoked, true);
          assert.ok(['admin', 'customer'].includes(uid));
          const now = Math.floor(Date.now() / 1000);
          return { uid, aud: projectId, iss: 'https://securetoken.google.com/' + projectId,
            iat: now, auth_time: now, exp: now + 60 };
        },
        async getUser(uid) {
          return { uid, disabled: false, customClaims: { role: uid, status: 'active' } };
        },
      }),
    },
    'node:os': { userInfo: () => ({ ...os.userInfo(), homedir: process.env.FIXTURE_HOME }) },
    'node:fs': {
      ...fs,
      lstatSync(path) {
        const stat = fs.lstatSync(path);
        // The sandbox only allows temporary fixtures. Simulate a system-owned
        // parent for the synthetic account home while checking its tree on disk.
        if (path === '/tmp' && process.env.LVTP_STAGING_DATA_DIR !== undefined) {
          Object.assign(stat, { uid: 0, mode: 0o40755 });
        }
        if (path === process.env.FIXTURE_WRONG_OWNER) stat.uid += 1;
        return stat;
      },
    },
  };
  new Function('require', 'fetch', bundle)(name => dependencies[name] ?? apiRequire(name),
    () => assert.fail('Unexpected outbound fetch'));
  assert.ok(server);

  function call(path, { actor, body, headers = {} } = {}) {
    const [client, peer] = duplexPair();
    server.emit('connection', peer);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (actor) headers.Authorization = 'Bearer ' + actor;
    if (payload) Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
    return new Promise((resolve, reject) => {
      const req = request({ path, createConnection: () => client, headers, method: payload ? 'POST' : 'GET' }, async res => {
        try {
          const chunks = [];
          for await (const chunk of res) chunks.push(chunk);
          const text = Buffer.concat(chunks).toString();
          resolve({ status: res.statusCode, body: res.headers['content-type']?.includes('application/json') ? JSON.parse(text) : text });
        } catch (error) { reject(error); }
      });
      req.once('error', reject);
      req.end(payload);
    }).finally(() => { client.destroy(); peer.destroy(); });
  }

  if (action === 'create') {
    const created = await call(bookings, { actor: 'customer', headers: { 'Idempotency-Key': 'synthetic-intake' }, body: {
      pickup: 'Synthetic pickup', destination: 'Synthetic destination',
      scheduleAt: new Date(Date.now() + 86400000).toISOString(), serviceType: 'standard',
    } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const list = await call(bookings, { actor: 'customer' });
    const [booking] = list.body.bookings;
    assert.equal(booking.referenceCode, created.body.booking.referenceCode);
    const fare = await call(`/api/v1/operations/staging-checkout/${booking.id}/confirm`,
      { actor: 'admin', body: { amountMinor: 2925 } });
    assert.equal(fare.status, 200);
    const body = { object: 'event', id: 'evt_Synthetic', livemode: false, type: 'checkout.session.completed',
      data: { object: { object: 'checkout.session', id: 'cs_test_Synthetic' } } };
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', webhookSecret).update(timestamp + '.' + JSON.stringify(body)).digest('hex');
    assert.equal((await call(webhook, { headers: { 'Stripe-Signature': `t=${timestamp},v1=${signature}` }, body })).status, 204);
    console.log(JSON.stringify(booking));
  } else if (action === 'read') {
    const list = await call(bookings, { actor: 'customer' });
    assert.equal(list.status, 200);
    assert.equal((await call(bookings)).status, 401);
    const fare = await call(`/api/v1/operations/staging-checkout/${id}/confirm`, { actor: 'admin' });
    assert.equal(fare.status, 200);
    console.log(JSON.stringify({ records: list.body.bookings, fare: fare.body.confirmedFare }));
  } else {
    console.log(JSON.stringify((await call('/health')).body));
  }
}

if (process.argv[2] === '--entry') {
  await runChild(process.argv[3], process.argv[4]);
} else {
  const adminRequire = createRequire(new URL('../apps/admin/package.json', import.meta.url));
  const { build } = createRequire(adminRequire.resolve('vite'))('esbuild');
  const bundle = await build({
    entryPoints: ['apps/api/src/staging-checkout-server.ts'],
    bundle: true, write: false, platform: 'node', format: 'cjs',
    external: ['express', 'firebase-admin/app', 'firebase-admin/auth'],
  });

  function fixture(t, legacy = false) {
    const root = fs.mkdtempSync(legacy ? '/tmp/lvtp-checkout-storage-' : '/tmp/recorrido-storage-');
    t.after(() => fs.rmSync(root, { force: true, recursive: true }));
    const cwd = legacy ? root : join(root, 'work');
    if (!legacy) fs.mkdirSync(cwd, { mode: 0o700 });
    const home = join(root, 'home');
    const state = join(home, '.local/state');
    const store = join(state, 'lvtp-checkout-recorrido');
    fs.mkdirSync(store, { recursive: true, mode: 0o700 });
    const credentials = join(root, 'credentials.json');
    fs.writeFileSync(credentials, JSON.stringify({ type: 'service_account', project_id: projectId }), { mode: 0o600 });
    function run(action, { id = '', config = {} } = {}) {
      const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--entry', action, id], {
        cwd, encoding: 'utf8', input: bundle.outputFiles[0].text, timeout: 5000,
        env: {
          FIXTURE_HOME: home, LVTP_STAGING_DATA_DIR: store, LVTP_FIREBASE_MODE: 'staging',
          LVTP_STAGING_FIREBASE_PROJECT_ID: projectId, GOOGLE_APPLICATION_CREDENTIALS: credentials,
          STRIPE_TEST_SECRET_KEY: 'sk_test_Synthetic', STRIPE_STAGING_CHECKOUT_ORIGIN: 'http://127.0.0.1:41000',
          PORT: '41001', ...config,
        },
      });
      assert.ifError(result.error);
      return result;
    }
    return { cwd, state, store, run };
  }

  function succeeded(result) {
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }

  function rejects(result, error) {
    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.match(result.stderr, error);
    assert.equal(result.stdout, '');
  }

  test('staging entry persists booking, confirmed fare and webhook delivery across processes', t => {
    const { cwd, store, run } = fixture(t);
    fs.writeFileSync(join(store, 'stripe-webhook-secret'), webhookSecret, { mode: 0o600 });
    const booking = succeeded(run('create'));
    const bookingFile = join(store, 'bookings.json');
    assert.equal(JSON.parse(fs.readFileSync(bookingFile, 'utf8')).bookings[0].id, booking.id);
    const deliveryFile = join(store, 'checkout-webhooks', 'evt_Synthetic.json');
    const delivery = fs.readFileSync(deliveryFile, 'utf8');
    assert.equal(JSON.parse(delivery).sessionId, 'cs_test_Synthetic');
    assert.equal(fs.existsSync(join(cwd, 'bookings.json')), false);
    assert.equal(fs.existsSync(join(cwd, 'checkout')), false);
    assert.deepEqual(succeeded(run('read', { id: booking.id })), {
      records: [booking], fare: { amountMinor: 2925, revision: 1 },
    });
    assert.equal(fs.readFileSync(deliveryFile, 'utf8'), delivery);
  });

  test('staging entry retains temporary CWD mode when no durable path is set', t => {
    const { cwd, store, run } = fixture(t, true);
    fs.writeFileSync(join(cwd, 'stripe-webhook-secret'), webhookSecret, { mode: 0o600 });
    rejects(run('health', { config: { LVTP_STAGING_DATA_DIR: '' } }), /LVTP_STAGING_DATA_DIR must be/);
    const config = { LVTP_STAGING_DATA_DIR: undefined };
    const booking = succeeded(run('create', { config }));
    assert.ok(fs.existsSync(join(cwd, 'bookings.json')));
    assert.equal(fs.existsSync(join(store, 'bookings.json')), false);
    assert.deepEqual(succeeded(run('read', { id: booking.id, config })).records, [booking]);
  });

  test('staging entry rejects explicit paths outside the dedicated state namespace', t => {
    const { cwd, state, store, run } = fixture(t);
    rejects(run('health', { config: { LVTP_STAGING_DATA_DIR: undefined } }), /A dedicated temporary Checkout store is required/);
    for (const path of ['', '/var/www/lvtransport-web', '/var/lib/lvtransport/.data', 'lvtp-checkout-relative',
      cwd, state, join(state, 'production'), store + '/../lvtp-checkout-other']) {
      rejects(run('health', { config: { LVTP_STAGING_DATA_DIR: path } }), /LVTP_STAGING_DATA_DIR must be/);
    }
    const missing = join(state, 'lvtp-checkout-missing');
    rejects(run('health', { config: { LVTP_STAGING_DATA_DIR: missing } }), /Unsafe staging Checkout storage path/);
    assert.equal(fs.existsSync(missing), false);
    assert.equal(fs.existsSync(join(cwd, 'checkout')), false);
  });

  test('staging entry rejects a production Firebase project before initializing the durable store', t => {
    const { store, run } = fixture(t);
    rejects(run('health', { config: { LVTP_STAGING_FIREBASE_PROJECT_ID: 'lv-tranport' } }), /Invalid isolated Firebase staging configuration/);
    assert.deepEqual(fs.readdirSync(store), []);
  });

  test('staging entry rejects redirected paths, unsafe modes and unsafe owners', t => {
    const { cwd, state, store, run } = fixture(t);
    const external = join(cwd, 'external');
    const target = join(external, 'target');
    fs.mkdirSync(external, { mode: 0o700 });
    fs.writeFileSync(target, 'outside store', { mode: 0o600 });
    const unsafe = /Unsafe staging Checkout storage path/;

    fs.renameSync(state, state + '-real');
    fs.symlinkSync(state + '-real', state);
    rejects(run('health'), unsafe);
    fs.unlinkSync(state);
    fs.renameSync(state + '-real', state);
    const redirect = join(state, 'lvtp-checkout-redirect');
    fs.symlinkSync(external, redirect);
    rejects(run('health', { config: { LVTP_STAGING_DATA_DIR: redirect } }), unsafe);
    for (const [name, destination] of [
      ['bookings.json', target], ['stripe-webhook-secret', target], ['refund-approver-uids', target + '-missing'],
      ['checkout', external], ['checkout-webhooks', external],
    ]) {
      const link = join(store, name);
      fs.symlinkSync(destination, link);
      rejects(run('health'), unsafe);
      fs.unlinkSync(link);
    }
    const checkout = join(store, 'checkout');
    fs.mkdirSync(checkout, { mode: 0o700 });
    const temporary = join(checkout, 'record.json.tmp');
    fs.symlinkSync(target, temporary);
    rejects(run('health'), unsafe);
    fs.unlinkSync(temporary);
    fs.linkSync(target, temporary);
    rejects(run('health'), unsafe);
    fs.unlinkSync(temporary);
    for (const [path, mode] of [[state, 0o770], [store, 0o755], [checkout, 0o775]]) {
      fs.chmodSync(path, mode);
      rejects(run('health'), unsafe);
      fs.chmodSync(path, 0o700);
    }
    fs.writeFileSync(temporary, '{}', { mode: 0o600 });
    fs.chmodSync(temporary, 0o644);
    rejects(run('health'), unsafe);
    fs.chmodSync(temporary, 0o600);
    for (const path of [state, store, checkout, temporary]) {
      rejects(run('health', { config: { FIXTURE_WRONG_OWNER: path } }), unsafe);
    }
    assert.equal(fs.readFileSync(target, 'utf8'), 'outside store');
    assert.deepEqual(succeeded(run('health')), { staging: true, payments: 'stripe-test' });
  });
}
