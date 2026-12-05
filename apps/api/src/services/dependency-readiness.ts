import { probeConfiguredFirebaseAuth } from '../auth/services/firebase-admin-bootstrap.js';
import { fileBookingRepository } from '../modules/bookings/repository.js';

type Probe = () => Promise<boolean>;
type ProbeStatus = 'passed' | 'failed' | 'absent' | 'timeout';

function cacheProbe(probe: Probe, { timeoutMs, ttlMs, now }: {
  timeoutMs: number;
  ttlMs: number;
  now: () => number;
}) {
  let cached: { status: ProbeStatus; expiresAt: number } | undefined;
  let inFlight: Promise<ProbeStatus> | undefined;

  return () => {
    if (cached && now() < cached.expiresAt) return Promise.resolve(cached.status);
    if (inFlight) return inFlight;

    const operation = Promise.resolve().then(probe).then<ProbeStatus, ProbeStatus>(
      available => available ? 'passed' : 'absent',
      () => 'failed',
    );
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<ProbeStatus>(resolve => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    inFlight = Promise.race([operation, deadline]).then(status => {
      clearTimeout(timer);
      cached = { status, expiresAt: now() + ttlMs };
      return status;
    });
    // The SDK lookup cannot be canceled. Keep its slot until it settles, even after the response deadline.
    void Promise.all([operation, inFlight]).then(() => { inFlight = undefined; });
    return inFlight;
  };
}

export function createDependencyReadiness(probes: { firebaseAuth: Probe; bookingPersistence: Probe }, {
  timeoutMs = 2_000, ttlMs = 30_000, now = () => performance.now(),
} = {}) {
  const options = { timeoutMs, ttlMs, now };
  const checkFirebase = cacheProbe(probes.firebaseAuth, options);
  const checkBookings = cacheProbe(probes.bookingPersistence, options);

  return async () => {
    const [firebaseAuth, bookingPersistence] = await Promise.all([checkFirebase(), checkBookings()]);
    const ok = firebaseAuth === 'passed' && bookingPersistence === 'passed';
    const unevaluated = firebaseAuth === 'absent' && bookingPersistence === 'absent';
    return {
      ok,
      status: ok ? 'ready' : unevaluated ? 'unknown' : 'not_ready',
      health: ok ? 'READY' : unevaluated ? 'UNKNOWN' : 'NOT_READY',
      verification: unevaluated ? 'NOT_EVALUATED' : 'READ_ONLY',
      dependencies: { firebaseAuth, bookingPersistence },
    };
  };
}

export const getDependencyReadiness = createDependencyReadiness({
  firebaseAuth: probeConfiguredFirebaseAuth,
  bookingPersistence: () => fileBookingRepository.probeReadability(),
});
