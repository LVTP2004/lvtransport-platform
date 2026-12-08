import { Link } from 'react-router-dom';
import { frequentBookingRoutes, type BookingRoute } from '../modules/booking/frequent-routes';
import { BookingStatus } from '../modules/booking/BookingStatus';
import { RideSupport } from '../modules/booking/RideSupport';
import { useFreshBookingLocations, type BookingLocation } from '../modules/booking/booking-location';
import { bookingTimeZone } from '../modules/moni/services/booking-time';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createLVTransportFirebaseProvider, OperationsRequestError, type VerifiedOperationsClient } from '@lvtransport/auth';
import { GoogleLoginBoundary } from '../../../admin/src/modules/auth/components/GoogleLoginBoundary';
import { StagingCheckoutPayment } from './StagingCheckoutPayment';

export type CustomerConnection = { client: VerifiedOperationsClient; userId: string };
type Connection = (connection: CustomerConnection | null) => void;
type Booking = { id: string; referenceCode: string; pickup: string; destination: string; scheduleAt: string; status: string; version: number; location?: BookingLocation | null; assignment?: { driverName?: string; vehicleRegistration?: string } | null };
const createProvider = () => createLVTransportFirebaseProvider('customer');
const checkoutEnabled = import.meta.env.MODE === 'staging' && import.meta.env.VITE_LVTP_STAGING_CHECKOUT === 'true';

