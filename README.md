# Vault

Vault tracks spending, income, and available funds in your browser. Entries and settings live in IndexedDB. You can export transactions to CSV and export or restore a JSON backup.

## Run locally

Use Node.js 20 or later. Run `npm ci` to install the Web Push dependency for the reminder backend.

- `npm run dev` serves the source at `http://localhost:5173`.
- `npm run serve` serves the source at `http://localhost:3000`.
- `npm run build` writes the deployable files to `dist/`.
- `npm run preview` serves the build at `http://localhost:4173`.
- `npm test` runs the automated tests.

Pass `-- --port 5173 --host 127.0.0.1` to choose a different listener. Keep the same scheme, hostname, and port as your previous Vault session to reopen its data. For example, `localhost:5173` and `127.0.0.1:5173` use separate storage. Export from the old origin and restore at the new one to move data.

## Install and use offline

Deploy the contents of `dist/` to an HTTPS static site. Open Vault once while online and let the service worker finish caching the app. After that, Vault can reopen offline with the same browser profile. Localhost also supports service workers for development.

On iPhone or iPad, use Share and Add to Home Screen in Safari. In Chromium-based browsers that offer installation, use the browser's Install app option. If the browser clears site data, restore Vault from a JSON backup.

Deploy a freshly built `dist/` whenever you make changes. The build hashes the app assets into the service worker version so existing installs can pick up updates when they reconnect.

## Reminders

Open the bell, enable reminders, set two times, and save. On iPhone or iPad, install Vault on the Home Screen, open it from its icon, and allow notifications when prompted. **Test notification** checks display on the current device. To verify background delivery, save a reminder a few minutes ahead and close Vault.

GitHub Pages hosts the app at `https://hsen308.github.io/vault/`. The separate Cloudflare Worker at `https://vault-reminders.husseinhmade308.workers.dev` checks for due reminders every minute. D1 stores only the device's push subscription, schedule, and delivery state. Transactions and balances live in the browser.

To maintain the backend, apply `vault-reminders-d1.sql` to the D1 database and deploy the Worker using `wrangler.jsonc`. Keep the existing database because it holds the subscriptions and their Web Push signing key. Check `/health` for the most recent scheduler run.

Icon geometry comes from Lucide. See [the license notices](LICENSE-lucide.txt).
