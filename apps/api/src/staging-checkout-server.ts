import express from 'express';
import cors from 'cors';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { createFirebaseEmailCodeService } from './auth/services/email-code.service.js';
import { assertStagingFirebaseCredentials, resolveFirebaseProject } from './auth/services/firebase-admin-bootstrap.js';
import { createFirebaseIdentityVerifier } from './auth/services/firebase-identity-verifier.js';
import { FileBookingRepository } from './modules/bookings/repository.js';
import { createDependencyReadiness } from './services/dependency-readiness.js';
import { createBookingFlowService } from './modules/bookings/service.js';
import { notifyNewBookingViaN8n } from './modules/bookings/new-booking-notification.js';
import { queueBookingSms, startSmsAlertDelivery } from './modules/bookings/sms-alert-delivery.js';
import { createBookingOperations } from './modules/bookings/operations.js';
import { createStagingCheckout, isHostedStagingCheckoutOrigin, isStagingCheckoutOrigin } from './modules/payments/staging-checkout.js';
import { createStagingCheckoutWebhooks } from './modules/payments/staging-checkout-webhooks.js';
import { configuredEmailCodeSender } from './notifications/email-code-smtp.js';
import { createAuthSessionRoutes } from './routes/v1/auth-session.routes.js';
import { createBookingOperationsRoutes } from './routes/v1/booking-operations.routes.js';
import { createCustomerAccountRoutes } from './routes/v1/customer-account.routes.js';
import { createCustomerBookingRoutes } from './routes/v1/customer-booking.routes.js';
import { logger } from './utils/logger.js';

function storageStat(path: string) {
  try { return lstatSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function unsafeStorage(path: string): never {
  throw new Error(`Unsafe staging Checkout storage path: ${path}`);
}

function stagingDataRoot(configured: string | undefined) {
  const { homedir, uid } = userInfo();
  const stateRoot = resolve(homedir, '.local/state');
  const dataRoot = configured === undefined ? resolve(process.cwd()) : configured;
  if (configured === undefined) {
    if (!dataRoot.startsWith('/tmp/lvtp-checkout-')) {
      throw new Error('A dedicated temporary Checkout store is required when LVTP_STAGING_DATA_DIR is unset');
    }
  } else if (!isAbsolute(dataRoot) || resolve(dataRoot) !== dataRoot || dirname(dataRoot) !== stateRoot
      || !/^lvtp-checkout-[A-Za-z0-9][A-Za-z0-9_-]*$/.test(basename(dataRoot))) {
    throw new Error('LVTP_STAGING_DATA_DIR must be an absolute path to a dedicated lvtp-checkout-* directory in the account home under .local/state');
  }

  // Check parents from the top down so a link is rejected before resolving anything below it.
  const parents: string[] = [];
  for (let path = dirname(dataRoot); path !== '/'; path = dirname(path)) parents.unshift(path);
  for (const path of parents) {
    const stat = storageStat(path);
    if (!stat?.isDirectory()) unsafeStorage(path);
    if (configured === undefined && path === '/tmp') {
      // Sticky /tmp protects a private legacy fixture from other local users.
      if ((stat.mode & 0o022) && !(stat.mode & 0o1000)) unsafeStorage(path);
    } else {
      const ownerAllowed = stat.uid === uid || (configured !== undefined
        && path !== homedir && !path.startsWith(homedir + '/') && stat.uid === 0);
      if (!ownerAllowed || (stat.mode & 0o022)) unsafeStorage(path);
    }
  }

  const root = storageStat(dataRoot);
  if (!root?.isDirectory() || root.uid !== uid || (root.mode & 0o7777) !== 0o700) unsafeStorage(dataRoot);

  function checkFile(path: string) {
    const stat = storageStat(path);
    // Accept owner-only read or read/write. Reject alternate names for the same inode.
    if (stat && (!stat.isFile() || stat.uid !== uid || stat.nlink !== 1
        || !(stat.mode & 0o400) || (stat.mode & 0o7177))) unsafeStorage(path);
  }

  for (const name of ['bookings.json', 'stripe-webhook-secret', 'refund-approver-uids']) {
    checkFile(resolve(dataRoot, name));
  }
  for (const name of ['checkout', 'checkout-webhooks']) {
    const path = resolve(dataRoot, name);
    const stat = storageStat(path);
    if (!stat) continue;
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o7777) !== 0o700) unsafeStorage(path);
    for (const file of readdirSync(path)) checkFile(resolve(path, file));
  }
  return dataRoot;
}

