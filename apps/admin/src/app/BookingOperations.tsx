import { useFreshBookingLocations, type BookingLocation } from '../../../web/src/modules/booking/booking-location';
import { FounderOperationsMap } from '../../../web/src/pages/FounderOperationsMap';
import { EstimatedFareBreakdown, type ConfirmedFare, type EstimatedFare } from '../../../web/src/pages/StagingCheckoutPayment';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { VerifiedOperationsClient } from '@lvtransport/auth';
import { StagingCheckoutRefunds } from './StagingCheckoutRefunds';

type Booking = { id: string; referenceCode: string; pickup: string; destination: string; scheduleAt: string;
  customerName?: string; customerPhone?: string; customerEmail?: string; notes?: string; status: string; version: number; location?: BookingLocation | null; assignment: { driverId: string; vehicleId: string } | null;
  passengerAbsence?: { reason: string; reportedBy: string; reportedAt: string;
    resolution?: { decision: string; reason: string; by: string; at: string } };
  transitions: { to: string; occurredAt: string; metadata?: { actor_id?: string; operation_id?: string } }[] };
type Driver = { id: string; name: string; status: string; vehicleId: string; lastSeenAt: string };
type Application = { driverId: string; vehicleId: string; version: number;
  status: 'pending' | 'approved' | 'corrections' | 'rejected' | 'suspended'; expired: boolean;
  driverValidUntil: string; vehicleValidUntil: string;
  history: { status: string; actorId: string; at: string; reason?: string }[] };
type Vehicle = { id: string; registration: string; name: string; fleetType: string };
const needsAbsenceReview = (booking: Booking) => Boolean(booking.passengerAbsence && !booking.passengerAbsence.resolution);
const terminal = new Set(['completed', 'cancelled', 'failed']);
const checkoutEnv = (import.meta as ImportMeta & { env?: Record<string, string> }).env;
const checkoutEnabled = checkoutEnv?.MODE === 'staging' && checkoutEnv.VITE_LVTP_STAGING_CHECKOUT === 'true';
const euro = new Intl.NumberFormat('en-BE', { style: 'currency', currency: 'EUR' });
type FareDetails = {
  estimatedFare: EstimatedFare | null;
  confirmedFare: ConfirmedFare | null;
  settlement: { capturedMinor: number; refundedMinor: number } | null;
};
type FareConfirmation = { amountMinor: number; supplements?: NonNullable<ConfirmedFare['supplements']> };
const validFareAmount = /^\d{1,6}(?:[,.]\d{1,2})?$/;
const toMinor = (value: string) => Math.round(Number(value.replace(',', '.')) * 100);

