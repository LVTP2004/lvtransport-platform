import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

const root = process.cwd();
const require = createRequire(join(root, 'apps/admin/package.json'));
const { build } = createRequire(require.resolve('vite'))('esbuild');
const bundle = await build({
  stdin: { resolveDir: root, loader: 'ts', contents: `
    export * from './apps/api/src/controllers/health.controller.ts';
    export { createDependencyReadiness } from './apps/api/src/services/dependency-readiness.ts';
  ` },
  bundle: true, write: false, platform: 'node', format: 'cjs',
  external: ['firebase-admin/app', 'firebase-admin/auth'],
});

async function fixture(t, { credentials = true, emulator, getUsers = async ids => ({ users: [], notFound: ids }) } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'lvtp-dependency-readiness-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const storageDir = join(directory, '.data');
  const storageFile = join(storageDir, 'bookings.json');
  const module = { exports: {} };
  const apps = [];
  const lookups = [];
  const credential = Symbol('local ADC fixture');
  const sdk = {
    'firebase-admin/app': {
      applicationDefault: () => credential,
      getApps: () => apps,
      initializeApp(options, name) {
        const app = { options, name };
        apps.push(app);
        return app;
      },
    },
    'firebase-admin/auth': {
      getAuth: app => ({ async getUsers(identifiers) {
        lookups.push({ app, identifiers });
        return getUsers(identifiers);
      } }),
    },
  };
  const env = { NODE_ENV: 'production', FIREBASE_AUTH_EMULATOR_HOST: emulator };
  if (credentials) env.GOOGLE_APPLICATION_CREDENTIALS = join(directory, 'fixture-credential.json');
  new Function('require', 'module', 'exports', 'process', bundle.outputFiles[0].text)(
    id => sdk[id] ?? require(id), module, module.exports, { cwd: () => directory, env },
  );
  return {
    ...module.exports, credential, apps, lookups, directory, storageDir, storageFile,
    async writeStore(content) {
      await mkdir(storageDir, { recursive: true });
      await writeFile(storageFile, content);
    },
  };
}

async function invoke(handler) {
  const headers = {};
  let status = 200;
  let body;
  const res = {
    status(code) { status = code; return this; },
    set(name, value) { headers[name] = value; return this; },
    json(payload) { body = payload; return this; },
  };
  await handler({}, res);
  return { status, headers, body };
}

const validStore = '{"bookings":[],"idempotencyIndex":{}}';

test('readiness uses the configured Auth app for a single synthetic lookup and reads the canonical file', async t => {
  const f = await fixture(t);
  const original = '{"bookings":[],"legacyField":"private-fixture-content"}\n';
  await f.writeStore(original);
  const before = await stat(f.storageFile);

  const responses = await Promise.all(Array.from({ length: 10 }, () => invoke(f.readinessController)));
  for (const { status, headers, body } of responses) {
    assert.equal(status, 200);
    assert.equal(headers['Cache-Control'], 'no-store');
    const { time, ...readiness } = body;
    assert.deepEqual(readiness, {
      ok: true, status: 'ready', health: 'READY', verification: 'READ_ONLY',
      service: '@lvtransport/api', scope: 'dependency-readiness',
      dependencies: { firebaseAuth: 'passed', bookingPersistence: 'passed' },
    });
    assert.ok(Number.isFinite(Date.parse(time)));
  }
  assert.equal(f.lookups.length, 1);
  const [{ app, identifiers }] = f.lookups;
  assert.equal(app.name, 'lvtp-verified-auth');
  assert.equal(app.options.projectId, 'lv-tranport');
  assert.equal(app.options.credential, f.credential);
  assert.equal(identifiers.length, 1);
  assert.match(identifiers[0].uid, /^lvtp-readiness-[a-f0-9-]{36}$/);
  assert.equal(await readFile(f.storageFile, 'utf8'), original);
  assert.deepEqual(await readdir(f.storageDir), ['bookings.json']);
  const after = await stat(f.storageFile);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
});

test('an Auth failure returns a sanitized 503 and is cached independently of the store', async t => {
  const message = 'private fixture credential and provider error details';
  const f = await fixture(t, { getUsers: async () => { throw new Error(message); } });
  await f.writeStore(validStore);
  for (let request = 0; request < 2; request++) {
    const { status, body } = await invoke(f.readinessController);
    assert.equal(status, 503);
    assert.equal(body.health, 'NOT_READY');
    assert.deepEqual(body.dependencies, { firebaseAuth: 'failed', bookingPersistence: 'passed' });
    assert.ok(!JSON.stringify(body).includes(message));
  }
  assert.equal(f.lookups.length, 1);
});