const { LVTP_FIREBASE_MODE, LVTP_STAGING_DATA_DIR, GOOGLE_APPLICATION_CREDENTIALS: credentials,
  STRIPE_TEST_SECRET_KEY: key, STRIPE_STAGING_CHECKOUT_ORIGIN: origin, PORT } = process.env;
const port = Number(PORT);
if (LVTP_FIREBASE_MODE !== 'staging' || !origin || !isStagingCheckoutOrigin(origin)
  || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Isolated staging project, approved return URL and port are required');
}
const projectId = resolveFirebaseProject(process.env);
assertStagingFirebaseCredentials(projectId, credentials);
const dataRoot = stagingDataRoot(LVTP_STAGING_DATA_DIR);

const auth = getAuth(initializeApp({ projectId, credential: applicationDefault() }));
const verify = createFirebaseIdentityVerifier(auth, projectId);
const customer = createFirebaseIdentityVerifier(auth, projectId, Date.now, { allowUnassignedCustomer: true });
const applicant = createFirebaseIdentityVerifier(auth, projectId, Date.now,
  { allowUnassignedCustomer: true, requireVerifiedEmail: true });
const repository = new FileBookingRepository(resolve(dataRoot, 'bookings.json'));
const readiness = createDependencyReadiness({
  firebaseAuth: async () => {
    await auth.getUsers([{ uid: `lvtp-staging-readiness-${randomUUID()}` }]);
    return true;
  },
  bookingPersistence: () => repository.probeReadability(),
});
const flow = createBookingFlowService(repository, undefined, queueBookingSms ? undefined : notifyNewBookingViaN8n, queueBookingSms);
const operations = createBookingOperations(repository, async id => {
  const driver = await auth.getUser(id);
  if (driver.disabled || driver.customClaims?.role !== 'driver' || driver.customClaims?.status !== 'active') throw Error('Driver unavailable');
  return { id, name: driver.displayName || 'Staging driver' };
}, undefined, true);
const server = express();
const browserOrigin = new URL(origin).origin;
server.use((req, res, next) => {
  if (isHostedStagingCheckoutOrigin(origin) && req.method === 'OPTIONS' && req.headers.origin === browserOrigin
      && req.headers['access-control-request-private-network'] === 'true') {
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  next();
});
server.use(cors({ origin: browserOrigin }));
const signingSecretFile = resolve(dataRoot, 'stripe-webhook-secret');
const webhooks = key && existsSync(signingSecretFile)
  ? createStagingCheckoutWebhooks(resolve(dataRoot, 'checkout-webhooks'), readFileSync(signingSecretFile, 'utf8').trim())
  : undefined;
if (webhooks) server.use('/api/v1', webhooks.router);
const approversFile = resolve(dataRoot, 'refund-approver-uids');
const refundApprovers = new Set(existsSync(approversFile)
  ? readFileSync(approversFile, 'utf8').split(/\r?\n/).map(uid => uid.trim()).filter(Boolean)
  : []);
server.use(express.json({ limit: '32kb', inflate: false }));
if (key) server.use('/api/v1', createStagingCheckout(repository, resolve(dataRoot, 'checkout'), key, origin, verify, customer, fetch, webhooks, refundApprovers));
server.use('/api/v1', createCustomerBookingRoutes(flow));
let emailCodes: ReturnType<typeof createFirebaseEmailCodeService> | undefined;
try {
  const send = configuredEmailCodeSender();
  if (send) emailCodes = createFirebaseEmailCodeService(auth, { signingKey: randomBytes(32), send });
} catch {
  logger.warn('auth.email_code.configuration_invalid');
}
server.use('/api/v1/auth', createAuthSessionRoutes(verify, customer, emailCodes));
server.use('/api/v1/customer', createCustomerAccountRoutes(customer, flow, operations, applicant));
server.use('/api/v1/operations', createBookingOperationsRoutes(verify, operations, true, true));
server.get('/health', (_req, res) => res.json({ staging: true, payments: key ? 'stripe-test' : 'disabled' }));
server.get('/api/v1/health/readiness', async (_req, res) => {
  const result = await readiness();
  res.set('Cache-Control', 'no-store').status(result.ok ? 200 : 503).json({
    ...result,
    service: '@lvtransport/api',
    scope: 'dependency-readiness',
    environment: 'staging',
    time: new Date().toISOString(),
  });
});
server.listen(port, '127.0.0.1', () => {
  startSmsAlertDelivery(repository);
  console.log('LVTransport staging is listening on loopback');
});
