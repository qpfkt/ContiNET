# Managed deployment

[Back to the README](../README.md) · [Backup and recovery](backup.md) · [Accounting](accounting.md)

Use this guide for the Cloudflare platform in [platform/](../platform/). The separate [admin/](../admin/) project is not required for the managed operator console. Start with a staging domain, a fresh D1 database and a disposable VPN host.

## 1. Prepare the platform

You need a Cloudflare account with access to the target zone, Workers, D1 and Turnstile, plus Node.js 24 and npm. Run the following from the repository root. The remaining Wrangler commands assume you stay in `platform/`.

```sh
cd platform
npm ci
npx wrangler login
npx wrangler whoami
cp -n wrangler.jsonc .env.deploy.jsonc
git check-ignore .env.deploy.jsonc
```

The last command should print the filename. The private copy is covered by [platform/.gitignore](../platform/.gitignore). Keep it alongside the template so relative paths still resolve. Use a separate configuration and database for each environment.

Create a D1 database in the target account. In your private copy, set a distinct Worker name, the database name and its actual ID. Keep the binding named `DB`, the migration directory, the `ASSETS` binding, Worker-first routing and the one-minute maintenance schedule. Review the [template](../platform/wrangler.jsonc) before making changes.

Map each custom domain to its matching variable. Route patterns contain only the hostname. Origin values include HTTPS and have no trailing slash.

| Variable | Example | Serves |
| --- | --- | --- |
| `PUBLIC_ORIGIN` | `https://public.example.com` | Landing page and public configuration |
| `PANEL_ORIGIN` | `https://panel.example.com` | Customer registration, sign-in and dashboard |
| `ADMIN_ORIGIN` | `https://admin.example.com` | Operator console and agent API |
| `SUB_ORIGIN` | `https://sub.example.com` | Private subscription feeds |

Create a Turnstile widget for the panel and admin hostnames. Add its public site key as `SITE_KEY` in `vars`. Leave `PAYMENTS` set to `disabled`. Keep the template’s invocation logging and tracing restrictions to limit exposure of subscription URLs.

## 2. Prepare secrets and deploy

Generate separate random values for each environment. Keep a protected recovery copy. Use Worker secrets for the following values.

| Secret | Required format and purpose |
| --- | --- |
| `MASTER_KEY` | 32 random bytes encoded as 64 lowercase hexadecimal characters. Encrypts stored credentials. |
| `PEPPER` | At least 32 characters. Used in password hashing and rate limiting. |
| `TURNSTILE_SECRET` | Private key for the same Turnstile widget as `SITE_KEY`. |
| `BOOTSTRAP` | 64 random lowercase hexadecimal characters for the first-owner setup screen. Remove after setup. |

Build and review before changing a remote database. Check that the private file targets the intended account, Worker, domains and D1 instance. Back up existing state before migrations.

```sh
npm test
npm run build
npx wrangler deploy --dry-run --config .env.deploy.jsonc
npx wrangler d1 migrations list DB --remote --config .env.deploy.jsonc
```

Apply the reviewed migrations before deploying code that depends on them. On a fresh deployment, keep access restricted until secrets and owner setup are complete.

```sh
npx wrangler d1 migrations apply DB --remote --config .env.deploy.jsonc
npx wrangler deploy --config .env.deploy.jsonc
```

For initial setup, enter values at the prompts or set them in the Worker dashboard. Never paste the values into tracked files or command arguments.

```sh
npx wrangler secret put MASTER_KEY --config .env.deploy.jsonc
npx wrangler secret put PEPPER --config .env.deploy.jsonc
npx wrangler secret put TURNSTILE_SECRET --config .env.deploy.jsonc
npx wrangler secret put BOOTSTRAP --config .env.deploy.jsonc
```

**On upgrades, preserve existing secrets.** Changing the encryption key breaks decryption, and changing the pepper prevents existing password verification. The package’s default deploy script uses the checked-in configuration. Use the explicit configuration commands above for your private copy. The repository workflows run checks. Pushing to GitHub does not itself publish this deployment.

## 3. Create the owner and enroll a host

1. Open the admin origin in a private browser session with `/#setup=<BOOTSTRAP>` appended. Substitute the generated value locally. Treat that entire URL as a secret.
2. Register the authenticator entry, create the owner and wait for a fresh authenticator code before signing in. Remove `BOOTSTRAP` from Worker secrets once the owner exists.
3. Review **Invites** and confirm whether public registration should be enabled. Add a plan under **Plans**.
4. Open **Servers**, add a server and copy the one-time enrollment code. On the Debian or Ubuntu host, from the repository root, substitute your admin origin below. Enter the code when prompted.

```sh
sudo env CONTINET_CONTROL=https://admin.example.com sh setup.sh
sudo vpn status
sudo systemctl status vpn-agent vpn-guard vpn-sing-box
```

Managed mode disables the standalone panel. For a replacement host, follow the [re-key and recovery procedure](backup.md) to preserve the server identity.

## 4. Verify before inviting customers

- Compare the public plan and signup policy with the operator settings. Test Turnstile, owner sign-in, invite redemption and recovery using a test account.
- Confirm a recent report, working guard and available locations. Verify a queued rename or reorder reaches the agent.
- With test credit, verify that checkout confirms once, the balance changes by the plan price and the customer receives a subscription URL.
- Import the URL on a test device. Confirm connectivity, usage reporting and a node selection change after refreshing the feed. Keep URLs and QR codes private.
- Check the scheduled maintenance run and test recovery of the database, original secrets and server state in isolation.

## Optional integrations

**Telegram.** Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` as Worker secrets. Enable alerts as the owner and verify delivery. Alerts cover server and location health, usage thresholds and expiry.

**Payments.** Configure only public receiving addresses under **Payments**. Never enter wallet private keys or seed phrases. Verify chain configuration, token identifiers, confirmation handling and settlement with controlled transactions before enabling automatic credit for customers. See [billing](../platform/billing.mjs), [the payment watcher](../platform/watcher.mjs) and [accounting notes](accounting.md). Leave automatic payments disabled if you intend to handle requests through support.
