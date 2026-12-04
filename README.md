# Vault

Vault tracks spending, income, and available funds in your browser. Entries and settings live in IndexedDB. You can export transactions to CSV and export or restore a JSON backup.

## Run locally

Use Node.js 20 or later. There are no npm dependencies to install.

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

Open the bell in Vault to enable and save two daily reminders in your device’s local time. Vault checks while it’s visible, including when you return within 10 minutes of a reminder time. If system alerts are unavailable or blocked, Vault shows the reminder in the app.

Use **Test notification** to request permission and check whether system alerts work. On iPhone or iPad, add Vault to the Home Screen and open it from its icon before testing.

For reminders when Vault is closed or suspended, set two daily alarms in your phone’s Clock app at the times shown under **When Vault is closed**. [Apple’s iPhone alarm instructions](https://support.apple.com/en-us/118444) explain how to make an alarm repeat.

Icon geometry comes from Lucide. See [the license notices](LICENSE-lucide.txt).