function CustomerBookings({ client, userId, onConnection, revision, onPickRoute }: {
  client: VerifiedOperationsClient; userId: string; onConnection: Connection; revision: number; onPickRoute?: (route: BookingRoute) => void;
}) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [cancellation, setCancellation] = useState<{ message: string; confirmed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false), mounted = useRef(true), sequence = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { onConnection({ client, userId }); return () => onConnection(null); }, [client, userId, onConnection]);
  const refresh = useCallback(async () => {
    const attempt = ++sequence.current;
    try {
      const result = await client.request<{ bookings: Booking[] }>('/customer/bookings');
      if (mounted.current && attempt === sequence.current) {
        setBookings(result.bookings); setLoaded(true); setError('');
        return result.bookings;
      }
    } catch {
      if (mounted.current && attempt === sequence.current) {
        setError('Uw reserveringen konden niet worden geladen.');
      }
    }
  }, [client]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 15000);
    return () => { sequence.current++; clearInterval(timer); };
  }, [refresh, revision]);
  async function cancel(booking: Booking) {
    if (pending.current || !window.confirm('Deze aanvraag annuleren?')) return;
    pending.current = true; setBusy(true); setCancellation(null);
    try {
      const { booking: confirmed } = await client.request<{ booking: Pick<Booking, 'id' | 'status' | 'version'> }>(
        `/customer/bookings/${booking.id}/cancel`,
        { body: { expectedVersion: booking.version }, key: `customer-cancel:${booking.id}:${booking.version}` },
      );
      if (!mounted.current) return;
      if (confirmed?.id !== booking.id || confirmed.status !== 'cancelled'
        || !Number.isInteger(confirmed.version) || confirmed.version <= booking.version) {
        throw new Error('Annulering kon niet worden bevestigd.');
      }
      sequence.current++;
      setBookings(list => list.map(item => item.id === confirmed.id && item.version <= confirmed.version
        ? { ...item, status: confirmed.status, version: confirmed.version, location: null } : item));
      setCancellation({ message: `Aanvraag ${booking.referenceCode} is geannuleerd.`, confirmed: true });
      void refresh();
    } catch (cause) {
      if (!mounted.current) return;
      const current = (await refresh())?.find(item => item.id === booking.id);
      if (!mounted.current) return;
      if (current?.status === 'cancelled' && current.version > booking.version) {
        setCancellation({ message: `Aanvraag ${booking.referenceCode} is geannuleerd.`, confirmed: true });
        return;
      }
      const needsSupport = cause instanceof OperationsRequestError && cause.code === 'CUSTOMER_CANCELLATION_REQUIRES_SUPPORT';
      const assigned = current && ['assigned', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(current.status);
      setCancellation({
        message: needsSupport || assigned
          ? `Rit ${booking.referenceCode} is al in behandeling. Neem contact op met LVTransport om de rit te annuleren.`
          : 'Uw annulering kon niet worden bevestigd. Controleer de huidige status van uw rit.',
        confirmed: false,
      });
    } finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  const freshLocations = useFreshBookingLocations(bookings, Boolean(error));
  const frequentRoutes = error ? [] : frequentBookingRoutes(bookings);
  return <section className="space-y-3">
    <p>Nieuwe aanvragen via het formulier worden nu aan uw geverifieerde account gekoppeld.</p>
    <p>Eerdere anonieme aanvragen blijven beschikbaar via hun referentiecode.</p>
    {!loaded && !error && <p role="status">Uw reserveringen worden geladen…</p>}
    {error && <div>
      <p role="alert">{error}{bookings.length > 0 && ' De getoonde statussen zijn niet actueel.'}</p>
      <button type="button" className="text-lv-champagne underline underline-offset-4" onClick={() => void refresh()}>
        Opnieuw proberen
      </button>
    </div>}
    {cancellation && <p role={cancellation.confirmed ? 'status' : 'alert'}>{cancellation.message}</p>}
    {loaded && !bookings.length && !error && <p>Er zijn nog geen reserveringen aan dit account gekoppeld.</p>}
    {frequentRoutes.length > 0 && <section aria-label="Veelgebruikte routes" className="space-y-2">
      <h3>Veelgebruikte routes</h3>
      <ul className="space-y-2">{frequentRoutes.map(({ key, pickup, destination }) => {
        const route = { pickup, destination };
        const label = `${pickup} → ${destination}`;
        return <li key={key}>{onPickRoute
          ? <button type="button" className="text-lv-champagne underline" onClick={() => onPickRoute(route)}>{label}</button>
          : <Link className="text-lv-champagne underline" to="/booking" state={route}>{label}</Link>}
        </li>;
      })}</ul>
    </section>}
    {bookings.map(booking => {
      const point = freshLocations.get(booking.id);
      return <article className="rounded border border-amber-400/30 p-4" key={booking.id}>
      <h3 className="flex flex-wrap items-center gap-2">{booking.referenceCode} <BookingStatus status={booking.status} /></h3>
      <p>{booking.pickup} → {booking.destination}</p><p>{new Date(booking.scheduleAt).toLocaleString('nl-BE', { timeZone: bookingTimeZone })}</p>
      {booking.assignment?.driverName && <p>Chauffeur: {booking.assignment.driverName}</p>}
      {booking.assignment?.vehicleRegistration && <p>Kenteken: {booking.assignment.vehicleRegistration}</p>}
      {point && <p>Door chauffeur gemelde positie ({new Date(point.capturedAt).toLocaleTimeString('nl-BE', { timeZone: bookingTimeZone })}):
        {' '}{point.lat.toFixed(5)}, {point.lng.toFixed(5)}
      </p>}
      {booking.status === 'pending' && <button disabled={busy || Boolean(error)} onClick={() => void cancel(booking)}>Annuleer aanvraag</button>}
      <RideSupport referenceCode={booking.referenceCode} />
      {checkoutEnabled && <StagingCheckoutPayment id={booking.id} client={client}
        showOnReturn={new URLSearchParams(window.location.search).get('checkout') === booking.id} />}
    </article>;
    })}
  </section>;
}
export default function CustomerAccount({ onConnection, revision, suggestedEmail, onPickRoute }: {
  onConnection: Connection; revision: number; suggestedEmail: string; onPickRoute?: (route: BookingRoute) => void;
}) {
  return <GoogleLoginBoundary embedded title="Mijn reserveringen" expectedRole="customer" createProvider={createProvider} suggestedEmail={suggestedEmail}
    renderOperations={({ client, identity }) => <CustomerBookings key={identity.userId} client={client} userId={identity.userId} onConnection={onConnection} revision={revision} onPickRoute={onPickRoute} />} />;
}