test('missing dependencies stay unevaluated and liveness and startup never invoke probes', async t => {
  const f = await fixture(t, { credentials: false });
  const live = await invoke(f.healthController);
  assert.equal(live.status, 200);
  assert.equal(live.body.ok, true);
  const startup = await invoke(f.startupValidationController);
  assert.equal(startup.status, 503);
  assert.equal(startup.body.verification, 'NOT_EVALUATED');
  const ready = await invoke(f.readinessController);
  assert.equal(ready.status, 503);
  assert.equal(ready.body.health, 'UNKNOWN');
  assert.equal(ready.body.verification, 'NOT_EVALUATED');
  assert.deepEqual(ready.body.dependencies, { firebaseAuth: 'absent', bookingPersistence: 'absent' });
  assert.deepEqual(f.apps, []);
  assert.deepEqual(f.lookups, []);
  assert.deepEqual(await readdir(f.directory), []);
});

test('emulator configuration fails closed before invoking Auth', async t => {
  const f = await fixture(t, { emulator: '127.0.0.1:9099' });
  await f.writeStore(validStore);
  assert.equal((await invoke(f.healthController)).status, 200);
  assert.equal((await invoke(f.startupValidationController)).status, 503);
  assert.deepEqual(f.apps, []);
  const { status, body } = await invoke(f.readinessController);
  assert.equal(status, 503);
  assert.deepEqual(body.dependencies, { firebaseAuth: 'failed', bookingPersistence: 'passed' });
  assert.deepEqual(f.apps, []);
});

test('a missing store is never initialized even when Auth is healthy', async t => {
  const f = await fixture(t);
  const { status, body } = await invoke(f.readinessController);
  assert.equal(status, 503);
  assert.deepEqual(body.dependencies, { firebaseAuth: 'passed', bookingPersistence: 'absent' });
  assert.deepEqual(await readdir(f.directory), []);
});

test('invalid, non-file, and oversized stores fail without repair or detail disclosure', async t => {
  for (const [label, prepare] of [
    ['malformed JSON', f => f.writeStore('private malformed fixture')],
    ['invalid store shape', f => f.writeStore('{"bookings":{}}')],
    ['directory', f => mkdir(f.storageFile, { recursive: true })],
    ['oversized store', async f => {
      await f.writeStore(validStore);
      await truncate(f.storageFile, 17 * 1024 * 1024);
    }],
  ]) {
    await t.test(label, async t => {
      const f = await fixture(t);
      await prepare(f);
      const before = await stat(f.storageFile);
      const { status, body } = await invoke(f.readinessController);
      assert.equal(status, 503);
      assert.deepEqual(body.dependencies, { firebaseAuth: 'passed', bookingPersistence: 'failed' });
      assert.ok(!JSON.stringify(body).includes(f.storageFile));
      assert.ok(!JSON.stringify(body).includes('private malformed fixture'));
      const after = await stat(f.storageFile);
      assert.equal(after.size, before.size);
      assert.equal(after.mtimeMs, before.mtimeMs);
      assert.deepEqual(await readdir(f.storageDir), ['bookings.json']);
    });
  }
});

test('a timeout stays unready, suppresses overlapping calls after expiry, and recovers after settlement', async t => {
  const { createDependencyReadiness } = await fixture(t);
  let releaseAuth;
  const delayedAuth = new Promise(resolve => { releaseAuth = resolve; });
  let authCalls = 0;
  let storageCalls = 0;
  let clock = 0;
  const readiness = createDependencyReadiness({
    firebaseAuth: async () => ++authCalls === 1 ? delayedAuth : true,
    bookingPersistence: async () => { storageCalls++; return true; },
  }, { timeoutMs: 20, ttlMs: 100, now: () => clock });

  const first = await Promise.all([readiness(), readiness()]);
  assert.ok(first.every(result => !result.ok && result.dependencies.firebaseAuth === 'timeout'));
  assert.equal(authCalls, 1);
  assert.equal(storageCalls, 1);

  clock = 100;
  assert.deepEqual((await readiness()).dependencies, { firebaseAuth: 'timeout', bookingPersistence: 'passed' });
  assert.equal(authCalls, 1);
  assert.equal(storageCalls, 2);

  releaseAuth(true);
  await setImmediate();
  assert.equal((await readiness()).ok, true);
  assert.equal(authCalls, 2);
  assert.equal(storageCalls, 2);
  assert.equal((await readiness()).ok, true);
  assert.equal(authCalls, 2);
});
