/**
 * VAULT — Apple-Designed Personal Finance Engine
 * IndexedDB Durable Storage, PWA Service Worker & Daily Reminders
 */

// ============================================================================
// CONSTANTS & APPLE CATEGORIES
// ============================================================================
const DB_NAME = 'VaultDB';
const DB_VERSION = 1;
const LBP_RATE = 89000; // Fixed conversion used for entry and display.

const CATEGORIES = [
  { id: 'Food & Dining', name: 'Food & Dining', icon: 'utensils', color: '#ff626a' },
  { id: 'Groceries', name: 'Groceries', icon: 'shopping-cart', color: '#61df79' },
  { id: 'Transport & Fuel', name: 'Transport & Fuel', icon: 'fuel', color: '#ff974d' },
  { id: 'Shopping', name: 'Shopping & Gear', icon: 'shopping-bag', color: '#b777ff' },
  { id: 'Bills & Utilities', name: 'Bills & Utilities', icon: 'zap', color: '#ffcf46' },
  { id: 'Entertainment', name: 'Entertainment', icon: 'film', color: '#ff66d4' },
  { id: 'Health & Gym', name: 'Health & Gym', icon: 'dumbbell', color: '#30d9b3' },
  { id: 'Work & Tools', name: 'Work & Tools', icon: 'laptop', color: '#6295ff' },
  { id: 'Travel & Trips', name: 'Travel & Trips', icon: 'plane', color: '#46d4ff' },
  { id: 'Other', name: 'Other / Misc', icon: 'layers', color: '#bedf53' }
];

const UNKNOWN_CATEGORY = { icon: 'layers', color: '#a6a6a6' };
const INCOME_CATEGORY = { icon: 'arrow-down-left', color: 'var(--income)' };

function findCategory(value) {
  return CATEGORIES.find(category => category.id === value || category.name === value);
}

const CURRENCIES = {
  USD: { symbol: '$', code: 'USD' },
  LBP: { symbol: 'L.L ', code: 'LBP' }
};

const SPENDING_TARGETS = {
  month: { preference: 'monthlySpendingTarget', label: 'Monthly target' },
  week: { preference: 'fortnightSpendingTarget', label: '14-day target' }
};

// ============================================================================
// APP STATE (Clean Slate — All Zeros)
// ============================================================================
let state = {
  currency: 'USD',
  baseBalance: 0.00,
  dailyBudget: 50.00,
  monthlySpendingTarget: null,
  fortnightSpendingTarget: null,
  customSpendingTargets: {},
  customTrendRange: null,
  activeTab: 'dashboard',
  historyPeriod: null,
  chartRange: 'month',
  reminderEnabled: false,
  reminderTime: '13:00', // 1st Notification: Midday check-in (1:00 PM)
  reminderTime2: '20:30', // 2nd Notification: Evening review (8:30 PM)
  transactions: [],
  adjustments: []
};

function sortTransactions() {
  state.transactions.sort((a, b) => {
    const dateDiff = new Date((b.date || '1970-01-01') + 'T00:00:00') - new Date((a.date || '1970-01-01') + 'T00:00:00');
    if (dateDiff !== 0) return dateDiff;
    return (b.timestamp || 0) - (a.timestamp || 0);
  });
}

let db = null;
let dailyChart = null;
let categoryChart = null;
let dayOfWeekChart = null;
let paymentChart = null;

// ============================================================================
// INDEXEDDB ENGINE — DURABLE STORAGE FOR REAL ANALYTICS
// ============================================================================
const VAULT_STORES = ['transactions', 'balances', 'settings'];
const DEFAULT_PREFERENCES = {
  key: 'preferences',
  currency: 'USD',
  baseBalance: 0,
  dailyBudget: 50,
  monthlySpendingTarget: null,
  fortnightSpendingTarget: null,
  customSpendingTargets: {},
  customTrendRange: null,
  chartRange: 'month',
  reminderEnabled: false,
  reminderTime: '13:00',
  reminderTime2: '20:30'
};
const pendingVaultActions = new Set();
let vaultChannel = null;
let vaultSnapshotRequested = 0;
let vaultSnapshotApplied = 0;

function initIndexedDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (e) => {
      const dbInstance = e.target.result;
      
      // Store 1: Transactions (Indexed for rich analytics queries)
      if (!dbInstance.objectStoreNames.contains('transactions')) {
        const txStore = dbInstance.createObjectStore('transactions', { keyPath: 'id' });
        txStore.createIndex('date', 'date', { unique: false });
        txStore.createIndex('category', 'category', { unique: false });
        txStore.createIndex('type', 'type', { unique: false });
        txStore.createIndex('timestamp', 'timestamp', { unique: false });
      }

      // Store 2: Balances & Calibrations
      if (!dbInstance.objectStoreNames.contains('balances')) {
        dbInstance.createObjectStore('balances', { keyPath: 'id' });
      }

      // Store 3: Settings
      if (!dbInstance.objectStoreNames.contains('settings')) {
        dbInstance.createObjectStore('settings', { keyPath: 'key' });
      }
    };

    request.onsuccess = (e) => {
      db = e.target.result;
      db.onversionchange = () => {
        db.close();
        db = null;
        updateStorageStatus('Reload Vault to reconnect to storage.');
      };
      resolve(db);
    };

    request.onblocked = () => updateStorageStatus('Close other Vault tabs to open storage.');
    request.onerror = () => reject(request.error);
  });
}

function updateStorageStatus(message) {
  const status = document.getElementById('storageStatusText');
  if (status) status.textContent = message;
}

async function checkStoragePersistence() {
  updateStorageStatus('Local storage active');
  try {
    if (await navigator.storage?.persist?.() && db) updateStorageStatus('Persistent local storage');
  } catch (error) {
    console.warn('Persistent storage was unavailable:', error);
  }
}

function readPreferences(value) {
  const settings = { ...DEFAULT_PREFERENCES };
  settings.currency = value?.currency === 'LBP' ? 'LBP' : 'USD';
  const baseBalance = Number(value?.baseBalance);
  const dailyBudget = Number(value?.dailyBudget);
  if (supportedAmount(baseBalance)) settings.baseBalance = baseBalance;
  if (supportedAmount(dailyBudget) && dailyBudget > 0) settings.dailyBudget = dailyBudget;
  for (const { preference } of Object.values(SPENDING_TARGETS)) {
    const amount = value?.[preference];
    if (supportedAmount(amount) && amount > 0) settings[preference] = amount;
  }
  settings.customTrendRange = readCustomTrendRange(value?.customTrendRange);
  settings.customSpendingTargets = isBackupObject(value?.customSpendingTargets)
    ? Object.fromEntries(Object.entries(value.customSpendingTargets).filter(validCustomTarget))
    : {};
  if (value?.chartRange === 'week' || (value?.chartRange === 'custom' && settings.customTrendRange)) {
    settings.chartRange = value.chartRange;
  }
  settings.reminderEnabled = Boolean(value?.reminderEnabled);
  if (isBackupTime(value?.reminderTime)) settings.reminderTime = value.reminderTime;
  if (isBackupTime(value?.reminderTime2)) settings.reminderTime2 = value.reminderTime2;
  else if (settings.reminderTime === '20:30') settings.reminderTime = '13:00';
  return settings;
}

function idbTransaction(stores, mode, queueRequests) {
  return new Promise((resolve, reject) => {
    if (!db) throw new Error('Vault storage is unavailable. Reload Vault and try again.');
    const tx = db.transaction(stores, mode);
    let result;
    let failure;
    const abort = error => {
      failure = error;
      tx.abort();
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure || tx.error || new Error('The storage transaction was interrupted.'));
    const finish = value => { result = value; };
    try {
      queueRequests(tx, finish, abort);
    } catch (error) {
      abort(error);
    }
  });
}

function readRequests(requests, useResults, abort) {
  const results = [];
  let remaining = requests.length;
  requests.forEach((request, index) => {
    request.onsuccess = () => {
      results[index] = request.result;
      remaining -= 1;
      if (remaining === 0) {
        try {
          useResults(...results);
        } catch (error) {
          abort(error);
        }
      }
    };
  });
}

function readVaultSnapshot() {
  return idbTransaction(VAULT_STORES, 'readonly', (tx, finish, abort) => {
    readRequests([
      tx.objectStore('settings').get('preferences'),
      tx.objectStore('transactions').getAll(),
      tx.objectStore('balances').getAll()
    ], (settings, transactions, balances) => {
      finish({ settings: readPreferences(settings), transactions, balances });
    }, abort);
  });
}