function TestFareForm({ confirmed, busy, confirm }: {
  confirmed: ConfirmedFare | null;
  busy: boolean;
  confirm: (body: FareConfirmation) => Promise<void>;
}) {
  const existing = confirmed?.supplements ?? [];
  const [rows, setRows] = useState(Math.max(1, existing.length));
  const [clear, setClear] = useState(false);
  const [error, setError] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const total = String(form.get('total') ?? '').trim();
    if (!validFareAmount.test(total) || toMinor(total) < 50) {
      setError('Enter a Stripe test total of at least €0.50.');
      return;
    }
    const clearSupplements = form.has('clearSupplements');
    const amounts = form.getAll('supplementAmount');
    const lines = form.getAll('supplementLabel').map((label, index) => ({
      label: String(label).trim(), amount: String(amounts[index]).trim(),
    })).filter(line => line.label || line.amount);
    if (lines.some(({ label, amount }) => !label || label.length > 80 || !validFareAmount.test(amount) || toMinor(amount) <= 0)) {
      setError('Enter a description and a positive EUR amount for each supplement.');
      return;
    }
    const supplements = lines.map(({ label, amount }) => ({ label, amountMinor: toMinor(amount) }));
    const changed = supplements.length !== existing.length || supplements.some((line, index) =>
      line.label !== existing[index].label || line.amountMinor !== existing[index].amountMinor);
    const body: FareConfirmation = { amountMinor: toMinor(total) };
    if (clearSupplements) body.supplements = [];
    else if (supplements.length && changed) body.supplements = supplements;
    setError('');
    return confirm(body);
  }

  return <form onSubmit={submit}>
    <fieldset disabled={busy}>
      <label>Stripe test total in EUR
        <input name="total" inputMode="decimal" required
          defaultValue={confirmed ? (confirmed.amountMinor / 100).toFixed(2) : ''} />
      </label>
      <details className="my-2 space-y-2">
        <summary>Included supplements</summary>
        <p>Enter the complete list when replacing supplements. The total above already includes these amounts.</p>
        {Array.from({ length: rows }, (_, index) => <div className="flex flex-wrap gap-2" key={index}>
          <label>Description <input name="supplementLabel" maxLength={80} disabled={clear}
            defaultValue={existing[index]?.label} /></label>
          <label>Amount in EUR <input name="supplementAmount" inputMode="decimal" disabled={clear}
            defaultValue={existing[index] ? (existing[index].amountMinor / 100).toFixed(2) : ''} /></label>
        </div>)}
        <button type="button" disabled={clear || rows >= 10} onClick={() => setRows(count => count + 1)}>Add supplement</button>
        <label className="block"><input type="checkbox" name="clearSupplements" checked={clear}
          onChange={event => setClear(event.target.checked)} /> Remove all previously confirmed supplements</label>
      </details>
      <button type="submit">Confirm Stripe test fare</button>
    </fieldset>
    <p role="status">{error}</p>
  </form>;
}

