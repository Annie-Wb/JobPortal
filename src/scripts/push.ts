function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function setStatus(text: string, state: 'on' | 'off' | 'error' | 'pending'): void {
  const button = document.querySelector<HTMLButtonElement>('[data-push-toggle]');
  const status = document.querySelector<HTMLElement>('[data-push-status]');
  if (status) {
    status.textContent = text;
    status.dataset.state = state;
  }
  if (button) {
    button.hidden = state === 'pending';
    button.textContent = state === 'on' ? 'Disable notifications' : 'Enable notifications';
    button.disabled = state === 'pending';
  }
}

async function registerWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js');
  } catch {
    return null;
  }
}

async function subscribe(registration: ServiceWorkerRegistration): Promise<void> {
  setStatus('Enabling…', 'pending');
  const keyResponse = await fetch('/api/push/public-key');
  if (!keyResponse.ok) {
    setStatus('Notifications are not configured.', 'error');
    return;
  }
  const { publicKey } = (await keyResponse.json()) as { publicKey?: string };
  if (!publicKey) {
    setStatus('Notifications are not configured.', 'error');
    return;
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    setStatus('Notifications were blocked in the browser.', 'error');
    return;
  }

  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  });
  const response = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(subscription.toJSON()),
  });
  if (!response.ok) {
    setStatus('Could not save the subscription.', 'error');
    return;
  }
  setStatus('Notifications are on.', 'on');
}

async function unsubscribe(registration: ServiceWorkerRegistration): Promise<void> {
  setStatus('Disabling…', 'pending');
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    setStatus('Notifications are off.', 'off');
    return;
  }
  const data = subscription.toJSON();
  await fetch('/api/push/unsubscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint: data.endpoint, auth: data.keys?.auth }),
  });
  await subscription.unsubscribe();
  setStatus('Notifications are off.', 'off');
}

export async function initPush(): Promise<void> {
  const button = document.querySelector<HTMLButtonElement>('[data-push-toggle]');
  if (!button || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    button?.setAttribute('hidden', '');
    return;
  }

  const registration = await registerWorker();
  if (!registration) {
    setStatus('Notifications are unavailable.', 'error');
    return;
  }

  const existing = await registration.pushManager.getSubscription();
  setStatus(existing ? 'Notifications are on.' : 'Notifications are off.', existing ? 'on' : 'off');

  button.addEventListener('click', () => {
    button.disabled = true;
    const action = registration.pushManager
      .getSubscription()
      .then((current) => (current ? unsubscribe(registration) : subscribe(registration)))
      .catch(() => setStatus('Could not change notifications.', 'error'))
      .finally(() => {
        button.disabled = false;
      });
    void action;
  });
}
