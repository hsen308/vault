// Per-installation Web Push state. The device token stays out of Vault backups.
window.vaultBackgroundReminders = (() => {
  const storageKey = 'vault-background-reminders';
  const api = document.querySelector('meta[name="vault-reminder-api"]')?.content || '/api/vault-reminders';
  let publicKeyRequest;
  let queue = Promise.resolve();

  function read() {
    try {
      const record = JSON.parse(localStorage.getItem(storageKey));
      return /^[a-f0-9]{64}$/.test(record?.token) ? record : null;
    } catch {
      return null;
    }
  }

  function supported() {
    return 'PushManager' in window && 'serviceWorker' in navigator;
  }

  function request(method, record, body) {
    return fetch(api, {
      method,
      headers: record ? {
        Authorization: 'Bearer ' + record.token,
        'Content-Type': 'application/json',
      } : {},
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(8000) : undefined,
    });
  }

  function prepare() {
    if (!supported()) return Promise.resolve(null);
    publicKeyRequest ??= request('GET').then(async response => {
      if (!response.ok) return null;
      const { publicKey } = await response.json();
      return typeof publicKey === 'string' && /^[\w-]{87}$/.test(publicKey) ? publicKey : null;
    }).catch(() => null).then(key => {
      if (!key) publicKeyRequest = null;
      return key;
    });
    return publicKeyRequest;
  }

  function applicationKey(key) {
    const standard = key.replaceAll('-', '+').replaceAll('_', '/');
    return Uint8Array.from(atob(standard + '='.repeat((4 - standard.length % 4) % 4)), ch => ch.charCodeAt(0));
  }

  function schedule(settings) {
    return {
      times: [settings.reminderTime, settings.reminderTime2],
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }

  function active(settings) {
    return settings.reminderEnabled && Notification.permission === 'granted' &&
      read()?.schedule === JSON.stringify(schedule(settings));
  }

  async function unregister(record, getWorker) {
    const response = await request('DELETE', record).catch(() => null);
    const worker = await getWorker().catch(() => null);
    const subscription = await worker?.pushManager?.getSubscription().catch(() => null);
    const unsubscribed = await subscription?.unsubscribe().catch(() => false);
    if (!response?.ok) {
      if (unsubscribed) localStorage.setItem(storageKey, JSON.stringify({ token: record.token }));
      throw new Error('Background reminders are still waiting to be turned off.');
    }
    localStorage.removeItem(storageKey);
    return 'off';
  }

  async function update(settings, permission, getWorker, explicit) {
    let record = read();
    if (!settings.reminderEnabled || permission !== 'granted') {
      return record ? unregister(record, getWorker) : 'local';
    }
    if (!supported() || (!record && !explicit)) return 'local';

    const key = await prepare();
    if (!key) return record ? 'pending' : 'local';
    const worker = await getWorker();
    if (!worker?.pushManager) return record ? 'pending' : 'local';

    const timing = schedule(settings);
    const signature = JSON.stringify(timing);
    const expectedKey = applicationKey(key);
    let subscription = await worker.pushManager.getSubscription();
    const actualKey = subscription?.options?.applicationServerKey;
    if (actualKey && new Uint8Array(actualKey).join() !== expectedKey.join()) {
      await subscription.unsubscribe();
      subscription = null;
    }
    if (subscription && !explicit && record?.schedule === signature &&
        record.endpoint === subscription.endpoint) return 'active';
    if (!record) {
      const token = Array.from(crypto.getRandomValues(new Uint8Array(32)),
        byte => byte.toString(16).padStart(2, '0')).join('');
      record = { token };
      localStorage.setItem(storageKey, JSON.stringify(record));
    }
    subscription ??= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: expectedKey });
    const response = await request('PUT', record, { ...timing, subscription: subscription.toJSON() });
    if (!response.ok) throw new Error('Background reminders could not be saved.');
    localStorage.setItem(storageKey, JSON.stringify({
      token: record.token,
      schedule: signature,
      endpoint: subscription.endpoint,
    }));
    return 'active';
  }

  function sync(settings, permission, getWorker, explicit = false) {
    const desired = {
      reminderEnabled: settings.reminderEnabled,
      reminderTime: settings.reminderTime,
      reminderTime2: settings.reminderTime2,
    };
    const run = () => update(desired, permission, getWorker, explicit);
    const result = queue.then(() => navigator.locks
      ? navigator.locks.request(storageKey, run)
      : run());
    queue = result.catch(() => {});
    return result;
  }

  return { supported, prepare, active, sync };
})();
