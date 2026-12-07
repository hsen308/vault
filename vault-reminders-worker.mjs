import webpush from 'web-push';

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const ORIGIN = 'https://hsen308.github.io';
const VAPID_SUBJECT = ORIGIN + '/vault/';
const REMINDER_PATH = '/api/vault-reminders';
const INVALID = Symbol('invalid registration');

function headersFor(request) {
  const headers = { 'Cache-Control': 'no-store', Vary: 'Origin' };
  if (request.headers.get('origin') === ORIGIN) {
    headers['Access-Control-Allow-Origin'] = ORIGIN;
    headers['Access-Control-Allow-Methods'] = 'GET, PUT, DELETE, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
  }
  return headers;
}

function allowedEndpoint(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
        url.pathname === '/') return false;
    return (url.hostname === 'fcm.googleapis.com' && url.pathname.startsWith('/fcm/send/')) ||
      (url.hostname === 'updates.push.services.mozilla.com' && url.pathname.startsWith('/wpush/')) ||
      url.hostname.endsWith('.push.apple.com') ||
      url.hostname.endsWith('.notify.windows.com');
  } catch {
    return false;
  }
}

async function deviceId(request) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function registration(body) {
  const { subscription, times, timeZone } = body ?? {};
  if (!Array.isArray(times) || times.length !== 2 || !times.every(time => typeof time === 'string' && TIME.test(time)) ||
      typeof timeZone !== 'string' || timeZone.length > 100 ||
      !allowedEndpoint(subscription?.endpoint) ||
      typeof subscription.keys?.p256dh !== 'string' || !/^B[\w-]{86}$/.test(subscription.keys.p256dh) ||
      typeof subscription.keys?.auth !== 'string' || !/^[\w-]{22}$/.test(subscription.keys.auth)) return INVALID;
  let zone;
  try {
    zone = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
  } catch {
    return INVALID;
  }
  const { endpoint, keys: { p256dh, auth } } = subscription;
  return {
    zone,
    subscription: JSON.stringify({ endpoint, keys: { p256dh, auth } }),
    minutes: times.map(value => {
      const [hour, minute] = value.split(':').map(Number);
      return hour * 60 + minute;
    }),
  };
}

async function loadVapid(db) {
  const lookup = db.prepare("SELECT value FROM vault_metadata WHERE key = 'vapid'");
  const existing = await lookup.first();
  if (existing) return JSON.parse(existing.value);
  await db.prepare("INSERT OR IGNORE INTO vault_metadata (key, value) VALUES ('vapid', ?)")
    .bind(JSON.stringify(webpush.generateVAPIDKeys())).run();
  return JSON.parse((await lookup.first()).value);
}

async function saveDevice(db, id, settings) {
  const statement = db.prepare(`
    INSERT INTO vault_reminders (device_id, slot, reminder_minute, time_zone, subscription)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (device_id, slot) DO UPDATE SET reminder_minute = excluded.reminder_minute,
      time_zone = excluded.time_zone, subscription = excluded.subscription,
      claim_token = NULL, claim_until = NULL
    WHERE reminder_minute != excluded.reminder_minute OR
      time_zone != excluded.time_zone OR subscription != excluded.subscription
  `);
  await db.batch(settings.minutes.map((minute, index) =>
    statement.bind(id, index + 1, minute, settings.zone, settings.subscription)));
}

async function serve(request, { VAULT_DB: db }) {
  const path = new URL(request.url).pathname;
  const headers = headersFor(request);
  const json = (body, status = 200) => Response.json(body, { status, headers });
  const empty = status => new Response(null, { status, headers });
  try {
    if (path === '/health' && request.method === 'GET') {
      const heartbeat = await db.prepare("SELECT value FROM vault_metadata WHERE key = 'last_cron'").first();
      return json({ ready: true, lastCron: heartbeat?.value ?? null });
    }
    if (path !== REMINDER_PATH) return json({ error: 'Not found' }, 404);
    if (request.method === 'OPTIONS') return empty(headers['Access-Control-Allow-Origin'] ? 204 : 403);
    if (request.method === 'GET') return json({ publicKey: (await loadVapid(db)).publicKey });
    if (request.method !== 'PUT' && request.method !== 'DELETE') return json({ error: 'Method not allowed' }, 405);

    const id = await deviceId(request);
    if (!id) return json({ error: 'Device token required' }, 401);
    if (request.method === 'DELETE') {
      await db.prepare('DELETE FROM vault_reminders WHERE device_id = ?').bind(id).run();
    } else {
      const body = await request.text();
      if (body.length > 5000) return json({ error: 'Registration too large' }, 413);
      const settings = registration(JSON.parse(body));
      if (settings === INVALID) return json({ error: 'Invalid registration' }, 400);
      await saveDevice(db, id, settings);
    }
    return empty(204);
  } catch (error) {
    if (error instanceof SyntaxError) return json({ error: 'Invalid JSON' }, 400);
    console.error('Vault reminder request failed:', error.name);
    return json({ error: 'Background reminders unavailable' }, 503);
  }
}