async function loadDataFromIndexedDB() {
  const request = ++vaultSnapshotRequested;
  const { settings, transactions, balances } = await readVaultSnapshot();
  if (request < vaultSnapshotApplied) return;
  vaultSnapshotApplied = request;
  const { key, ...preferences } = settings;
  Object.assign(state, preferences, { transactions, adjustments: balances });
  sortTransactions();
  state.adjustments.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

function reportVaultError(message, error) {
  console.error(message, error);
  alert(message);
}

async function refreshVault() {
  try {
    await loadDataFromIndexedDB();
    renderAll();
    checkNotificationStatus();
    void refreshBackgroundReminders();
  } catch (error) {
    console.error('Could not refresh Vault data:', error);
    updateStorageStatus('Could not refresh local storage. Reload Vault to retry.');
  }
}

async function commitVaultChange(operation, failureMessage, action) {
  if (action && pendingVaultActions.has(action)) return false;
  if (action) pendingVaultActions.add(action);
  try {
    await operation();
  } catch (error) {
    pendingVaultActions.delete(action);
    reportVaultError(error.name === 'TransactionConflict' ? error.message : failureMessage, error);
    await refreshVault();
    return false;
  }

  try {
    vaultChannel?.postMessage('changed');
  } catch (error) {
    console.warn('Could not notify other Vault tabs:', error);
  }
  await refreshVault();
  pendingVaultActions.delete(action);
  return true;
}

async function saveSettings(changes) {
  return commitVaultChange(() => idbTransaction(['settings'], 'readwrite', (tx, finish, abort) => {
    const store = tx.objectStore('settings');
    readRequests([store.get('preferences')], value => {
      const preferences = readPreferences(value);
      store.put({ ...preferences, ...(typeof changes === 'function' ? changes(preferences) : changes) });
    }, abort);
  }), 'Vault could not save the settings. Please try again.');
}

// ============================================================================
// FINANCIAL ENGINE
// ============================================================================
function formatMoney(amount, currency = state.currency) {
  const curr = Object.hasOwn(CURRENCIES, currency) ? CURRENCIES[currency] : CURRENCIES.USD;
  const isLbp = curr.code === 'LBP';
  const converted = isLbp ? amount * LBP_RATE : amount;
  const digits = isLbp ? 0 : 2;
  const num = Math.abs(converted).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
  const negative = converted < 0 && Math.abs(converted) >= (isLbp ? 0.5 : 0.005);
  return `${negative ? '-' : ''}${curr.symbol}${num}`;
}

function getTodayISO(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${String(date.getFullYear()).padStart(4, '0')}-${month}-${day}`;
}

function getCurrentMonthISO() {
  return getTodayISO().slice(0, 7);
}

function calculateRealTimeBalance() {
  let net = Number(state.baseBalance) || 0;
  state.transactions.forEach(tx => {
    const amt = Number(tx.amount) || 0;
    if (tx.type === 'expense') net -= amt;
    else if (tx.type === 'income') net += amt;
  });
  return net;
}

function getSpentToday() {
  const today = getTodayISO();
  return state.transactions
    .filter(tx => tx.type === 'expense' && tx.date === today)
    .reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
}

function getSpentThisMonth() {
  const month = getCurrentMonthISO();
  return state.transactions
    .filter(tx => tx.type === 'expense' && tx.date.startsWith(month))
    .reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
}

function getIncomeThisMonth() {
  const month = getCurrentMonthISO();
  return state.transactions
    .filter(tx => tx.type === 'income' && tx.date.startsWith(month))
    .reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
}

// ============================================================================
// PWA & SERVICE WORKER & REMINDERS
// ============================================================================
function registerPWA() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js')
      .then(reg => {
        console.log('Vault Service Worker registered');
      })
      .catch(err => {
        console.warn('Service Worker registration skipped:', err);
      });
  }
}

const REMINDER_SLOTS = [
  { key: 'reminderTime', title: 'Vault midday reminder' },
  { key: 'reminderTime2', title: 'Vault evening reminder' }
];
const REMINDER_CHECK_INTERVAL = 30_000;
const REMINDER_GRACE_MINUTES = 10;
const REMINDER_WORKER_WAIT = 2_000;
const REMINDER_DISPLAY_WAIT = 2_000;
let reminderInterval = null;
let reminderBannerDismissed = false;
let savingReminderSettings = false;

function isAppleMobileDevice() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function getNotificationPermission() {
  if (isAppleMobileDevice() && !navigator.standalone &&
      !window.matchMedia?.('(display-mode: standalone)').matches) return 'home-screen-required';
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

function backgroundRemindersActive() {
  return window.vaultBackgroundReminders?.supported() &&
    getNotificationPermission() === 'granted' && window.vaultBackgroundReminders.active(state);
}

function refreshBackgroundReminders() {
  if (savingReminderSettings) return;
  const background = window.vaultBackgroundReminders;
  if (!background) return;
  return background.sync(state, getNotificationPermission(), getReminderWorker)
    .catch(error => console.warn('Vault could not refresh background reminders:', error.message));
}

function checkNotificationStatus() {
  const bell = document.getElementById('btnOpenReminderSettings');
  bell?.classList.toggle('active-bell', state.reminderEnabled);
  const bellLabel = state.reminderEnabled ? 'Reminder settings, daily reminders on' : 'Reminder settings';
  bell?.setAttribute('title', bellLabel);
  bell?.setAttribute('aria-label', bellLabel);
  const banner = document.getElementById('reminderBanner');
  if (banner) {
    banner.hidden = reminderBannerDismissed || state.reminderEnabled;
  }
  if (!state.reminderEnabled) {
    if (reminderInterval !== null) clearInterval(reminderInterval);
    reminderInterval = null;
    const alert = document.getElementById('reminderInApp');
    if (alert) alert.hidden = true;
    return;
  }
  if (reminderInterval === null) {
    reminderInterval = setInterval(checkAndTriggerScheduledReminders, REMINDER_CHECK_INTERVAL);
  }
  void checkAndTriggerScheduledReminders();
}

function setReminderStatus(message) {
  const status = document.getElementById('reminderStatus');
  if (status) status.textContent = message;
}

function notificationPermissionMessage(permission) {
  if (permission === 'home-screen-required') {
    return 'For system alerts on iPhone or iPad, use Share → Add to Home Screen, open Vault from its icon, then tap Test notification. Reminders can appear inside Vault while it’s open.';
  }
  if (permission === 'unsupported') {
    return 'System alerts are unavailable here. Reminders can appear inside Vault while it’s open.';
  }
  if (permission === 'denied') {
    const settings = isAppleMobileDevice() ? 'Settings → Notifications → Vault' : 'your browser’s site settings';
    return `System alerts are blocked. Allow them in ${settings}, then try again. Reminders can appear inside Vault while it’s open.`;
  }
  if (permission === 'granted') return 'System alerts are allowed.';
  return 'Tap Test notification to allow and try a system alert.';
}

function reminderMessage() {
  const spentToday = getSpentToday();
  return spentToday > 0
    ? `You’ve logged ${formatMoney(spentToday)} in spending today. Add any purchases you missed.`
    : 'Remember to log today’s spending in Vault.';
}

async function getReminderWorker() {
  const workers = navigator.serviceWorker;
  if (!workers) return null;
  const registration = await workers.getRegistration();
  if (registration?.active) return registration;

  let timeout;
  try {
    return await Promise.race([
      workers.ready,
      new Promise(resolve => { timeout = setTimeout(() => resolve(null), REMINDER_WORKER_WAIT); })
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function sendReminderNotification(index, test = false) {
  if (getNotificationPermission() !== 'granted') throw new Error('Notification permission is unavailable.');
  const title = test ? 'Vault test notification' : REMINDER_SLOTS[index].title;
  const options = {
    body: test ? 'This is a test of Vault’s system notifications.' : reminderMessage(),
    icon: './icon-192.png',
    tag: test ? 'vault-test-reminder' : `vault-daily-reminder-${index + 1}`
  };
  try {
    const registration = await getReminderWorker();
    if (registration?.active) {
      await registration.showNotification(title, options);
      return;
    }
  } catch (error) {
    console.warn('Service worker could not send a reminder:', error);
  }
  if (isAppleMobileDevice()) throw new Error('A service worker is required for system alerts on iPhone and iPad.');
  const notification = new Notification(title, options);
  notification.onclick = () => {
    window.focus();
    notification.close();
  };
  await new Promise((resolve, reject) => {
    const failed = () => reject(new Error('The browser could not display the notification.'));
    const timeout = setTimeout(failed, REMINDER_DISPLAY_WAIT);
    notification.onshow = () => {
      clearTimeout(timeout);
      resolve();
    };
    notification.onerror = () => {
      clearTimeout(timeout);
      failed();
    };
  });
}

async function sendTestNotification(event) {
  const button = event.currentTarget;
  if (button.disabled) return;
  button.disabled = true;
  setReminderStatus('Testing system notifications…');
  try {
    let permission = getNotificationPermission();
    if (permission === 'default') permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      setReminderStatus(notificationPermissionMessage(permission));
      return;
    }
    await sendReminderNotification(0, true);
    setReminderStatus('Test notification sent. Check your device’s notification center.');
  } catch (error) {
    console.warn('Could not send test notification:', error);
    setReminderStatus('Vault could not send a system alert. You can still use in-app reminders while Vault is open.');
  } finally {
    button.disabled = false;
  }
}

function reminderIsDue(time, now) {
  if (!isBackupTime(time)) return false;
  const [hours, minutes] = time.split(':').map(Number);
  const difference = now.getHours() * 60 + now.getMinutes() - (hours * 60 + minutes);
  return difference >= 0 && difference < REMINDER_GRACE_MINUTES;
}

function showInAppReminder() {
  const alert = document.getElementById('reminderInApp');
  alert.hidden = false;
  document.getElementById('reminderInAppMessage').textContent = `Daily reminder. ${reminderMessage()}`;
}

async function deliverScheduledReminder(slot, index, now) {
  const key = 'reminderDelivery' + (index + 1);
  const date = getTodayISO(now);
  const token = newRecordId('reminder_');
  const claimed = await idbTransaction(['settings'], 'readwrite', (tx, finish, abort) => {
    const store = tx.objectStore('settings');
    readRequests([store.get('preferences'), store.get(key)], (saved, delivery) => {
      const preferences = readPreferences(saved);
      if (!preferences.reminderEnabled || delivery?.date === date || !reminderIsDue(preferences[slot.key], now)) return;
      store.put({ key, date, token });
      finish(true);
    }, abort);
  });
  if (!claimed) return;

  if (document.visibilityState === 'visible' && getNotificationPermission() === 'granted') {
    try {
      await sendReminderNotification(index);
      return;
    } catch (error) {
      console.warn('Could not send scheduled system alert:', error);
    }
  }

  if (document.visibilityState === 'visible') {
    showInAppReminder();
    return;
  }

  // A tab can lose visibility while it is claiming or attempting delivery.
  await idbTransaction(['settings'], 'readwrite', (tx, finish, abort) => {
    const store = tx.objectStore('settings');
    readRequests([store.get(key)], delivery => {
      if (delivery?.token === token) store.delete(key);
    }, abort);
  });
}

async function checkAndTriggerScheduledReminders() {
  if (!state.reminderEnabled || document.visibilityState !== 'visible' ||
      savingReminderSettings || backgroundRemindersActive()) return;
  const now = new Date();
  await Promise.all(REMINDER_SLOTS.map(async (slot, index) => {
    if (!reminderIsDue(state[slot.key], now)) return;
    try {
      await deliverScheduledReminder(slot, index, now);
    } catch (error) {
      console.warn('Could not deliver scheduled reminder:', error);
    }
  }));
}

function updateReminderAlarmTimes() {
  const first = document.getElementById('reminderTimeInput').value;
  const second = document.getElementById('reminderTime2Input').value;
  const times = document.getElementById('reminderAlarmTimes');
  if (times) {
    times.textContent = [isBackupTime(first) ? first : state.reminderTime,
      isBackupTime(second) ? second : state.reminderTime2].join(' and ');
  }
}

function openReminderSettings() {
  if (document.querySelector('.ios-modal-backdrop.open')) return;
  document.getElementById('toggleReminder').checked = state.reminderEnabled;
  document.getElementById('reminderTimeInput').value = state.reminderTime;
  document.getElementById('reminderTime2Input').value = state.reminderTime2;
  updateReminderAlarmTimes();
  setReminderStatus(backgroundRemindersActive()
    ? 'Background reminders are on for this device.'
    : notificationPermissionMessage(getNotificationPermission()));
  if (getNotificationPermission() !== 'home-screen-required') {
    void window.vaultBackgroundReminders?.prepare();
  }
  openModal('reminderModal', 'toggleReminder');
  haptic();
}

async function saveReminderSettings() {
  const button = document.getElementById('btnSaveReminderSettings');
  if (button.disabled) return;
  const reminderEnabled = document.getElementById('toggleReminder').checked;
  const reminderTime = document.getElementById('reminderTimeInput').value;
  const reminderTime2 = document.getElementById('reminderTime2Input').value;
  if (!isBackupTime(reminderTime) || !isBackupTime(reminderTime2)) {
    setReminderStatus('Enter a valid time for each reminder.');
    return;
  }

  button.disabled = true;
  savingReminderSettings = true;
  const background = window.vaultBackgroundReminders;
  try {
    let permission = background ? getNotificationPermission() : null;
    const permissionRequest = reminderEnabled && background?.supported() && permission === 'default'
      ? Notification.requestPermission().catch(() => 'default')
      : null;
    const settings = { reminderEnabled, reminderTime, reminderTime2 };
    if (!(await saveSettings(settings))) {
      setReminderStatus('Vault could not save your reminder settings.');
      return;
    }

    try {
      if (permissionRequest) permission = await permissionRequest;
      const status = await background?.sync(settings, permission, getReminderWorker, true);
      if (status === 'active') {
        setReminderStatus('Reminder settings saved. This device can receive them while Vault is closed.');
      } else if (status === 'pending') {
        setReminderStatus('Reminder times saved on this device. Background reminders are waiting to sync.');
      } else {
        setReminderStatus(reminderEnabled
          ? 'Reminder settings saved. Vault will check these times while it’s open.'
          : 'Reminders turned off.');
      }
    } catch (error) {
      setReminderStatus(reminderEnabled
        ? 'Reminder times saved on this device. Background reminders are waiting to sync.'
        : 'Local reminders are off. Background reminders will turn off when Vault can sync.');
    }
  } finally {
    savingReminderSettings = false;
    button.disabled = false;
  }
}

function haptic() {
  if (navigator.vibrate) {
    navigator.vibrate([12]);
  }
}

// ============================================================================
// RENDERERS
// ============================================================================
const viewTabs = ['dashboard', 'daily', 'funds', 'analytics'];
const dirtyViews = new Set(viewTabs);
let renderedDate;

function renderAll() {
  for (const tab of viewTabs) dirtyViews.add(tab);
  const currency = document.getElementById('currencySelect');
  if (currency) currency.value = state.currency;
  renderActiveView();
}

function renderActiveView() {
  const today = getTodayISO();
  if (today !== renderedDate) {
    renderedDate = today;
    dirtyViews.add('dashboard');
    dirtyViews.add('daily');
  }

  const tab = state.activeTab;
  if (!dirtyViews.has(tab)) return;

  switch (tab) {
    case 'dashboard':
      renderWalletMetrics();
      renderDailyChart();
      renderCategoryDonut();
      renderTodayList();
      break;
    case 'daily':
      renderDailyGroupedList();
      break;
    case 'funds':
      renderFundsView();
      break;
    case 'analytics':
      renderAnalyticsView();
      break;
  }
  dirtyViews.delete(tab);
  if (tab !== 'daily' && window.lucide) lucide.createIcons();
}

function renderWalletMetrics() {
  const totalFunds = calculateRealTimeBalance();
  const spentToday = getSpentToday();
  const spentMonth = getSpentThisMonth();
  const incomeMonth = getIncomeThisMonth();

  // Hero Card
  const heroFunds = document.getElementById('heroTotalFunds');
  if (heroFunds) heroFunds.textContent = formatMoney(totalFunds);

  const heroFundsLBP = document.getElementById('heroTotalFundsLBP');
  if (heroFundsLBP) {
    heroFundsLBP.textContent = `≈ ${formatMoney(totalFunds, state.currency === 'LBP' ? 'USD' : 'LBP')}`;
  }

  const heroToday = document.getElementById('heroSpentToday');
  if (heroToday) heroToday.textContent = formatMoney(spentToday);

  const heroMonth = document.getElementById('heroSpentMonth');
  if (heroMonth) heroMonth.textContent = formatMoney(spentMonth);

  const heroIncome = document.getElementById('heroIncomeMonth');
  if (heroIncome) heroIncome.textContent = formatMoney(incomeMonth);

  // Daily target progress
  const target = state.dailyBudget || 50;
  const budgetText = document.getElementById('dailyBudgetText');
  if (budgetText) budgetText.textContent = `${formatMoney(target)} per day`;

  const pct = Math.round((spentToday / target) * 100);
  const delta = spentToday - target;
  const displayUnit = state.currency === 'LBP' ? 1 / LBP_RATE : 0.01;
  const overTarget = delta >= displayUnit / 2;
  const pctEl = document.getElementById('dailyBudgetPercentage');
  if (pctEl) pctEl.textContent = `${pct}%`;

  const fillEl = document.getElementById('dailyBudgetFill');
  if (fillEl) {
    fillEl.style.width = `${Math.min(pct, 100)}%`;
    fillEl.style.background = overTarget ? 'var(--ios-red)' : 'var(--ios-blue)';
  }

  const remainEl = document.getElementById('dailyRemainingText');
  if (remainEl) {
    remainEl.textContent = overTarget
      ? `${formatMoney(delta)} over target`
      : `${formatMoney(Math.max(0, -delta))} remaining today`;
  }
}

const spendingTargetDrafts = new Map();
const spendingTargetMessages = new Map();
const pendingSpendingTargets = new Set();
let spendingTrendTotal = 0;

const TREND_DAY_MS = 86400000;
const FIRST_TREND_DAY = Date.parse('0001-01-01T00:00:00Z');
const TREND_DATE_LABEL = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'
});
const TREND_BUCKET_LABEL = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', timeZone: 'UTC'
});

function readCustomTrendRange(value) {
  if (value?.unit === 'days' && Number.isSafeInteger(value.count) && value.count >= 1 && value.count <= 3652059) {
    return { unit: 'days', count: value.count };
  }
  if (value?.unit === 'months' && Number.isSafeInteger(value.count) && value.count >= 1 && value.count <= 119987) {
    return { unit: 'months', count: value.count };
  }
  if (value?.unit === 'dates' && validRecordDate(value.start) && validRecordDate(value.end) && value.start <= value.end) {
    return { unit: 'dates', start: value.start, end: value.end };
  }
  return null;
}

function customTrendKey(range) {
  return range.unit === 'dates' ? `dates:${range.start}:${range.end}` : `${range.unit}:${range.count}`;
}

function validCustomTarget([key, target]) {
  if (!supportedAmount(target) || target <= 0) return false;
  const [unit, first, end] = key.split(':');
  const range = readCustomTrendRange({ unit, count: Number(first), start: first, end });
  return range !== null && key === customTrendKey(range);
}

function trendDay(date) {
  // Treat each local date as a civil day so daylight-saving changes cannot shift buckets.
  return Date.parse(date + 'T00:00:00Z');
}

function trendISO(day) {
  return new Date(day).toISOString().slice(0, 10);
}

function spendingTrendBounds(preset, range, today) {
  const end = trendDay(today);
  if (preset === 'week') return { start: Math.max(FIRST_TREND_DAY, end - 13 * TREND_DAY_MS), end };
  if (preset === 'month' || !range) {
    const lastDay = new Date(end);
    lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
    return { start: trendDay(today.slice(0, 7) + '-01'), end: lastDay.getTime() };
  }
  if (range.unit === 'dates') return { start: trendDay(range.start), end: trendDay(range.end) };
  if (range.unit === 'days') return { start: end - (range.count - 1) * TREND_DAY_MS, end };

  const first = new Date(end);
  const dayOfMonth = first.getUTCDate();
  first.setUTCMonth(first.getUTCMonth() - range.count + 1, 0);
  first.setUTCDate(Math.min(dayOfMonth, first.getUTCDate()));
  return { start: first.getTime(), end };
}

function formatTrendDates(start, end) {
  if (start === end) return TREND_DATE_LABEL.format(start);
  return TREND_DATE_LABEL.formatRange?.(start, end)
    ?? `${TREND_DATE_LABEL.format(start)} – ${TREND_DATE_LABEL.format(end)}`;
}

function spendingTrendData(bounds, transactions, preset) {
  const { start, end } = bounds;
  const days = (end - start) / TREND_DAY_MS + 1;
  const bucketDays = days <= 31 ? 1 : 7 * Math.ceil(days / (31 * 7));
  const bucketSize = bucketDays * TREND_DAY_MS;
  const labels = [];
  const dateLabels = [];
  const dataPoints = Array(Math.ceil(days / bucketDays)).fill(0);
  for (let from = start; from <= end; from += bucketSize) {
    const to = Math.min(from + bucketSize - TREND_DAY_MS, end);
    labels.push(preset === 'month' ? new Date(from).getUTCDate() : TREND_BUCKET_LABEL.format(from));
    dateLabels.push(formatTrendDates(from, to));
  }

  const firstDate = trendISO(start);
  const lastDate = trendISO(end);
  for (const tx of transactions) {
    if (tx.type !== 'expense' || tx.date < firstDate || tx.date > lastDate) continue;
    const index = Math.floor((trendDay(tx.date) - start) / bucketSize);
    if (index >= 0 && index < dataPoints.length) dataPoints[index] += Number(tx.amount);
  }
  return { labels, dateLabels, dataPoints, bucketDays };
}

function currentSpendingTarget() {
  if (state.chartRange === 'custom' && state.customTrendRange) {
    const range = customTrendKey(state.customTrendRange);
    return { range, label: 'Custom target', target: state.customSpendingTargets[range] ?? null };
  }
  const range = state.chartRange === 'week' ? 'week' : 'month';
  const { preference, label } = SPENDING_TARGETS[range];
  return { range, preference, label, target: state[preference] };
}

function renderSpendingTarget() {
  const input = document.getElementById('spendingTargetAmount');
  if (!input) return;

  const { range, label, target } = currentSpendingTarget();
  const draft = spendingTargetDrafts.get(range);
  const message = spendingTargetMessages.get(range);
  const currency = draft?.currency ?? state.currency;
  const displayAmount = currency === 'LBP' ? target * LBP_RATE : target;
  const savedInput = target === null ? '' : displayAmount.toLocaleString('en-US', {
    useGrouping: false,
    maximumFractionDigits: currency === 'LBP' ? 0 : 2
  });
  const value = draft?.text ?? savedInput;
  if (input.value !== value) input.value = value;
  document.getElementById('spendingTargetLabel').textContent = label;
  document.getElementById('spendingTargetCurrency').textContent = currency;

  const feedback = document.getElementById('spendingTargetFeedback');
  const feedbackText = message?.text ?? '';
  if (feedback.textContent !== feedbackText) feedback.textContent = feedbackText;
  feedback.dataset.error = String(Boolean(message?.invalid));
  if (message?.invalid) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');

  const pending = pendingSpendingTargets.has(range);
  document.getElementById('spendingTargetSave').disabled = pending;
  const remove = document.getElementById('spendingTargetRemove');
  remove.disabled = pending;
  remove.hidden = target === null;

  document.getElementById('spendingTargetActual').textContent = `${formatMoney(spendingTrendTotal)} spent`;
  const group = document.getElementById('spendingTargetProgressGroup');
  group.hidden = target === null;
  if (group.hidden) return;

  const displayUnit = state.currency === 'LBP' ? 1 / LBP_RATE : 0.01;
  const difference = spendingTrendTotal - target;
  const overTarget = difference >= displayUnit / 2;
  const remaining = overTarget
    ? `${formatMoney(difference)} over target`
    : `${formatMoney(Math.max(0, -difference))} remaining`;
  const percent = Math.round((spendingTrendTotal / target) * 100);
  group.dataset.overTarget = String(overTarget);
  const summary = document.getElementById('spendingTargetSummary');
  const summaryText = `${formatMoney(target)} target · ${remaining}`;
  if (summary.textContent !== summaryText) summary.textContent = summaryText;
  document.getElementById('spendingTargetProgress').value = Math.min(percent, 100);
}

async function updateSpendingTarget(remove = false) {
  const { range, preference, target } = currentSpendingTarget();
  if (pendingSpendingTargets.has(range)) return;

  const input = document.getElementById('spendingTargetAmount');
  const draft = spendingTargetDrafts.get(range);
  let amount = null;
  if (!remove) {
    if (!draft && target !== null) return;
    const currency = draft?.currency ?? state.currency;
    const text = input.value.trim();
    const validAmount = currency === 'LBP'
      ? /^(?:\d+|\d{1,3}(?:,\d{3})+)$/
      : /^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{0,2})?|\.\d{1,2})$/;
    const entered = validAmount.test(text) ? Number(text.replaceAll(',', '')) : NaN;
    amount = currency === 'LBP' ? entered / LBP_RATE : entered;
    if (!supportedAmount(amount) || amount <= 0) {
      const instruction = currency === 'LBP'
        ? 'Enter a positive amount in whole LBP.'
        : 'Enter a positive USD amount with up to two decimal places.';
      spendingTargetMessages.set(range, { text: instruction, invalid: true });
      renderSpendingTarget();
      input.focus();
      return;
    }
  }

  pendingSpendingTargets.add(range);
  spendingTargetMessages.delete(range);
  renderSpendingTarget();
  const saved = await saveSettings(preference ? { [preference]: amount } : preferences => {
    const customSpendingTargets = { ...preferences.customSpendingTargets };
    if (remove) delete customSpendingTargets[range];
    else customSpendingTargets[range] = amount;
    return { customSpendingTargets };
  });
  pendingSpendingTargets.delete(range);
  if (saved && spendingTargetDrafts.get(range) === draft) {
    spendingTargetDrafts.delete(range);
    spendingTargetMessages.set(range, { text: remove ? 'Target removed.' : 'Target saved.' });
  }
  renderSpendingTarget();
}

function setupTrendRangeControls() {
  const editor = document.getElementById('trend-range-editor');
  const buttons = document.querySelectorAll('.seg-btn[data-chart]');
  const customButton = Array.from(buttons).find(button => button.dataset.chart === 'custom');
  const mode = document.getElementById('trend-range-mode');
  const count = document.getElementById('trend-range-count');
  const unit = document.getElementById('trend-range-unit');
  const start = document.getElementById('trend-range-start');
  const end = document.getElementById('trend-range-end');
  const error = document.getElementById('trend-range-error');
  const rolling = document.getElementById('trend-range-rolling');
  const exact = document.getElementById('trend-range-exact');

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  function showMode() {
    exact.hidden = mode.value !== 'exact';
    rolling.hidden = mode.value === 'exact';
    showError('');
  }

  function toggleEditor(open) {
    if (!editor) return;
    editor.hidden = !open;
    customButton.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const today = getTodayISO();
    const saved = state.customTrendRange;
    mode.value = saved?.unit === 'dates' ? 'exact' : 'rolling';
    count.value = saved?.count ?? 10;
    unit.value = saved?.unit === 'months' ? 'months' : 'days';
    start.value = saved?.start ?? today;
    end.value = saved?.end ?? today;
    showMode();
    mode.focus();
  }

  buttons.forEach(button => {
    button.addEventListener('click', () => {
      haptic();
      const chartRange = button.dataset.chart;
      if (chartRange === 'custom') {
        toggleEditor(editor.hidden);
        return;
      }
      toggleEditor(false);
      if (chartRange !== state.chartRange) return saveSettings({ chartRange });
    });
  });

  mode?.addEventListener('change', showMode);
  editor?.addEventListener('input', () => showError(''));
  editor?.addEventListener('submit', event => {
    event.preventDefault();
    const isExact = mode.value === 'exact';
    const range = readCustomTrendRange(isExact
      ? { unit: 'dates', start: start.value, end: end.value }
      : { unit: unit.value, count: Number(count.value) });
    if (!range || spendingTrendBounds('custom', range, getTodayISO()).start < FIRST_TREND_DAY) {
      const message = isExact
        ? 'Enter both dates with the start on or before the end.'
        : 'Enter a positive whole number that fits in the calendar.';
      showError(message);
      (isExact && validRecordDate(start.value) ? end : isExact ? start : count).focus();
      return;
    }
    toggleEditor(false);
    customButton.focus();
    return saveSettings({ chartRange: 'custom', customTrendRange: range });
  });
  document.getElementById('trend-range-cancel')?.addEventListener('click', () => {
    toggleEditor(false);
    customButton.focus();
  });
}

// Chart 1: Daily Spending Trend
function renderDailyChart() {
  const today = getTodayISO();
  const bounds = spendingTrendBounds(state.chartRange, state.customTrendRange, today);
  if (bounds.start < FIRST_TREND_DAY) bounds.start = FIRST_TREND_DAY;
  const { labels, dateLabels, dataPoints, bucketDays } = spendingTrendData(bounds, state.transactions, state.chartRange);
  const subtitle = document.getElementById('dailyTrendSubtitle');
  if (subtitle) {
    subtitle.textContent = { week: 'Daily expenses over the last 14 days', month: 'Daily expenses this month' }[state.chartRange] ?? '';
  }
  const summary = document.getElementById('trend-range-summary');
  if (summary && state.chartRange === 'custom') {
    const { start, end } = bounds;
    const granularity = bucketDays === 1 ? 'Daily totals' : `${bucketDays}-day totals`;
    const range = state.customTrendRange;
    const period = range?.count ? `Last ${range.count} ${range.count === 1 ? range.unit.slice(0, -1) : range.unit} · ` : '';
    summary.textContent = `${period}${formatTrendDates(start, end)} · ${granularity}`;
  }
  if (summary) summary.hidden = state.chartRange !== 'custom';
  document.querySelectorAll('.seg-btn[data-chart]').forEach(button => {
    const active = button.dataset.chart === state.chartRange;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });

  spendingTrendTotal = dataPoints.reduce((total, amount) => total + amount, 0);
  renderSpendingTarget();
  const canvas = document.getElementById('dailySpendingChart');
  if (!canvas || typeof Chart !== 'function') return;
  const ctx = canvas.getContext('2d');

  if (dailyChart) dailyChart.destroy();

  dailyChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: labels,
      datasets: [{
        data: dataPoints,
        backgroundColor: '#a69cff',
        borderRadius: 4,
        barThickness: state.chartRange === 'month' ? 6 : state.chartRange === 'week' ? 12 : 16
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#141414',
          titleColor: '#a6a6a6',
          bodyColor: '#ffffff',
          borderColor: 'rgba(255, 255, 255, 0.1)',
          borderWidth: 0.5,
          callbacks: {
            title: items => dateLabels[items[0].dataIndex],
            label: (c) => `Spent: ${formatMoney(c.raw)}`
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#a6a6a6', font: { size: 10 } } },
        y: {
          grid: { color: 'rgba(255, 255, 255, 0.05)' },
          ticks: {
            color: '#a6a6a6',
            font: { size: 10 },
            callback: (v) => formatMoney(v)
          }
        }
      }
    }
  });
}

// Chart 2: Category Donut & List
function renderCategoryDonut() {
  const canvas = document.getElementById('categoryDonutChart');

  const active = getCategoryTotals();
  const total = active.reduce((s, item) => s + item[1].total, 0);

  if (categoryChart) categoryChart.destroy();

  categoryChart = canvas && typeof Chart === 'function' ? new Chart(canvas, {
    type: 'doughnut',
    data: {
      labels: active.length ? active.map(i => i[0]) : ['No Data'],
      datasets: [{
        data: active.length ? active.map(i => i[1].total) : [1],
        backgroundColor: active.length ? active.map(i => i[1].color) : ['#2c3a5f'],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '75%',
      plugins: {
        legend: { display: false },
        tooltip: {
          enabled: active.length > 0,
          backgroundColor: '#141414',
          callbacks: {
            label: (c) => `${c.label}: ${formatMoney(c.raw)}`
          }
        }
      }
    }
  }) : null;

  const listEl = document.getElementById('categoryBarsList');
  if (!listEl) return;

  if (active.length === 0) {
    listEl.innerHTML = `<div style="text-align: center; color: #a6a6a6; font-size: 0.8rem; padding: 0.75rem;">No spending recorded yet.</div>`;
    return;
  }

  listEl.innerHTML = active.slice(0, 4).map(([name, item]) => {
    const pct = total > 0 ? Math.round((item.total / total) * 100) : 0;
    return `
      <div class="cat-row">
        <div class="cat-row-left">
          <span class="cat-color-dot" style="background: ${item.color};" aria-hidden="true"></span>
          <span>${escapeHTML(name)}</span>
        </div>
        <div class="cat-row-values">
          <span>${formatMoney(item.total)}</span>
          <span class="cat-row-share">${pct}%</span>
        </div>
      </div>
    `;
  }).join('');
}

// Today's Activity Stream on Dashboard
function renderTodayList() {
  const container = document.getElementById('todayActivityList');
  if (!container) return;

  const today = getTodayISO();
  const todayTxs = state.transactions.filter(tx => tx.date === today);

  if (todayTxs.length === 0) {
    container.innerHTML = `
      <div class="overview-empty-message">
        Nothing logged today. Add an expense or income to get started.
      </div>
    `;
    return;
  }

  container.innerHTML = todayTxs.slice(0, 5).map(tx => renderTxRowHTML(tx)).join('');
}

// Transaction History
const historyPageSize = 50;
let historyLimit = historyPageSize;
const historyMonthFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC', month: 'long', year: 'numeric'
});
const historyDayFormats = {
  month: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }),
  all: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
};

function getHistoryMonths(period) {
  const months = new Set([getCurrentMonthISO()]);
  if (period !== 'all') months.add(period);
  for (const tx of state.transactions) {
    if (validRecordDate(tx.date)) months.add(tx.date.slice(0, 7));
  }
  return [...months].sort();
}

function stepHistoryMonth(offset) {
  const period = state.historyPeriod ?? getCurrentMonthISO();
  if (period === 'all') return;
  const months = getHistoryMonths(period);
  if (offset < 0 ? period <= months[0] : period >= months.at(-1)) return;
  const month = new Date(period + '-01T00:00:00');
  month.setMonth(month.getMonth() + offset);
  state.historyPeriod = getTodayISO(month).slice(0, 7);
  resetHistoryResults();
}

function resetHistoryResults() {
  historyLimit = historyPageSize;
  renderDailyGroupedList();
}

function showOlderHistory() {
  const firstOlderIndex = historyLimit;
  historyLimit += historyPageSize;
  renderDailyGroupedList(firstOlderIndex);
  const firstOlderRow = document.getElementById('dailyGroupedContainer')?.querySelectorAll('.ios-list-row')[firstOlderIndex];
  firstOlderRow?.focus();
}

function renderHistoryControls(period, transactions) {
  const select = document.getElementById('historyPeriod');
  if (!select) return;
  const months = getHistoryMonths(period);
  document.getElementById('historyPrevious').disabled = period === 'all' || period <= months[0];
  document.getElementById('historyNext').disabled = period === 'all' || period >= months.at(-1);
  const options = [
    '<option value="all">All time</option>',
    ...months.reverse().map(month => {
      const label = historyMonthFormat.format(new Date(month + '-01T00:00:00Z'));
      return `<option value="${month}">${label}</option>`;
    })
  ].join('');
  if (select.innerHTML !== options) select.innerHTML = options;
  select.value = period;

  let expenses = 0;
  let income = 0;
  for (const tx of transactions) {
    if (tx.type === 'expense') expenses += Number(tx.amount) || 0;
    if (tx.type === 'income') income += Number(tx.amount) || 0;
  }
  document.getElementById('historyExpenses').textContent = formatMoney(expenses);
  document.getElementById('historyIncome').textContent = formatMoney(income);
  document.getElementById('historyNet').textContent = formatMoney(income - expenses);
}

function renderDailyGroupedList(firstVisibleIndex = 0) {
  const container = document.getElementById('dailyGroupedContainer');
  const emptyState = document.getElementById('dailyEmptyState');
  if (!container) return;

  const period = state.historyPeriod ?? getCurrentMonthISO();
  const allTime = period === 'all';
  const transactions = allTime
    ? state.transactions
    : state.transactions.filter(tx => validRecordDate(tx.date) && tx.date.startsWith(period + '-'));
  if (firstVisibleIndex === 0) renderHistoryControls(period, transactions);

  const query = (document.getElementById('dailySearchInput')?.value || '').toLowerCase().trim();
  const typeFilter = document.querySelector('.seg-btn.active[data-type-filter]')?.dataset.typeFilter || 'all';

  const filtered = transactions.filter(tx => {
    if (typeFilter !== 'all' && tx.type !== typeFilter) return false;
    if (query) {
      const matchNote = (tx.note || '').toLowerCase().includes(query);
      const matchCat = (tx.category || '').toLowerCase().includes(query);
      if (matchNote || matchCat) return true;
      const matchRawAmount = [tx.amount, tx.inputAmount].some(amount => String(amount ?? '').toLowerCase().includes(query));
      if (matchRawAmount) return true;
      return /^[\d.,\s$lna∞-]+$/.test(query) && formatMoney(tx.amount).toLowerCase().includes(query);
    }
    return true;
  });

  const showMore = document.getElementById('historyShowMore');
  if (showMore) showMore.hidden = filtered.length <= historyLimit;

  if (filtered.length === 0) {
    container.innerHTML = '';
    if (emptyState) {
      emptyState.style.display = 'block';
      const hasRecords = transactions.length > 0;
      emptyState.querySelector('h3').textContent = hasRecords
        ? 'No matching transactions'
        : allTime ? 'No transactions recorded' : 'No transactions this month';
      emptyState.querySelector('p').textContent = hasRecords
        ? 'Try another search or filter.'
        : allTime ? 'Add an expense or income to get started.' : 'Choose another month or add a transaction.';
    }
    if (window.lucide) lucide.createIcons();
    return;
  }

  if (emptyState) emptyState.style.display = 'none';

  // Group by Date
  const groups = Object.create(null);
  filtered.forEach(tx => {
    const d = validRecordDate(tx.date) ? tx.date : '';
    if (!groups[d]) groups[d] = [];
    groups[d].push(tx);
  });

  const sortedDates = Object.keys(groups).sort().reverse();
  const today = getTodayISO();
  const previousDay = new Date();
  previousDay.setDate(previousDay.getDate() - 1);
  const yesterday = getTodayISO(previousDay);

  const newGroups = [];
  let groupStart = 0;
  for (const dateStr of sortedDates) {
    const dayTxs = groups[dateStr];
    const groupEnd = groupStart + dayTxs.length;
    const start = Math.max(firstVisibleIndex - groupStart, 0);
    const end = Math.min(historyLimit - groupStart, dayTxs.length);
    groupStart = groupEnd;
    if (start >= end) continue;

    const rows = dayTxs.slice(start, end).map(renderTxRowHTML).join('');
    if (start > 0) {
      // The first new rows can continue the date at the end of the previous batch.
      container.lastElementChild.lastElementChild.insertAdjacentHTML('beforeend', rows);
      continue;
    }

    let expenses = 0;
    let income = 0;
    let hasExpenses = false;
    let hasIncome = false;
    for (const tx of dayTxs) {
      if (tx.type === 'expense') {
        expenses += Number(tx.amount) || 0;
        hasExpenses = true;
      }
      if (tx.type === 'income') {
        income += Number(tx.amount) || 0;
        hasIncome = true;
      }
    }
    const total = hasIncome && hasExpenses ? `Net ${formatMoney(income - expenses)}`
      : hasIncome ? `Income ${formatMoney(income)}`
        : `Spent ${formatMoney(expenses)}`;

    let friendly;
    if (!dateStr) friendly = 'Unknown date';
    else if (!allTime && dateStr === today) friendly = 'Today';
    else if (!allTime && dateStr === yesterday) friendly = 'Yesterday';
    else {
      friendly = historyDayFormats[allTime ? 'all' : 'month'].format(new Date(dateStr + 'T00:00:00Z'));
    }

    newGroups.push(`
      <div class="ios-grouped-section">
        <div class="grouped-header-row">
          <span class="grouped-title">${escapeHTML(friendly)}</span>
          <span class="ios-caption" style="color: #ffffff; font-weight: 700;">${total}</span>
        </div>
        <div class="ios-grouped-list">
          ${rows}
        </div>
      </div>
    `);
    if (groupEnd >= historyLimit) break;
  }
  if (firstVisibleIndex === 0) container.innerHTML = newGroups.join('');
  else if (newGroups.length) container.insertAdjacentHTML('beforeend', newGroups.join(''));
  if (window.lucide) lucide.createIcons();
}

function renderTxRowHTML(tx) {
  const isExp = tx.type === 'expense';
  const catObj = isExp ? findCategory(tx.category || 'Other') || UNKNOWN_CATEGORY : INCOME_CATEGORY;
  const id = escapeHTML(tx.id);
  const category = catObj.name || tx.category || (isExp ? 'Other' : 'Income');
  const title = tx.note?.trim() || category;
  const mainDisplay = formatMoney(tx.amount);
  const subDisplay = `≈ ${formatMoney(tx.amount, state.currency === 'LBP' ? 'USD' : 'LBP')}`;
  const payment = tx.paymentMethod || 'Cash';
  const metadata = title === category ? payment : `${category} · ${payment}`;

  return `
    <button type="button" class="ios-list-row" data-action="edit" data-id="${id}" aria-label="${escapeHTML(`Edit ${isExp ? 'expense' : 'income'}: ${title}, ${mainDisplay}`)}">
      <span class="row-left">
        <span class="row-icon-circle category-icon" style="--category-color: ${catObj.color};" aria-hidden="true">
          <i data-lucide="${catObj.icon}"></i>
        </span>
        <span class="row-text">
          <span class="row-title">${escapeHTML(title)}</span>
          <span class="row-meta">${escapeHTML(metadata)}</span>
        </span>
      </span>
      <span class="row-right">
        <span class="row-amount ${isExp ? 'expense' : 'income'}">
          ${isExp ? '−' : '+'}${mainDisplay}
        </span>
        <span class="row-meta row-conversion">${subDisplay}</span>
      </span>
    </button>
  `;
}

// Funds View
const fundsHistoryPageSize = 10;
let fundsHistoryLimit = fundsHistoryPageSize;

function renderFundsView() {
  const total = calculateRealTimeBalance();
  const symbol = CURRENCIES[state.currency]?.symbol || '$';
  const prefix = document.getElementById('fundsCurrencyPrefix');
  if (prefix) prefix.textContent = symbol;
  const totalEl = document.getElementById('fundsExactTotal');
  if (totalEl) {
    totalEl.textContent = formatMoney(total).replace(symbol, '');
  }

  const totalLBP = document.getElementById('fundsExactTotalLBP');
  if (totalLBP) {
    totalLBP.textContent = `≈ ${formatMoney(total, state.currency === 'LBP' ? 'USD' : 'LBP')} (89,000/$)`;
  }

  const statusEl = document.getElementById('fundsLastUpdated');
  if (statusEl) {
    statusEl.textContent = `Base Funds: ${formatMoney(state.baseBalance)}`;
  }

  const list = document.getElementById('fundsAdjustmentList');
  if (!list) return;
  const showOlder = document.getElementById('btnShowOlderFunds');
  if (showOlder) showOlder.hidden = state.adjustments.length <= fundsHistoryLimit;

  if (state.adjustments.length === 0) {
    list.innerHTML = `<div style="text-align: center; color: #a6a6a6; font-size: 0.82rem; padding: 1.25rem;">No manual adjustments or inflows yet.</div>`;
    return;
  }

  list.innerHTML = state.adjustments.slice(0, fundsHistoryLimit).map(item => `
    <div class="ios-list-row">
      <div class="row-left">
        <div class="row-icon-circle" style="color: var(${item.isCalibration ? '--ios-blue' : '--income'});">
          <i data-lucide="${item.isCalibration ? 'wallet' : 'arrow-down-left'}"></i>
        </div>
        <div class="row-text">
          <span class="row-title">${escapeHTML(item.source || 'Funds Update')}</span>
          <span class="row-meta">${escapeHTML(item.date)} • ${item.isCalibration ? 'Exact balance set' : escapeHTML(item.account || 'Vault')}</span>
        </div>
      </div>
      <div class="row-right">
        <span class="row-amount ${item.isCalibration ? '' : item.amount < 0 ? 'expense' : 'income'}">${!item.isCalibration && item.amount > 0 ? '+' : ''}${formatMoney(item.amount)}</span>
      </div>
    </div>
  `).join('');
}

// Analytics View
function getCategoryTotals() {
  const totals = new Map();
  for (const tx of state.transactions) {
    if (tx.type !== 'expense') continue;
    const name = tx.category || 'Other';
    const category = findCategory(name);
    const label = category?.name || name;
    if (!totals.has(label)) {
      const { icon, color } = category || UNKNOWN_CATEGORY;
      totals.set(label, { total: 0, count: 0, icon, color });
    }
    const subtotal = totals.get(label);
    subtotal.total += Number(tx.amount) || 0;
    subtotal.count++;
  }
  return [...totals].filter(([, item]) => item.total > 0).sort((a, b) => b[1].total - a[1].total);
}

function renderAnalyticsView() {
  renderDayOfWeekChart();
  renderPaymentMethodChart();

  const list = document.getElementById('analyticsCategoryList');
  if (!list) return;

  const sorted = getCategoryTotals();

  if (sorted.length === 0) {
    list.innerHTML = `<div style="text-align: center; color: #a6a6a6; font-size: 0.82rem; padding: 1.25rem;">No historical data available yet.</div>`;
    return;
  }

  list.innerHTML = sorted.map(([name, item]) => `
    <div class="ios-list-row">
      <div class="row-left">
        <div class="row-icon-circle category-icon" style="--category-color: ${item.color};" aria-hidden="true"><i data-lucide="${item.icon}"></i></div>
        <div class="row-text">
          <span class="row-title">${escapeHTML(name)}</span>
          <span class="row-meta">${item.count} transaction${item.count === 1 ? '' : 's'}</span>
        </div>
      </div>
      <div class="row-right">
        <span class="row-amount">${formatMoney(item.total)}</span>
      </div>
    </div>
  `).join('');
}

function renderDayOfWeekChart() {
  const canvas = document.getElementById('dayOfWeekChart');
  if (!canvas || typeof Chart !== 'function') return;
  const ctx = canvas.getContext('2d');

  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const totals = [0, 0, 0, 0, 0, 0, 0];

  state.transactions.forEach(tx => {
    if (tx.type === 'expense' && tx.date) {
      const dayIdx = new Date(tx.date + 'T00:00:00').getDay();
      if (Number.isInteger(dayIdx)) totals[dayIdx] += Number(tx.amount) || 0;
    }
  });

  if (dayOfWeekChart) dayOfWeekChart.destroy();

  dayOfWeekChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: days,
      datasets: [{
        data: totals,
        backgroundColor: '#83b8ff',
        borderRadius: 4,
        barThickness: 16
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#141414',
          callbacks: { label: (c) => `Total: ${formatMoney(c.raw)}` }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#a6a6a6' } },
        y: {
          grid: { color: 'rgba(255, 255, 255, 0.05)' },
          ticks: {
            color: '#a6a6a6',
            callback: (v) => formatMoney(v)
          }
        }
      }
    }
  });
}

function renderPaymentMethodChart() {
  const canvas = document.getElementById('paymentMethodChart');
  if (!canvas || typeof Chart !== 'function') return;
  const ctx = canvas.getContext('2d');

  const methods = Object.assign(Object.create(null), { 'Cash': 0, 'Card': 0, 'Bank Transfer': 0, 'Digital Wallet': 0 });
  state.transactions.forEach(tx => {
    if (tx.type === 'expense') {
      const pm = tx.paymentMethod || 'Cash';
      methods[pm] = (methods[pm] || 0) + (Number(tx.amount) || 0);
    }
  });

  const labels = Object.keys(methods).filter(k => methods[k] > 0);
  const data = labels.map(k => methods[k]);
  const colors = ['#a7b3ff', '#82cce7', '#f7b699', '#d3aafa'];

  if (paymentChart) paymentChart.destroy();

  paymentChart = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: labels.length ? labels : ['No Data'],
      datasets: [{
        data: data.length ? data : [1],
        backgroundColor: data.length ? data.map((_, index) => colors[index % colors.length]) : ['#2c3a5f'],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '70%',
      plugins: {
        tooltip: {
          enabled: data.length > 0,
          callbacks: { label: (c) => `${c.label}: ${formatMoney(c.raw)}` }
        },
        legend: {
          position: 'right',
          labels: { color: '#a6a6a6', font: { size: 11 } }
        }
      }
    }
  });
}

function updateCategoryChips() {
  const container = document.getElementById('sheetCategoryPicker');
  if (!container) return;

  const currentSelected = document.getElementById('sheetSelectedCategory')?.value || CATEGORIES[0].name;
  const canonical = findCategory(currentSelected);
  const selectedName = canonical?.name || currentSelected;
  const choices = canonical ? CATEGORIES : [...CATEGORIES, { ...UNKNOWN_CATEGORY, name: selectedName }];
  const summary = document.getElementById('sheetCategorySummary');
  if (summary) summary.textContent = selectedName;

  container.innerHTML = choices.map((cat) => `
    <button type="button" class="category-chip ${cat.name === selectedName ? 'selected' : ''}" data-cat="${escapeHTML(cat.name)}" aria-pressed="${cat.name === selectedName}" style="--category-color: ${cat.color};">
      <i data-lucide="${cat.icon}" aria-hidden="true"></i>
      <span>${escapeHTML(cat.name)}</span>
    </button>
  `).join('');

  if (window.lucide) {
    lucide.createIcons();
  }

  if (!container._hasClickAttached) {
    container.addEventListener('click', (e) => {
      const chip = e.target.closest('.category-chip');
      if (!chip) return;
      container.querySelectorAll('.category-chip').forEach(c => {
        c.classList.toggle('selected', c === chip);
        c.setAttribute('aria-pressed', String(c === chip));
      });
      const input = document.getElementById('sheetSelectedCategory');
      if (input) input.value = chip.dataset.cat;
      const details = document.getElementById('sheetCategorySection');
      if (details) details.open = false;
      if (summary) {
        summary.textContent = chip.dataset.cat;
        summary.parentElement?.focus();
      }
      haptic();
    });
    container._hasClickAttached = true;
  }
}

// ============================================================================
// EVENT LISTENERS & GESTURES
// ============================================================================
function setupEventListeners() {
  window.setInterval(renderActiveView, 60_000);
  window.addEventListener('focus', renderActiveView);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) renderActiveView();
  });

  // Tab Bar Switching
  document.querySelectorAll('.tab-item:not(.center-add-tab)').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      switchTab(target);
      haptic();
    });
  });

  setupTrendRangeControls();

  // Currency select
  document.getElementById('currencySelect')?.addEventListener('change', async (e) => {
    if (!Object.hasOwn(CURRENCIES, e.target.value)) return;
    await saveSettings({ currency: e.target.value });
    haptic();
  });

  document.getElementById('spendingTargetAmount')?.addEventListener('input', (event) => {
    const { range } = currentSpendingTarget();
    const currency = spendingTargetDrafts.get(range)?.currency ?? state.currency;
    spendingTargetDrafts.set(range, { text: event.target.value, currency });
    spendingTargetMessages.delete(range);
    renderSpendingTarget();
  });
  document.getElementById('spendingTargetForm')?.addEventListener('submit', (event) => {
    event.preventDefault();
    return updateSpendingTarget();
  });
  document.getElementById('spendingTargetRemove')?.addEventListener('click', () => updateSpendingTarget(true));

  document.getElementById('btnShowOlderFunds')?.addEventListener('click', () => {
    const firstOlderIndex = fundsHistoryLimit;
    fundsHistoryLimit += fundsHistoryPageSize;
    dirtyViews.add('funds');
    renderActiveView();
    const firstOlderRow = document.getElementById('fundsAdjustmentList')?.children[firstOlderIndex];
    if (firstOlderRow) {
      firstOlderRow.tabIndex = -1;
      firstOlderRow.focus();
    }
  });

  // Open Log Modal (Bottom Sheet)
  document.getElementById('btnDesktopAdd')?.addEventListener('click', openSheet);
  document.getElementById('btnMobileAdd')?.addEventListener('click', openSheet);
  document.getElementById('btnCloseSheet')?.addEventListener('click', closeSheet);
  document.getElementById('btnDeleteFromSheet')?.addEventListener('click', async () => {
    const id = document.getElementById('sheetEditingTxId')?.value;
    if (!id || pendingVaultActions.has('sheet')) return;
    if (confirm('Delete this transaction?') && await deleteTransaction(id)) closeSheet();
  });

  // Close when clicking modal backdrop
  document.querySelectorAll('.ios-modal-backdrop').forEach(modal => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal(modal);
    });
  });

  // Keyboard Shortcuts: N for new transaction, Esc to close
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    const modal = document.querySelector('.ios-modal-backdrop.open');
    if (modal) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal(modal);
      } else if (e.key === 'Tab') {
        const controls = [...modal.querySelectorAll('button, input, select, textarea, a[href], summary, [tabindex="0"]')]
          .filter(control => !control.disabled && control.tabIndex >= 0 && control.getClientRects().length > 0);
        const first = controls[0];
        const last = controls.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
      return;
    }
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.key !== 'n') return;
    if (e.target.closest?.('input, select, textarea, [contenteditable]:not([contenteditable="false"]), button, a')) return;
    e.preventDefault();
    openSheet();
  });

  // Sheet Segmented Toggle (Expense vs Income)
  document.getElementById('btnSheetExpense')?.addEventListener('click', () => setSheetTxType('expense'));
  document.getElementById('btnSheetIncome')?.addEventListener('click', () => setSheetTxType('income'));

  // Quick Tags
  document.getElementById('sheetQuickTags')?.addEventListener('click', (e) => {
    const tagBtn = e.target.closest('.apple-tag');
    if (!tagBtn) return;
    const tag = tagBtn.dataset.tag;
    const noteInput = document.getElementById('sheetNote');
    if (noteInput) noteInput.value = tag;

    if (tag.includes('Coffee') || tag.includes('Lunch') || tag.includes('Dinner')) {
      selectCategoryChip('Food & Dining');
    } else if (tag.includes('Groceries')) {
      selectCategoryChip('Groceries');
    } else if (tag.includes('Fuel') || tag.includes('Uber')) {
      selectCategoryChip('Transport & Fuel');
    } else if (tag.includes('Subscription')) {
      selectCategoryChip('Bills & Utilities');
    }
    document.getElementById('sheetQuickTags').open = false;
    noteInput?.focus();
    haptic();
  });
  document.getElementById('sheetDate')?.addEventListener('change', updateSheetDetailsSummary);
  document.getElementById('sheetPaymentMethod')?.addEventListener('change', updateSheetDetailsSummary);

  // Currency Toggle in Transaction Sheet
  const btnCurrUSD = document.getElementById('btnSheetCurrUSD');
  const btnCurrLBP = document.getElementById('btnSheetCurrLBP');
  const sheetAmtInput = document.getElementById('sheetAmount');

  btnCurrUSD?.addEventListener('click', () => {
    setSheetCurrency('USD');
    haptic();
  });

  btnCurrLBP?.addEventListener('click', () => {
    setSheetCurrency('LBP_K');
    haptic();
  });

  sheetAmtInput?.addEventListener('input', updateSheetConversionHint);

  // Submit Transaction
  document.getElementById('sheetTxForm')?.addEventListener('submit', handleTxSubmit);

  // Set Exact Money Form (In Funds view)
  const exactMoneyForm = document.getElementById('exactMoneyForm');
  if (exactMoneyForm) {
    exactMoneyForm.addEventListener('submit', (event) => {
      event.preventDefault();
      handleExactMoneySubmit();
    });
  } else {
    document.getElementById('btnSubmitExactMoney')?.addEventListener('click', handleExactMoneySubmit);
  }
  document.getElementById('btnQuickSetBalance')?.addEventListener('click', () => {
    switchTab('funds');
    document.getElementById('inputExactMoney')?.focus();
    haptic();
  });

  // Inflow / Income Form Submit
  document.getElementById('inflowForm')?.addEventListener('submit', handleInflowSubmit);

  // History period and filters
  document.getElementById('historyPeriod')?.addEventListener('change', e => {
    state.historyPeriod = e.currentTarget.value;
    resetHistoryResults();
  });
  document.getElementById('historyPrevious')?.addEventListener('click', () => stepHistoryMonth(-1));
  document.getElementById('historyNext')?.addEventListener('click', () => stepHistoryMonth(1));
  document.getElementById('historyShowMore')?.addEventListener('click', showOlderHistory);

  const searchInput = document.getElementById('dailySearchInput');
  const clearBtn = document.getElementById('btnClearDailySearch');
  searchInput?.addEventListener('input', () => {
    if (clearBtn) clearBtn.style.display = searchInput.value ? 'block' : 'none';
    resetHistoryResults();
  });
  clearBtn?.addEventListener('click', () => {
    searchInput.value = '';
    clearBtn.style.display = 'none';
    resetHistoryResults();
    searchInput.focus();
  });

  const historyTypeButtons = document.querySelectorAll('.seg-btn[data-type-filter]');
  const setHistoryType = type => {
    historyTypeButtons.forEach(btn => {
      const active = btn.dataset.typeFilter === type;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  };
  historyTypeButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      setHistoryType(btn.dataset.typeFilter);
      resetHistoryResults();
      haptic();
    });
  });

  // See All button on dashboard
  document.getElementById('btnViewAllDaily')?.addEventListener('click', () => {
    state.historyPeriod = null;
    historyLimit = historyPageSize;
    if (searchInput) searchInput.value = '';
    if (clearBtn) clearBtn.style.display = 'none';
    setHistoryType('all');
    dirtyViews.add('daily');
    switchTab('daily');
  });

  // Adjust Daily Budget
  document.getElementById('btnAdjustDailyTarget')?.addEventListener('click', () => {
    openModal('settingsModal', 'settingDailyTarget');
  });

  // Reminder Modals & Permissions
  document.getElementById('btnOpenReminderSettings')?.addEventListener('click', openReminderSettings);
  document.getElementById('btnCloseReminderModal')?.addEventListener('click', () => {
    closeModal(document.getElementById('reminderModal'));
  });
  document.getElementById('btnEnableNotifications')?.addEventListener('click', openReminderSettings);
  document.getElementById('btnDismissBanner')?.addEventListener('click', () => {
    reminderBannerDismissed = true;
    checkNotificationStatus();
    document.getElementById('btnOpenReminderSettings')?.focus();
  });

  document.getElementById('btnDismissInAppReminder')?.addEventListener('click', () => {
    document.getElementById('reminderInApp').hidden = true;
    document.getElementById('btnOpenReminderSettings')?.focus();
  });
  document.getElementById('reminderTimeInput')?.addEventListener('input', updateReminderAlarmTimes);
  document.getElementById('reminderTime2Input')?.addEventListener('input', updateReminderAlarmTimes);

  document.getElementById('btnSendTestNotification')?.addEventListener('click', sendTestNotification);
  document.getElementById('btnSaveReminderSettings')?.addEventListener('click', saveReminderSettings);

  // Settings Modal
  document.getElementById('btnOpenSettingsModal')?.addEventListener('click', () => {
    openModal('settingsModal', 'btnCloseSettingsModal');
    haptic();
  });
  document.getElementById('btnCloseSettingsModal')?.addEventListener('click', () => {
    closeModal(document.getElementById('settingsModal'));
  });

  document.getElementById('settingDailyTarget')?.addEventListener('change', async (e) => {
    const val = e.target.valueAsNumber;
    if (Number.isFinite(val) && val > 0 && e.target.checkValidity()) {
      await saveSettings({ dailyBudget: val });
    }
    e.target.value = state.dailyBudget;
  });

  document.addEventListener('click', (e) => {
    const row = e.target.closest('button.ios-list-row[data-action="edit"]');
    if (row) openEditTx(row.dataset.id);
  });

  // Export JSON & CSV
  document.getElementById('btnExportJSON')?.addEventListener('click', () => prepareVaultExport('json'));
  document.getElementById('btnExportCSV')?.addEventListener('click', () => prepareVaultExport('csv'));
  document.getElementById('exportShare')?.addEventListener('click', shareVaultExport);
  document.getElementById('exportCopy')?.addEventListener('click', copyVaultExport);
  document.getElementById('importFileInput')?.addEventListener('change', importDataJSON);
  document.getElementById('btnResetAll')?.addEventListener('click', wipeAllData);
}

// ============================================================================
// TRANSACTION OPERATIONS (WRITING TO INDEXEDDB)
// ============================================================================
let transactionBeingEdited;
let transactionSheetVersion = 0;

function rememberTransactionBeingEdited(transaction) {
  transactionBeingEdited = transaction;
  transactionSheetVersion += 1;
}

function storedTransactionMatches(expected, actual) {
  return actual && expected && JSON.stringify(expected) === JSON.stringify(actual);
}

function staleTransaction() {
  const error = new Error('This transaction changed in another tab. Close and reopen it before making changes.');
  error.name = 'TransactionConflict';
  return error;
}

function newRecordId(prefix) {
  return prefix + (globalThis.crypto.randomUUID?.() || Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join(''));
}

function amountInUSD(amount, currency) {
  return currency === 'LBP_K' ? amount / (LBP_RATE / 1000) : amount;
}

function savedInputAmount(record) {
  const rate = record.inputCurrency === 'LBP_K' ? LBP_RATE / 1000 : 1;
  const canonicalInput = record.amount * rate;
  const storedInput = record.inputAmount;
  // Older records used a different multiplication order for LBP conversion.
  if (Number.isFinite(storedInput) &&
      Math.abs(storedInput - canonicalInput) <= Math.abs(canonicalInput) * Number.EPSILON * 4) {
    return storedInput;
  }
  return canonicalInput;
}

function supportedAmount(amount) {
  return Number.isFinite(amount) && Number.isFinite(amount * LBP_RATE);
}

function fundsSource(note, currency, amount) {
  return note + (currency === 'LBP_K' ? ' (' + amount + 'k L.L)' : ' ($' + amount + ')');
}

function linkedInflow(transaction, balances) {
  const linked = balances.find(balance => balance.transactionId === transaction.id);
  if (linked || transaction.type !== 'income' || !transaction.timestamp) return linked;
  const matches = balances.filter(balance => {
    if (balance.transactionId || balance.isCalibration || balance.date !== transaction.date ||
        balance.amount !== transaction.amount || Math.abs(balance.timestamp - transaction.timestamp) > 10) return false;
    const note = transaction.note || '';
    return balance.source === note ||
      balance.source === fundsSource(note, transaction.inputCurrency, transaction.inputAmount);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function writeTransactionChange(id, expected, replacement) {
  return idbTransaction(['transactions', 'balances'], 'readwrite', (tx, finish, abort) => {
    const transactions = tx.objectStore('transactions');
    const balances = tx.objectStore('balances');
    readRequests([transactions.get(id), balances.getAll()], (current, history) => {
      if (!storedTransactionMatches(expected, current)) throw staleTransaction();
      const inflow = linkedInflow(current, history);

      if (replacement) transactions.put({ ...current, ...replacement });
      else transactions.delete(id);

      if (inflow && replacement?.type === 'income') {
        balances.put({
          ...inflow,
          transactionId: id,
          date: replacement.date,
          amount: replacement.amount,
          inputCurrency: replacement.inputCurrency,
          inputAmount: replacement.inputAmount,
          source: fundsSource(replacement.note, replacement.inputCurrency, replacement.inputAmount),
          account: replacement.paymentMethod === current.paymentMethod ? inflow.account : replacement.paymentMethod
        });
      } else if (inflow) {
        balances.delete(inflow.id);
      }
    }, abort);
  });
}

async function handleTxSubmit(e) {
  e.preventDefault();
  if (pendingVaultActions.has('sheet')) return;
  const sheetVersion = transactionSheetVersion;
  const enteredVal = Number(document.getElementById('sheetAmount')?.value);
  const currMode = document.getElementById('sheetCurrencyInput')?.value === 'LBP_K' ? 'LBP_K' : 'USD';
  const amountUSD = amountInUSD(enteredVal, currMode);
  if (!supportedAmount(amountUSD) || amountUSD <= 0) {
    alert('Enter a valid positive amount.');
    return;
  }

  const type = document.getElementById('sheetTxType')?.value === 'income' ? 'income' : 'expense';
  const date = document.getElementById('sheetDate')?.value || getTodayISO();
  if (!validRecordDate(date)) {
    alert('Enter a valid transaction date.');
    return;
  }
  const category = type === 'income' ? 'Income' : (document.getElementById('sheetSelectedCategory')?.value || 'Other');
  const record = {
    type,
    amount: amountUSD,
    inputCurrency: currMode,
    inputAmount: enteredVal,
    category,
    note: document.getElementById('sheetNote')?.value.trim() || category,
    date,
    paymentMethod: document.getElementById('sheetPaymentMethod')?.value || 'Cash'
  };

  const editingId = document.getElementById('sheetEditingTxId')?.value;
  const expected = transactionBeingEdited?.id === editingId ? transactionBeingEdited :
    state.transactions.find(transaction => transaction.id === editingId);
  if (expected && currMode === (expected.inputCurrency || 'USD') && enteredVal === savedInputAmount(expected)) {
    record.amount = expected.amount;
  }
  const now = new Date();
  const operation = editingId ?
    () => writeTransactionChange(editingId, expected, { ...record, updatedAt: now.toISOString() }) :
    () => idbTransaction(['transactions'], 'readwrite', tx => {
      tx.objectStore('transactions').add({
        ...record,
        id: newRecordId('tx_'),
        time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        timestamp: now.getTime(),
        createdAt: now.toISOString()
      });
    });

  if (await commitVaultChange(operation, 'Vault could not save the transaction. Please try again.', 'sheet')) {
    if (sheetVersion === transactionSheetVersion) closeSheet();
    haptic();
  }
}

async function deleteTransaction(id) {
  const sheetVersion = transactionSheetVersion;
  const expected = transactionBeingEdited?.id === id ? transactionBeingEdited :
    state.transactions.find(transaction => transaction.id === id);
  if (!await commitVaultChange(() => writeTransactionChange(id, expected),
    'Vault could not delete the transaction. Please try again.', 'sheet')) return false;
  haptic();
  return sheetVersion === transactionSheetVersion;
}

async function handleExactMoneySubmit() {
  if (pendingVaultActions.has('calibration')) return;
  const input = document.getElementById('inputExactMoney');
  const enteredValue = input.value;
  const entered = Number(enteredValue);
  const currency = document.getElementById('fundsCalibrateCurr')?.value === 'LBP_K' ? 'LBP_K' : 'USD';
  const note = document.getElementById('inputCalibrateNote');
  const enteredNote = note?.value;
  const targetUSD = amountInUSD(entered, currency);
  if (!enteredValue.trim() || !supportedAmount(targetUSD)) {
    alert('Enter a valid exact balance.');
    return;
  }

  const adjustment = {
    id: newRecordId('bal_'),
    date: getTodayISO(),
    amount: targetUSD,
    inputCurrency: currency,
    inputAmount: entered,
    source: fundsSource(enteredNote?.trim() || 'Wallet count & bank check', currency, entered),
    account: currency === 'LBP_K' ? 'L.L Cash' : 'Vault Balance',
    timestamp: Date.now(),
    isCalibration: true
  };

  const saved = await commitVaultChange(() => idbTransaction(VAULT_STORES, 'readwrite', (tx, finish, abort) => {
    const settings = tx.objectStore('settings');
    readRequests([
      settings.get('preferences'),
      tx.objectStore('transactions').getAll()
    ], (value, transactions) => {
      const net = transactions.reduce((total, transaction) => {
        const amount = Number(transaction.amount) || 0;
        if (transaction.type === 'expense') return total - amount;
        if (transaction.type === 'income') return total + amount;
        return total;
      }, 0);
      const baseBalance = targetUSD - net;
      if (!supportedAmount(baseBalance)) throw new Error('The adjusted balance exceeds the supported range.');
      settings.put({ ...readPreferences(value), baseBalance });
      tx.objectStore('balances').add(adjustment);
    }, abort);
  }), 'Vault could not save the exact balance. Please try again.', 'calibration');

  if (saved) {
    if (input.value === enteredValue) input.value = '';
    if (note && note.value === enteredNote) note.value = '';
    haptic();
  }
}

async function handleInflowSubmit(e) {
  e.preventDefault();
  if (pendingVaultActions.has('inflow')) return;
  const input = document.getElementById('inflowAmount');
  const enteredValue = input.value;
  const entered = Number(enteredValue);
  const currency = document.getElementById('inflowCurrSelect')?.value === 'LBP_K' ? 'LBP_K' : 'USD';
  const sourceInput = document.getElementById('inflowSource');
  const enteredSource = sourceInput?.value;
  const source = enteredSource?.trim() || 'Income';
  const account = document.getElementById('inflowAccount')?.value || 'Cash';
  const amount = amountInUSD(entered, currency);
  if (!supportedAmount(amount) || amount <= 0) {
    alert('Enter a valid positive amount.');
    return;
  }

  const now = new Date();
  const date = getTodayISO();
  const transaction = {
    id: newRecordId('tx_'),
    type: 'income',
    amount,
    inputCurrency: currency,
    inputAmount: entered,
    category: 'Income',
    note: source,
    date,
    time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    timestamp: now.getTime(),
    paymentMethod: account === 'Cash' ? 'Cash' : 'Bank Transfer',
    createdAt: now.toISOString()
  };
  const inflow = {
    id: newRecordId('bal_'),
    transactionId: transaction.id,
    date,
    amount,
    inputCurrency: currency,
    inputAmount: entered,
    source: fundsSource(source, currency, entered),
    account,
    timestamp: now.getTime()
  };

  const saved = await commitVaultChange(() => idbTransaction(['transactions', 'balances'], 'readwrite', tx => {
    tx.objectStore('transactions').add(transaction);
    tx.objectStore('balances').add(inflow);
  }), 'Vault could not save the inflow. Please try again.', 'inflow');

  if (saved) {
    if (input.value === enteredValue) input.value = '';
    if (sourceInput && sourceInput.value === enteredSource) sourceInput.value = '';
    haptic();
  }
}

// ============================================================================
// SHEET & MODAL CONTROLS
// ============================================================================
function switchTab(tabId) {
  if (!viewTabs.includes(tabId)) return;
  const changed = state.activeTab !== tabId;
  const previousPanel = changed ? document.getElementById(`view-${state.activeTab}`) : null;
  const moveFocus = previousPanel?.contains(document.activeElement);
  state.activeTab = tabId;

  document.querySelectorAll('.tab-item:not(.center-add-tab)').forEach(b => {
    const active = b.dataset.tab === tabId;
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });

  document.querySelectorAll('.ios-view').forEach(v => {
    v.classList.toggle('active', v.id === `view-${tabId}`);
  });

  renderActiveView();
  if (!changed) return;

  if (moveFocus) {
    const panel = document.getElementById(`view-${tabId}`);
    const focusTarget = panel?.querySelector('h2') || panel;
    if (focusTarget) {
      focusTarget.tabIndex = -1;
      focusTarget.focus({ preventScroll: true });
    }
  }
  window.scrollTo?.({ top: 0, behavior: 'instant' });
}

function setSheetTxType(type) {
  const expenseBtn = document.getElementById('btnSheetExpense');
  const incomeBtn = document.getElementById('btnSheetIncome');
  const catSection = document.getElementById('sheetCategorySection');
  const typeInput = document.getElementById('sheetTxType');
  const title = document.getElementById('sheetModalTitle');
  const save = document.getElementById('btnSaveTransaction');
  const note = document.getElementById('sheetNote');
  const tags = document.getElementById('sheetQuickTags');
  const isIncome = type === 'income';
  const label = isIncome ? 'income' : 'expense';
  if (title) title.textContent = transactionBeingEdited ? `Edit ${label}` : `Add ${label}`;
  if (save) save.textContent = transactionBeingEdited ? 'Save changes' : `Save ${label}`;
  if (note) note.placeholder = isIncome ? 'e.g., Paycheck' : 'e.g., Lunch';
  expenseBtn?.setAttribute('aria-pressed', String(!isIncome));
  incomeBtn?.setAttribute('aria-pressed', String(isIncome));
  expenseBtn?.classList.toggle('active', !isIncome);
  incomeBtn?.classList.toggle('active', isIncome);
  if (catSection) {
    catSection.hidden = isIncome;
    if (isIncome) catSection.open = false;
  }
  if (typeInput) typeInput.value = label;
  if (tags) {
    tags.hidden = isIncome || Boolean(transactionBeingEdited);
    if (tags.hidden) tags.open = false;
  }
  haptic();
}

function updateSheetDetailsSummary() {
  const summary = document.getElementById('sheetDetailsSummary');
  if (!summary) return;
  const today = getTodayISO();
  const date = document.getElementById('sheetDate')?.value || today;
  const day = date === today || !validRecordDate(date) ? 'Today'
    : historyDayFormats.all.format(new Date(date + 'T00:00:00Z'));
  const payment = document.getElementById('sheetPaymentMethod')?.value || 'Cash';
  summary.textContent = `${day} · ${payment}`;
  summary.parentElement?.setAttribute('aria-label', `Date and payment: ${day}, ${payment}`);
}

function setSheetCurrency(currency) {
  const isLbp = currency === 'LBP_K';
  const usd = document.getElementById('btnSheetCurrUSD');
  const lbp = document.getElementById('btnSheetCurrLBP');
  usd.classList.toggle('active', !isLbp);
  lbp.classList.toggle('active', isLbp);
  usd.setAttribute('aria-pressed', String(!isLbp));
  lbp.setAttribute('aria-pressed', String(isLbp));
  document.getElementById('sheetCurrencyInput').value = currency;
  document.getElementById('sheetCurrSymbol').textContent = isLbp ? 'L.L ' : '$';
  document.getElementById('sheetCurrSuffix').style.display = isLbp ? 'inline-block' : 'none';
  updateSheetConversionHint();
}

function updateSheetConversionHint() {
  const sheetAmtInput = document.getElementById('sheetAmount');
  const sheetCurrInput = document.getElementById('sheetCurrencyInput');
  const sheetConversionHint = document.getElementById('sheetConversionHint');
  if (!sheetAmtInput || !sheetCurrInput || !sheetConversionHint) return;

  const val = sheetAmtInput.valueAsNumber;
  const isLbp = sheetCurrInput.value === 'LBP_K';

  if (!Number.isFinite(val) || val <= 0) {
    sheetConversionHint.textContent = isLbp ? '100 = 100,000 L.L (89k = $1.00)' : 'Enter amount in USD';
    return;
  }

  if (isLbp) {
    const usdVal = ((val * 1000) / LBP_RATE).toFixed(2);
    const fullLBP = (val * 1000).toLocaleString();
    sheetConversionHint.textContent = `${val}k L.L (${fullLBP} L.L) ≈ $${usdVal} USD`;
  } else {
    const lbpK = ((val * LBP_RATE) / 1000).toFixed(1);
    sheetConversionHint.textContent = `$${val} ≈ ${lbpK}k L.L (at 89k/$)`;
  }
}

function openSheet() {
  if (pendingVaultActions.has('sheet') || document.querySelector('.ios-modal-backdrop.open')) return;
  rememberTransactionBeingEdited(undefined);
  resetSheetForm();

  const deleteBtn = document.getElementById('btnDeleteFromSheet');
  if (deleteBtn) deleteBtn.style.display = 'none';

  setSheetTxType('expense');

  setSheetCurrency(state.currency === 'LBP' ? 'LBP_K' : 'USD');

  selectCategoryChip('Food & Dining');
  const dateInput = document.getElementById('sheetDate');
  if (dateInput) dateInput.value = getTodayISO();

  updateSheetDetailsSummary();

  openModal('txSheetModal', 'sheetAmount');
  haptic();
}

function openEditTx(id) {
  const tx = state.transactions.find(t => t.id === id);
  if (!tx || pendingVaultActions.has('sheet') || document.querySelector('.ios-modal-backdrop.open')) return;
  resetSheetForm();
  rememberTransactionBeingEdited(tx);

  const idInput = document.getElementById('sheetEditingTxId');
  const deleteBtn = document.getElementById('btnDeleteFromSheet');
  const amtInput = document.getElementById('sheetAmount');
  const noteInput = document.getElementById('sheetNote');
  const dateInput = document.getElementById('sheetDate');
  const paymentSelect = document.getElementById('sheetPaymentMethod');

  if (idInput) idInput.value = tx.id;
  if (deleteBtn) deleteBtn.style.display = 'block';

  setSheetTxType(tx.type || 'expense');

  const isLbp = tx.inputCurrency === 'LBP_K';
  if (amtInput) amtInput.value = savedInputAmount(tx);
  setSheetCurrency(isLbp ? 'LBP_K' : 'USD');
  selectCategoryChip(tx.category || 'Food & Dining');

  if (noteInput) noteInput.value = tx.note === tx.category ? '' : tx.note || '';
  if (dateInput) dateInput.value = tx.date || getTodayISO();
  if (paymentSelect) {
    const method = tx.paymentMethod || 'Cash';
    if (![...paymentSelect.options].some(option => option.value === method)) {
      const option = new Option(method, method);
      option.dataset.legacy = 'true';
      paymentSelect.add(option);
    }
    paymentSelect.value = method;
  }
  updateSheetDetailsSummary();

  openModal('txSheetModal', 'sheetAmount');
  haptic();
}

function selectCategoryChip(catName) {
  const input = document.getElementById('sheetSelectedCategory');
  if (input) input.value = catName;
  updateCategoryChips();
}

function closeSheet() {
  closeModal(document.getElementById('txSheetModal'));
}

function resetSheetForm() {
  document.querySelector('#sheetPaymentMethod option[data-legacy]')?.remove();
  document.getElementById('sheetTxForm')?.reset();
  const idInput = document.getElementById('sheetEditingTxId');
  if (idInput) idInput.value = '';
  const details = document.getElementById('sheetDetails');
  if (details) details.open = false;
  const categoryDetails = document.getElementById('sheetCategorySection');
  if (categoryDetails) categoryDetails.open = false;
  const tags = document.getElementById('sheetQuickTags');
  if (tags) tags.open = false;
}

let modalOpener = null;

function openModal(id, focusId) {
  const modal = document.getElementById(id);
  if (!modal || document.querySelector('.ios-modal-backdrop.open')) return;
  modalOpener = document.activeElement;
  if (id === 'settingsModal') {
    const budget = document.getElementById('settingDailyTarget');
    if (budget) budget.value = state.dailyBudget;
  }
  modal.classList.add('open');
  modal.removeAttribute('aria-hidden');
  document.querySelector('.ios-app-container')?.setAttribute('inert', '');
  const focusTarget = document.getElementById(focusId) || modal.querySelector('button');
  focusTarget?.focus();
}

function closeModal(modal) {
  if (!modal?.classList.contains('open')) return;
  modal.classList.remove('open');
  document.querySelector('.ios-app-container')?.removeAttribute('inert');
  let opener = modalOpener;
  if (opener && !opener.isConnected && opener.matches('button.ios-list-row[data-action="edit"]')) {
    opener = [...document.querySelectorAll('button.ios-list-row[data-action="edit"]')]
      .find(row => row.dataset.id === modalOpener.dataset.id && row.getClientRects().length > 0);
  }
  if (opener?.isConnected && opener !== document.body) {
    opener.focus();
  } else {
    const nav = document.querySelector('.tab-item.active');
    nav?.focus();
  }
  modal.setAttribute('aria-hidden', 'true');
  modalOpener = null;

  if (modal.id === 'txSheetModal') {
    resetSheetForm();
    rememberTransactionBeingEdited(undefined);
  }
  if (modal.id === 'settingsModal') clearVaultExport();
}

function closeAllModals() {
  document.querySelectorAll('.ios-modal-backdrop.open').forEach(closeModal);
}

function escapeHTML(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ============================================================================
// DATA EXPORT (JSON & CSV FOR ANALYTICS)
// ============================================================================
let preparedExport = null;
let exportVersion = 0;

function csvCell(value) {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function vaultBackupJSON({ settings, balances, transactions }) {
  const { key, ...preferences } = settings;
  return JSON.stringify({
    app: 'Vault Finance Engine',
    version: '2.0.0',
    exportDate: new Date().toISOString(),
    settings: preferences,
    balances,
    transactions
  }, null, 2);
}

function vaultTransactionsCSV(transactions) {
  const headers = ['ID', 'Type', 'Amount', 'Currency', 'Category', 'Note', 'Date', 'Time', 'PaymentMethod', 'Timestamp', 'InputAmount', 'InputCurrency'];
  const sorted = [...transactions].sort((a, b) => b.date.localeCompare(a.date) || (b.timestamp || 0) - (a.timestamp || 0));
  const rows = sorted.map(tx => [
    tx.id, tx.type, tx.amount, 'USD', tx.category, tx.note, tx.date, tx.time,
    tx.paymentMethod, tx.timestamp, savedInputAmount(tx), tx.inputCurrency || 'USD'
  ]);
  return '\uFEFF' + [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
}

function setVaultExportStatus(message) {
  document.getElementById('exportStatus').textContent = message;
}

function clearVaultExport() {
  exportVersion++;
  if (preparedExport) URL.revokeObjectURL(preparedExport.url);
  preparedExport = null;
  const download = document.getElementById('exportDownload');
  download.removeAttribute('href');
  download.removeAttribute('download');
  document.getElementById('exportActions').hidden = true;
  document.getElementById('exportTextOptions').open = false;
  document.getElementById('exportText').value = '';
  setVaultExportStatus('');
}

function shareableVaultFile(content, filename, type) {
  if (typeof File !== 'function' || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return null;

  // Some platforms only allow generic text MIME types in their share sheets.
  for (const mimeType of [type, 'text/plain']) {
    try {
      const file = new File([content], filename, { type: mimeType });
      if (navigator.canShare({ files: [file] })) return file;
    } catch {
      // Download and copy remain available when the browser rejects file sharing.
    }
  }
  return null;
}

async function prepareVaultExport(format) {
  clearVaultExport();
  const version = exportVersion;
  const isJSON = format === 'json';
  setVaultExportStatus(isJSON ? 'Preparing JSON backup…' : 'Preparing transactions CSV…');

  try {
    const snapshot = await readVaultSnapshot();
    if (version !== exportVersion) return;
    if (!isJSON && !snapshot.transactions.length) {
      setVaultExportStatus('No transactions to export.');
      return;
    }

    const content = isJSON ? vaultBackupJSON(snapshot) : vaultTransactionsCSV(snapshot.transactions);
    const prefix = isJSON ? 'vault_analytics_' : 'vault_transactions_';
    const filename = prefix + getTodayISO() + '.' + format;
    const type = isJSON ? 'application/json' : 'text/csv;charset=utf-8';
    const url = URL.createObjectURL(new Blob([content], { type }));
    const file = shareableVaultFile(content, filename, isJSON ? type : 'text/csv');
    preparedExport = { content, url, file };

    const download = document.getElementById('exportDownload');
    download.href = url;
    download.download = filename;
    document.getElementById('exportShare').hidden = !file;
    document.getElementById('exportCopy').textContent = isJSON ? 'Copy backup text' : 'Copy CSV text';
    document.getElementById('exportText').value = content;
    document.getElementById('exportActions').hidden = false;
    setVaultExportStatus(filename + ' is ready.');
  } catch (error) {
    if (version !== exportVersion) return;
    clearVaultExport();
    console.error('Could not prepare Vault export:', error);
    setVaultExportStatus('Could not prepare the export. Please try again.');
  }
}

async function shareVaultExport() {
  const current = preparedExport;
  if (!current?.file) return;

  const share = document.getElementById('exportShare');
  if (share.disabled) return;
  share.disabled = true;
  try {
    await navigator.share({ files: [current.file] });
    if (preparedExport === current) setVaultExportStatus('Share completed.');
  } catch (error) {
    if (preparedExport === current) {
      setVaultExportStatus(error?.name === 'AbortError'
        ? 'Share cancelled.'
        : 'Could not share the file. Try downloading it or copying its text.');
    }
  } finally {
    share.disabled = false;
  }
}

async function copyVaultExport() {
  const current = preparedExport;
  if (!current) return;

  try {
    await navigator.clipboard.writeText(current.content);
    if (preparedExport === current) setVaultExportStatus('Export text copied.');
  } catch {
    if (preparedExport !== current) return;
    document.getElementById('exportTextOptions').open = true;
    const text = document.getElementById('exportText');
    text.focus();
    text.select();
    text.setSelectionRange(0, text.value.length);
    setVaultExportStatus('Clipboard unavailable. Copy the selected text manually.');
  }
}

function validRecordDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function isBackupObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isBackupTime(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function validateBackup(data) {
  const reject = message => { throw new Error(message); };
  if (!isBackupObject(data) || !Array.isArray(data.transactions) ||
      ('app' in data && data.app !== 'Vault Finance Engine')) {
    reject('Choose a Vault JSON backup containing transactions.');
  }
  const balances = data.balances ?? data.adjustments ?? [];
  const settings = data.settings ?? {};
  if (!Array.isArray(balances) || !isBackupObject(settings)) reject('The backup settings or funds history are invalid.');

  const invalidTarget = Object.values(SPENDING_TARGETS).some(({ preference }) => {
    const amount = settings[preference];
    return amount != null && (!supportedAmount(amount) || amount <= 0);
  });
  const invalidCustomTargets = settings.customSpendingTargets !== undefined &&
    (!isBackupObject(settings.customSpendingTargets) || Object.entries(settings.customSpendingTargets).some(entry => !validCustomTarget(entry)));
  if ((settings.currency !== undefined && !['USD', 'LBP', 'EUR', 'GBP', 'AED'].includes(settings.currency)) ||
      (settings.baseBalance !== undefined && !supportedAmount(settings.baseBalance)) ||
      (settings.dailyBudget !== undefined && (!supportedAmount(settings.dailyBudget) || settings.dailyBudget <= 0)) ||
      invalidTarget || invalidCustomTargets ||
      (settings.customTrendRange != null && !readCustomTrendRange(settings.customTrendRange)) ||
      (settings.chartRange !== undefined && !['month', 'week', 'custom'].includes(settings.chartRange)) ||
      (settings.chartRange === 'custom' && !readCustomTrendRange(settings.customTrendRange)) ||
      (settings.reminderEnabled !== undefined && typeof settings.reminderEnabled !== 'boolean') ||
      (settings.reminderTime !== undefined && !isBackupTime(settings.reminderTime)) ||
      (settings.reminderTime2 !== undefined && !isBackupTime(settings.reminderTime2))) {
    reject('The backup contains invalid Vault settings.');
  }

  function validateRecord(record, ids) {
    if (!isBackupObject(record) || typeof record.id !== 'string' || !record.id.trim() || ids.has(record.id) ||
        !validRecordDate(record.date) || !supportedAmount(record.amount) ||
        (record.timestamp !== undefined && (!Number.isSafeInteger(record.timestamp) || record.timestamp < 0)) ||
        (record.inputAmount !== undefined && !Number.isFinite(record.inputAmount)) ||
        (record.inputCurrency !== undefined && !['USD', 'LBP_K'].includes(record.inputCurrency))) return false;
    ids.add(record.id);
    return true;
  }

  const transactionIds = new Set();
  const transactions = data.transactions.map((record, index) => {
    if (!validateRecord(record, transactionIds) || record.amount <= 0 || !['income', 'expense'].includes(record.type) ||
        [record.category, record.note, record.time, record.paymentMethod, record.createdAt, record.updatedAt]
          .some(value => value !== undefined && typeof value !== 'string')) {
      reject('Transaction ' + (index + 1) + ' in the backup is invalid or has a duplicate ID.');
    }
    return record;
  });

  const balanceIds = new Set();
  const inflows = new Set();
  const incomes = new Set(transactions.filter(transaction => transaction.type === 'income').map(transaction => transaction.id));
  balances.forEach((record, index) => {
    if (!validateRecord(record, balanceIds) ||
        [record.source, record.account].some(value => value !== undefined && typeof value !== 'string') ||
        (record.isCalibration !== undefined && typeof record.isCalibration !== 'boolean') ||
        (record.transactionId !== undefined &&
          (record.isCalibration || !incomes.has(record.transactionId) || inflows.has(record.transactionId)))) {
      reject('Funds record ' + (index + 1) + ' in the backup is invalid or has a duplicate ID.');
    }
    if (record.transactionId !== undefined) inflows.add(record.transactionId);
  });

  return { transactions, balances, settings: readPreferences(settings) };
}

function replaceVaultData({ transactions, balances, settings }) {
  return idbTransaction(VAULT_STORES, 'readwrite', tx => {
    const transactionStore = tx.objectStore('transactions');
    const balanceStore = tx.objectStore('balances');
    const settingsStore = tx.objectStore('settings');
    transactionStore.clear();
    balanceStore.clear();
    settingsStore.clear();
    for (const record of transactions) transactionStore.add(record);
    for (const record of balances) balanceStore.add(record);
    settingsStore.add(settings);
  });
}

async function importDataJSON(e) {
  const input = e.target;
  const file = input.files[0];
  if (!file) return;
  input.value = '';

  let backup;
  try {
    backup = validateBackup(JSON.parse(await file.text()));
  } catch (error) {
    reportVaultError(error instanceof SyntaxError ? 'The selected file does not contain valid JSON.' : error.message, error);
    return;
  }

  if (pendingVaultActions.has('replace')) return;
  if (!confirm('Replace all current Vault transactions, funds history, and settings with this backup? The backup contains ' +
    backup.transactions.length + ' transactions and ' + backup.balances.length + ' funds records. Export your current data first if you want to keep it.')) return;

  if (await commitVaultChange(() => replaceVaultData(backup),
    'Vault could not restore the backup. Your existing data was kept.', 'replace')) {
    transactionBeingEdited = undefined;
    closeAllModals();
    document.getElementById('settingsModal')?.classList.remove('open');
    alert('Vault backup restored.');
  }
}

async function wipeAllData() {
  if (pendingVaultActions.has('replace')) return;
  if (!confirm('Permanently delete all transactions and funds history and reset Vault settings? This cannot be undone.')) return;
  if (await commitVaultChange(() => replaceVaultData({
    transactions: [],
    balances: [],
    settings: DEFAULT_PREFERENCES
  }), 'Vault could not reset your data. Your existing data was kept.', 'replace')) {
    transactionBeingEdited = undefined;
    closeAllModals();
    document.getElementById('settingsModal')?.classList.remove('open');
    haptic();
  }
}

// ============================================================================
// INITIALIZATION
// ============================================================================
async function init() {
  try {
    await initIndexedDB();
    await loadDataFromIndexedDB();
  } catch (error) {
    updateStorageStatus('Local storage unavailable. Reload Vault to retry.');
    reportVaultError('Vault could not open local storage. Reload the app to try again.', error);
    return;
  }

  if (typeof BroadcastChannel === 'function') {
    try {
      vaultChannel = new BroadcastChannel('vault-data');
      vaultChannel.onmessage = event => {
        if (event.data === 'changed') void refreshVault();
      };
    } catch (error) {
      console.warn('Live Vault refresh was unavailable:', error);
    }
  }
  window.addEventListener('focus', refreshVault);
  window.addEventListener('pageshow', event => {
    if (event.persisted) void refreshVault();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshVault();
  });
  void checkStoragePersistence();
  registerPWA();
  setupEventListeners();
  window.addEventListener('online', refreshBackgroundReminders);
  checkNotificationStatus();
  void refreshBackgroundReminders();
  renderAll();
}

window.addEventListener('DOMContentLoaded', init);
