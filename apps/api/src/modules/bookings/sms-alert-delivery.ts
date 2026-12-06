import { logger } from '../../utils/logger.js';
import { notifyNewBookingViaN8n } from './new-booking-notification.js';
import { fileBookingRepository } from './repository.js';

export function usesRecoverableSms(endpoint: string | undefined): boolean {
  try {
    return !!endpoint && new URL(endpoint).pathname.endsWith('/webhook/lvtp-new-booking-sms');
  } catch {
    return false;
  }
}

export const queueBookingSms = usesRecoverableSms(process.env.LVTP_N8N_BOOKING_WEBHOOK_URL);

export function createSmsAlertDelivery(repository = fileBookingRepository, notify = notifyNewBookingViaN8n) {
  let running = false;
  return async function deliverPendingAlerts(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const store = repository.snapshot();
      const pending = Object.entries(store.pendingSmsAlerts ?? {});
      for (const [bookingId, event] of pending.slice(0, 20)) {
        await notify(event);
        repository.transact(current => {
          delete current.pendingSmsAlerts?.[bookingId];
        });
      }
    } finally {
      running = false;
    }
  };
}

export function startSmsAlertDelivery(repository = fileBookingRepository): void {
  if (!queueBookingSms) return;
  const deliver = createSmsAlertDelivery(repository);
  const tick = () => {
    void deliver().catch(() => logger.warn('booking.sms_alert.delivery_pending'));
  };
  tick();
  setInterval(tick, 10_000).unref();
}
