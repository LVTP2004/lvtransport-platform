import { expect, test } from '@playwright/test';

const healthUrl = 'http://127.0.0.1:44224/health';

test('staging health confirms the Stripe test environment', async ({ page }) => {
  const response = await page.goto(healthUrl, { timeout: 8_000, waitUntil: 'domcontentloaded' });

  expect(response, 'The staging backend should respond in Chromium').not.toBeNull();
  expect(response.url()).toBe(healthUrl);
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ staging: true, payments: 'stripe-test' });
});
