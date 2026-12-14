# ContiNET admin interface

This directory contains the admin interface and its API bridge. The application is built as a static Next.js export; the Worker forwards allow-listed API routes to the configured panel origin.

## Local verification

Requirements: Node.js 24 or newer and Python 3. Run these commands from `admin/`:

```sh
npm ci
npm test
npm run build
npx playwright install chromium
npm run e2e
npx wrangler deploy --dry-run
```

The Python test starts a loopback-only panel with ephemeral credentials. Browser tests use synthetic data. They do not require production VPN access or production credentials.

## Deployment configuration

Use a separate Cloudflare account and disposable server for staging. Configure custom domains, Worker secrets, and resource identifiers in a local deployment configuration that is not committed. Keep production and staging credentials separate.

Before a production release:

1. Run the full automated checks.
2. Test the Worker against a disposable VPN instance and synthetic subscriptions.
3. Confirm existing subscriptions and keys continue to work.
4. Back up control-plane and VPN state before schema or agent changes.
5. Review the exact deployment diff and obtain approval from the service owner.
6. Keep a tested rollback path.

Never commit Worker secrets, private URLs, panel paths, tokens, customer data, server addresses, or Cloudflare account/resource identifiers. Avoid logging request bodies and subscription responses.
