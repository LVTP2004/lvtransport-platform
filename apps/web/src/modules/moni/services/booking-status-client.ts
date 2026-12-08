const STATES = new Set(['pending', 'assigned', 'accepted', 'en_route', 'arrived', 'in_progress', 'completed', 'cancelled', 'failed']);

/** Read only the existing public tracking contract; never infer driver/ETA/payment state. */
export async function readBookingStatus(reference: string, apiBase: string, fetcher: typeof fetch = fetch) {
  const code = reference.trim().toUpperCase();
  if (!/^(?:[0-9]{5}|LV-[0-9A-Z]{1,16}-[0-9A-F]{6})$/.test(code)) throw new Error('Voer een geldige referentiecode in.');
  const base = apiBase.replace(/\/$/, '');
  const v1 = base.endsWith('/api/v1') ? base : base + '/api/v1';
  const unavailable = 'De aanvraagstatus kan nu niet worden bevestigd.';
  const response = await fetcher(`${v1}/tracking/booking/${encodeURIComponent(code)}`, {
    cache: 'no-store', signal: AbortSignal.timeout(10000),
  }).catch(() => { throw new Error(unavailable); });
  if (response.status === 429) {
    const retryAfter = response.headers.get('Retry-After')?.trim() ?? '';
    const seconds = /^\d+$/.test(retryAfter) ? Number(retryAfter) : NaN;
    const wait = Number.isSafeInteger(seconds) && seconds > 0
      ? `Probeer het over ${seconds} ${seconds === 1 ? 'seconde' : 'seconden'} opnieuw.`
      : 'Probeer het later opnieuw.';
    throw new Error(`Te veel statuscontroles. ${wait}`);
  }
  if (!response.ok) throw new Error(response.status === 404 ? 'Aanvraag niet gevonden.' : unavailable);
  const result = await response.json().catch(() => { throw new Error(unavailable); });
  if (result?.success !== true || result.booking?.referenceCode !== code || !STATES.has(result.booking?.status)) {
    throw new Error(unavailable);
  }
  return { referenceCode: code, status: result.booking.status as string };
}
