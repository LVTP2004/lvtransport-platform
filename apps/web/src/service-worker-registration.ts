export const registerServiceWorker = async () => {
  if (!('serviceWorker' in navigator)) return;
  const scope = import.meta.env.BASE_URL;
  const registration = await navigator.serviceWorker.register(`${scope}service-worker.js`, { scope });
  if (registration.waiting) {
    registration.waiting.postMessage({ type: 'SKIP_WAITING' });
  }
};
