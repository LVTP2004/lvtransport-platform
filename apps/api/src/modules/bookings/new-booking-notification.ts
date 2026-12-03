export type NewBookingNotification = { referenceCode: string; scheduleAt: string };

export function createNewBookingNotifier(env: NodeJS.ProcessEnv, request: typeof fetch = fetch) {
  return async ({ referenceCode, scheduleAt }: NewBookingNotification): Promise<void> => {
    const endpoint = env.LVTP_N8N_BOOKING_WEBHOOK_URL;
    const secret = env.LVTP_N8N_BOOKING_WEBHOOK_TOKEN;
    if (!endpoint && !secret) return;
    if (!endpoint || !secret?.trim()) throw Error('Incomplete booking notification configuration');
    const url = new URL(endpoint);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
      || url.username || url.password || url.search || url.hash) {
      throw Error('Invalid booking notification URL');
    }
    const response = await request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
      body: JSON.stringify({ referenceCode, scheduleAt: new Date(scheduleAt).toISOString() }),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (response.status !== 204) {
      await response.body?.cancel().catch(() => {});
      throw Error('Booking notification not acknowledged');
    }
  };
}

export const notifyNewBookingViaN8n = createNewBookingNotifier(process.env);