function localClock(now, zone) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const parts = Object.fromEntries(formatter.formatToParts(now).map(part => [part.type, part.value]));
  return { day: [parts.year, parts.month, parts.day].join('-'), minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

async function sendPush(subscription, slot, keys) {
  if (!allowedEndpoint(subscription.endpoint)) return 410;
  const payload = JSON.stringify({
    title: slot === 1 ? 'Vault midday reminder' : 'Vault evening reminder',
    body: 'Remember to log today’s spending in Vault.',
    tag: 'vault-daily-reminder-' + slot,
  });
  const delivery = webpush.generateRequestDetails(subscription, payload, {
    TTL: 600,
    vapidDetails: { ...keys, subject: VAPID_SUBJECT },
  });
  const headers = new Headers(delivery.headers);
  headers.delete('Content-Length');
  const response = await fetch(delivery.endpoint, {
    method: 'POST', headers, body: delivery.body, redirect: 'error', signal: AbortSignal.timeout(6500),
  });
  return response.status;
}

async function deliver(db, row, clock, now, keys) {
  const token = crypto.randomUUID();
  const claimed = await db.prepare(`
    UPDATE vault_reminders SET claim_token = ?, claim_until = ?
    WHERE device_id = ? AND slot = ? AND time_zone = ? AND reminder_minute = ? AND subscription = ?
      AND last_sent_on IS NOT ? AND (claim_until IS NULL OR claim_until <= ?)
  `).bind(token, now + 90_000, row.device_id, row.slot, row.time_zone, row.reminder_minute,
    row.subscription, clock.day, now).run();
  if (!claimed.meta.changes) return;
  try {
    const status = await sendPush(JSON.parse(row.subscription), row.slot, keys);
    if (status >= 200 && status < 300) {
      await db.prepare(`
        UPDATE vault_reminders SET last_sent_on = ?, claim_token = NULL, claim_until = NULL
        WHERE device_id = ? AND slot = ? AND claim_token = ?
      `).bind(clock.day, row.device_id, row.slot, token).run();
    } else if (status === 404 || status === 410) {
      await db.prepare('DELETE FROM vault_reminders WHERE device_id = ? AND subscription = ?')
        .bind(row.device_id, row.subscription).run();
    }
  } catch (error) {
    console.warn('Vault Web Push will retry:', error.name);
  }
}

async function dispatch(db, now = new Date()) {
  const { results: zones } = await db.prepare('SELECT DISTINCT time_zone FROM vault_reminders').all();
  for (const { time_zone: zone } of zones) {
    const clock = localClock(now, zone);
    const timestamp = now.getTime();
    const { results: rows } = await db.prepare(`
      SELECT * FROM vault_reminders WHERE time_zone = ? AND reminder_minute BETWEEN ? AND ?
        AND last_sent_on IS NOT ? AND (claim_until IS NULL OR claim_until <= ?)
      ORDER BY reminder_minute, device_id, slot LIMIT 15
    `).bind(zone, Math.max(0, clock.minutes - 9), clock.minutes, clock.day, timestamp).all();
    if (!rows.length) continue;
    const keys = await loadVapid(db);
    // Keep concurrent D1 and push requests below the Worker's open-connection limit.
    for (let start = 0; start < rows.length; start += 4) {
      await Promise.all(rows.slice(start, start + 4).map(row => deliver(db, row, clock, timestamp, keys)));
    }
  }
  await db.prepare("INSERT OR REPLACE INTO vault_metadata (key, value) VALUES ('last_cron', ?)")
    .bind(now.toISOString()).run();
}

export default {
  fetch: serve,
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(dispatch(env.VAULT_DB));
  },
};

export { dispatch };