function BookingFareDetails({ client, path, updated, editable, busy, run }: {
  client: VerifiedOperationsClient; path: string; updated: Date | null; editable: boolean; busy: boolean;
  run: (work: () => Promise<unknown>) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [fare, setFare] = useState<FareDetails>();
  const [error, setError] = useState(false);
  const readSequence = useRef(0);
  useEffect(() => {
    if (!open) return;
    const attempt = ++readSequence.current;
    void client.request<FareDetails>(path).then(result => {
      if (attempt === readSequence.current) { setFare(result); setError(false); }
    }).catch(() => {
      if (attempt === readSequence.current) setError(true);
    });
    return () => { readSequence.current++; };
  }, [client, path, open, updated]);

  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Fare details</summary>
    {(error || !fare) && <p role="status">{error ? 'Fare details could not be loaded.' : 'Loading fare details…'}</p>}
    {fare && <>
      {fare.estimatedFare ? <EstimatedFareBreakdown fare={fare.estimatedFare} language="en" /> : <p>No estimated fare recorded.</p>}
      <p role="status">{fare.confirmedFare && <>Confirmed test fare · {euro.format(fare.confirmedFare.amountMinor / 100)} · Payment revision {fare.confirmedFare.revision}</>}</p>
      {fare.confirmedFare?.supplements?.length ? <ul aria-label="Confirmed included supplements">
        {fare.confirmedFare.supplements.map((line, index) =>
          <li key={index}>{line.label} · {euro.format(line.amountMinor / 100)}</li>)}
      </ul> : null}
      {fare.settlement && <dl>
        <div><dt>Captured in test mode</dt><dd>{euro.format(fare.settlement.capturedMinor / 100)}</dd></div>
        <div><dt>Refunded in test mode</dt><dd>{euro.format(fare.settlement.refundedMinor / 100)}</dd></div>
      </dl>}
      {editable && <TestFareForm key={fare.confirmedFare?.revision ?? 0} confirmed={fare.confirmedFare} busy={busy}
        confirm={body => run(async () => {
          const confirmedFare = await client.request<ConfirmedFare>(path, { body });
          readSequence.current++;
          setFare(current => ({ ...(current ?? fare), confirmedFare }));
          setError(false);
        })} />}
    </>}
  </details>;
}

export function BookingOperations({ client }: { client: VerifiedOperationsClient }) {
  const [section, setSection] = useState<'reservations' | 'vehicles' | 'drivers'>('reservations');
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [passengerAbsenceEnabled, setPassengerAbsenceEnabled] = useState(false);
  const [applications, setApplications] = useState<Application[]>([]);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [assignmentFeedback, setAssignmentFeedback] = useState<{ id: string; text: string } | null>(null);
  const [selection, setSelection] = useState<Record<string, string>>({});
  const [form, setForm] = useState({ registration: '', name: '', fleetType: 'own' });
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(true), sequence = useRef(0);
  const [error, setError] = useState('');
  const [vehicleFeedback, setVehicleFeedback] = useState('');
  const [updated, setUpdated] = useState<Date | null>(null);
  const [refreshError, setRefreshError] = useState(false);
  const refresh = useCallback(async () => {
    const attempt = ++sequence.current;
    try {
      const [b, d, v, a] = await Promise.all([
        client.request<{ bookings: Booking[]; passengerAbsenceEnabled?: boolean }>('/operations/bookings'),
        client.request<{ drivers: Driver[] }>('/operations/drivers'),
        client.request<{ vehicles: Vehicle[] }>('/operations/vehicles'),
        client.request<{ applications: Application[] }>('/operations/driver-applications'),
      ]);
      if (!mounted.current || attempt !== sequence.current) return;
      setApplications(a.applications);
      setPassengerAbsenceEnabled(b.passengerAbsenceEnabled === true);
      setBookings(b.bookings); setDrivers(d.drivers); setVehicles(v.vehicles);
      setUpdated(new Date()); setRefreshError(false);
    } catch {
      if (mounted.current && attempt === sequence.current) setRefreshError(true);
    }
  }, [client]);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = setInterval(refresh, 15000);
    return () => { mounted.current = false; clearInterval(timer); };
  }, [refresh]);
  async function run(work: () => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try {
      await work();
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Operation failed.');
    } finally {
      if (mounted.current) await refresh();
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function registerVehicle(event: FormEvent) {
    event.preventDefault();
    const registration = form.registration.trim().toUpperCase().replace(/\s+/g, '');
    const name = form.name.trim();
    if (!/^[A-Z0-9-]{2,24}$/.test(registration)) {
      setVehicleFeedback('Enter a valid vehicle registration. Use letters, digits or hyphens.');
      return;
    }
    if (!name) {
      setVehicleFeedback('Enter a vehicle name.');
      return;
    }
    void run(async () => {
      setVehicleFeedback('Registering vehicle…');
      try {
        await client.request('/operations/vehicles', { body: { registration, name, fleetType: form.fleetType } });
        if (mounted.current) {
          setForm({ registration: '', name: '', fleetType: 'own' });
          setVehicleFeedback(`Vehicle registered: ${registration}.`);
        }
      } catch (cause) {
        if (mounted.current) setVehicleFeedback(cause instanceof Error ? cause.message : 'Vehicle registration failed.');
      }
    });
  }
  const availableDrivers = drivers.filter(driver => driver.status === 'available');
  const freshLocations = useFreshBookingLocations(bookings, refreshError);
  const livePoints = bookings.flatMap(booking => {
    const point = freshLocations.get(booking.id);
    return point ? [{ referenceCode: booking.referenceCode, lat: point.lat, lng: point.lng }] : [];
  });
  const queue = [...bookings].sort((a, b) => Number(needsAbsenceReview(b)) - Number(needsAbsenceReview(a))
    || Number(b.status === 'pending') - Number(a.status === 'pending'));

  function assign(booking: Booking) {
    const driver = availableDrivers.find(item => item.id === selection[booking.id]);
    if (!driver) return;
    void run(async () => {
      setAssignmentFeedback({ id: booking.id, text: booking.assignment ? 'Reassigning driver…' : 'Assigning driver…' });
      try {
        const { booking: assigned } = await client.request<{ booking: Booking }>(`/operations/bookings/${booking.id}/assignment`, {
          body: { driverId: driver.id, expectedVersion: booking.version },
          key: `assign:${booking.id}:${booking.version}:${driver.id}`,
        });
        if (mounted.current) {
          sequence.current++;
          setBookings(list => list.map(item => item.id === assigned.id && item.version <= assigned.version ? assigned : item));
          setAssignmentFeedback({ id: booking.id, text: `Assigned to ${driver.name}.` });
        }
      } catch (cause) {
        if (!mounted.current) return;
        if (cause instanceof Error && 'status' in cause && cause.status === 409) {
          setSelection(current => ({ ...current, [booking.id]: '' }));
        }
        setAssignmentFeedback({ id: booking.id, text: cause instanceof Error ? cause.message : 'Assignment failed.' });
      }
    });
  }

  return <div className="lv-operations" lang="en">
    <nav className="lv-operations-nav" aria-label="Dispatch">
      <img src="/brand/lv-logo-header.svg" alt="LV Transport" />
      <button aria-current={section === 'reservations' ? 'page' : undefined} onClick={() => setSection('reservations')}>Reservations</button>
      <button aria-current={section === 'vehicles' ? 'page' : undefined} onClick={() => setSection('vehicles')}>Vehicles</button>
      <button aria-current={section === 'drivers' ? 'page' : undefined} onClick={() => setSection('drivers')}>Drivers</button>
    </nav>
    <div className="lv-operations-body">
    <header><h2 className="text-xl">Bookings and dispatch</h2><p>Last loaded: {updated?.toLocaleTimeString() ?? 'Not loaded'}</p>
      <button disabled={busy} onClick={() => void refresh()}>Refresh</button></header>
    {section === 'drivers' && <section className="lv-operations-panel space-y-3">
      <h3>Driver applications</h3>
      {updated && applications.length === 0 && <p>No applications received.</p>}
      {applications.map(application => {
        const vehicle = vehicles.find(item => item.id === application.vehicleId);
        const reviewOptions = {
          pending: application.expired ? ['corrections', 'rejected'] : ['approved', 'corrections', 'rejected'],
          approved: ['corrections', 'suspended'], suspended: ['corrections'], rejected: [], corrections: [],
        }[application.status];
        return <article key={application.driverId}>
          <h4>{drivers.find(driver => driver.id === application.driverId)?.name ?? application.driverId}</h4>
          <p>{vehicle?.registration ?? application.vehicleId} · {vehicle?.fleetType} · {application.expired ? 'Expired' : application.status}</p>
          <p>Driver valid until {new Date(application.driverValidUntil).toLocaleString()} · Vehicle valid until {new Date(application.vehicleValidUntil).toLocaleString()}</p>
          <details><summary>Review history</summary><ul>{application.history.map((entry, index) =>
            <li key={index}>{new Date(entry.at).toLocaleString()} · {entry.actorId} · {entry.status}{entry.reason && ' · ' + entry.reason}</li>
          )}</ul></details>
          {reviewOptions.length > 0 && <form onSubmit={event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            void run(() => client.request('/operations/driver-applications/' + encodeURIComponent(application.driverId) + '/review', {
              body: { status: form.get('decision'), reason: form.get('reason'), expectedVersion: application.version },
            }));
          }}>
            <label>Decision <select name="decision" required>{reviewOptions.map(status => <option key={status}>{status}</option>)}</select></label>
            <label>Reason <input name="reason" required maxLength={500} /></label>
            <button type="submit" disabled={busy}>Save review</button>
          </form>}
        </article>;
      })}
    </section>}
    {error && <p role="alert">{error}</p>}
    {refreshError && <p role="alert">Operational data could not be refreshed. Previously loaded data may be out of date.</p>}
    <dl className="lv-operations-metrics">
      <div><dt>Pending reservations</dt><dd>{updated ? bookings.filter(booking => booking.status === 'pending').length : '—'}</dd></div>
      <div><dt>Available drivers</dt><dd>{updated ? availableDrivers.length : '—'}</dd></div>
      <div><dt>Registered vehicles</dt><dd>{updated ? vehicles.length : '—'}</dd></div>
    </dl>
    {section === 'reservations' && <details className="lv-operations-panel lv-dispatch-map">
      <summary>Live fleet map</summary>
      <FounderOperationsMap points={livePoints} caption={livePoints.length
        ? `${livePoints.length} fresh shared positions` : 'No fresh shared positions.'} />
    </details>}
    <section hidden={section !== 'vehicles'} className="lv-operations-panel"><h2 className="text-xl">Vehicles</h2>
      <form onSubmit={registerVehicle} noValidate className="my-3 flex flex-wrap gap-3">
        <label>Registration <input className="bg-zinc-800 p-2" required maxLength={24} value={form.registration} onChange={e => setForm({ ...form, registration: e.target.value })} /></label>
        <label>Vehicle <input className="bg-zinc-800 p-2" required maxLength={100} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
        <label>Fleet <select className="bg-zinc-800 p-2" value={form.fleetType} onChange={e => setForm({ ...form, fleetType: e.target.value })}>
          <option value="own">Own fleet</option><option value="external">External</option></select></label>
        <button disabled={busy} type="submit" className="rounded bg-amber-400 px-4 py-2 font-semibold text-black disabled:opacity-50">Register vehicle</button>
      </form>
      {vehicleFeedback && <p role="status">{vehicleFeedback}</p>}
      {vehicles.length ? <ul>{vehicles.map(vehicle => <li key={vehicle.id}>{vehicle.registration} · {vehicle.name} · {vehicle.fleetType}</li>)}</ul> : updated ? <p>No vehicles registered.</p> : <p>Vehicle data has not loaded yet.</p>}
    </section>
    <section hidden={section !== 'drivers'} className="lv-operations-panel"><h2 className="text-xl">Drivers</h2>
      {drivers.length ? <ul>{drivers.map(driver => <li key={driver.id}>{driver.name} · {driver.status} · Last seen {new Date(driver.lastSeenAt).toLocaleString()}</li>)}</ul> : updated ? <p>No authorized driver has reported availability yet.</p> : <p>Driver data has not loaded yet.</p>}
    </section>
    <section hidden={section !== 'reservations'} className="lv-operations-panel space-y-4"><h2 className="text-xl">Reservations</h2>
      {updated && !bookings.length && <p>No bookings loaded.</p>}
      {queue.map(booking => {
        const point = freshLocations.get(booking.id);
        const assignedDriver = drivers.find(driver => driver.id === booking.assignment?.driverId);
        return <article className="rounded border border-amber-400/30 p-4" key={booking.id}>
        <h3>{booking.referenceCode} · {booking.status}</h3>
        {checkoutEnabled && <BookingFareDetails client={client} updated={updated} editable={!terminal.has(booking.status)} busy={busy} run={run}
          path={`/operations/staging-checkout/${encodeURIComponent(booking.id)}/confirm`} />}
        {checkoutEnabled && booking.status === 'completed' && <StagingCheckoutRefunds id={booking.id} client={client} />}
        {booking.passengerAbsence && <div>
          <p>Passenger absence reported by {booking.passengerAbsence.reportedBy} · {booking.passengerAbsence.reason}</p>
          {booking.passengerAbsence.resolution ? <p>
            {booking.passengerAbsence.resolution.decision} · {booking.passengerAbsence.resolution.by} · {booking.passengerAbsence.resolution.reason}
          </p> : passengerAbsenceEnabled && booking.status === 'arrived' && <form onSubmit={event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
            const decision = form.get('decision');
            const reason = String(form.get('reason') ?? '').trim();
            if (!reason || (decision !== 'confirmed' && decision !== 'dismissed')) return;
            void run(() => client.request(`/operations/bookings/${booking.id}/passenger-absence/review`, {
              body: { decision, reason, expectedVersion: booking.version }, key: `absence-review:${booking.id}:${booking.version}:${decision}`,
            }));
          }}>
            <label>Review reason <input name="reason" required maxLength={500} /></label>
            <button disabled={busy} type="submit" name="decision" value="confirmed">Confirm absence and cancel</button>
            <button disabled={busy} type="submit" name="decision" value="dismissed">Dismiss report</button>
          </form>}
        </div>}
        <p>{booking.customerName} · {new Date(booking.scheduleAt).toLocaleString()}</p>
        <p>{booking.pickup} → {booking.destination}</p>
        {booking.customerPhone && <p><a href={`tel:${booking.customerPhone}`}>{booking.customerPhone}</a></p>}
        {booking.customerEmail && <p><a href={`mailto:${encodeURIComponent(booking.customerEmail)}`}>{booking.customerEmail}</a></p>}
        {booking.notes && <p>{booking.notes}</p>}
        {point && <p>Driver-reported location ({new Date(point.capturedAt).toLocaleTimeString()}):
          {' '}{point.lat.toFixed(5)}, {point.lng.toFixed(5)}
        </p>}
        {booking.assignment && <p>Driver: {assignedDriver?.name ?? booking.assignment.driverId} · Vehicle: {vehicles.find(v => v.id === booking.assignment?.vehicleId)?.registration ?? booking.assignment.vehicleId}</p>}
        {((booking.status === 'pending' && !booking.assignment) || (booking.status === 'assigned' && booking.assignment)) && (
          availableDrivers.length ? <div className="lv-assignment-controls">
            <select aria-label={`Driver for ${booking.referenceCode}`} className="bg-zinc-800 p-2" value={selection[booking.id] ?? ''} onChange={e => setSelection({ ...selection, [booking.id]: e.target.value })}>
              <option value="">Select available driver</option>
              {availableDrivers.map(driver => <option key={driver.id} value={driver.id}>{driver.name} · {vehicles.find(v => v.id === driver.vehicleId)?.registration}</option>)}
            </select>
            <button type="button" disabled={busy || refreshError || !availableDrivers.some(driver => driver.id === selection[booking.id])}
              onClick={() => assign(booking)}>{booking.assignment ? 'Reassign driver' : 'Assign driver'}</button>
          </div> : <p>No drivers are currently available for assignment.</p>
        )}
        {booking.status === 'assigned' && <p>
          {!refreshError && assignedDriver?.status === 'unknown'
            ? 'The assigned driver has not checked in recently. The offer is still awaiting acceptance.'
            : 'Waiting for the driver to accept.'}
        </p>}
        {assignmentFeedback?.id === booking.id && <p role="status">{assignmentFeedback.text}</p>}
        {!terminal.has(booking.status) && !needsAbsenceReview(booking) && <button disabled={busy} onClick={() => {
          if (window.confirm(`Cancel ${booking.referenceCode}?`)) void run(() => client.request(`/operations/bookings/${booking.id}/status`, {
            body: { status: 'cancelled', expectedVersion: booking.version }, key: `cancel:${booking.id}:${booking.version}`,
          }));
        }}>Cancel booking</button>}
        <details className="mt-3"><summary>History</summary><ol>{booking.transitions.map((transition, index) => <li key={index}>
          {new Date(transition.occurredAt).toLocaleString()} · {transition.to}{transition.metadata?.actor_id && ` · ${transition.metadata.actor_id}`}
        </li>)}</ol></details>
      </article>;
      })}
    </section>
    </div>
  </div>;
}
