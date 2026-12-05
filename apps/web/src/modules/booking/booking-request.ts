export const bookingUnconfirmedMessage =
  'Uw aanvraag kon niet worden bevestigd. Probeer opnieuw met dezelfde gegevens.';

export function createBookingRequestKeys(generateKey = () => crypto.randomUUID()) {
  const requests = new Map<string, { key: string; customerId: string | null }>();
  return (payload: string, customerId: string | null) => {
    const previous = requests.get(payload);
    if (previous) {
      if (previous.customerId !== customerId) {
        throw new Error('Gebruik hetzelfde account of ga verder als dezelfde gast om uw aanvraag opnieuw te proberen.');
      }
      return previous.key;
    }

    const key = generateKey();
    requests.set(payload, { key, customerId });
    return key;
  };
}

type BookingResponse = { success?: boolean; booking?: { referenceCode?: unknown; status?: unknown }; message?: unknown; code?: unknown };

export function confirmedBooking(response: BookingResponse | null) {
  const booking = response?.booking;
  if (response?.success !== true || typeof booking?.referenceCode !== 'string'
    || !/^(?:[0-9]{5}|LV-[0-9A-Z]{1,16}-[0-9A-F]{6})$/.test(booking.referenceCode)
    || typeof booking.status !== 'string' || !booking.status) {
    throw new Error(bookingUnconfirmedMessage);
  }
  return { referenceCode: booking.referenceCode, status: booking.status };
}

export async function submitGuestBooking(apiBase: string, payload: string, key: string, fetcher: typeof fetch = fetch) {
  let response: Response;
  let result: BookingResponse | null;
  try {
    response = await fetcher(`${apiBase}/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: payload,
      signal: AbortSignal.timeout(10_000),
    });
    result = await response.json();
  } catch {
    throw new Error(bookingUnconfirmedMessage);
  }
  if (!response.ok) {
    const message = result?.message;
    const requestRejected = response.status === 400
      || (response.status === 409 && result?.code === 'BOOKING_REQUEST_CONFLICT');
    throw new Error(requestRejected && typeof message === 'string' && message ? message : bookingUnconfirmedMessage);
  }
  return confirmedBooking(result);
}
