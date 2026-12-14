# ContiNET product architecture notes

This document describes the product architecture and development direction. It intentionally omits production domains, account names, server addresses, and deployment identifiers.

## Current product

ContiNET combines a VPN server agent with a Cloudflare-hosted control plane. The agent configures sing-box, synchronizes server state, and reports operational usage. The control plane provides public pages, an admin interface, a customer portal, subscriptions, support, and billing primitives.

Current capabilities include:

- VLESS-Reality over TCP and Hysteria2 over UDP.
- Multiple exit locations through direct server access and SOCKS5 proxies.
- Per-link subscription keys, QR codes, device and data limits, and usage reporting.
- Customer accounts with recovery codes and invite-only registration.
- Staff roles, authenticator-based sign-in, audit events, support tickets, and account balance.
- A multi-server control plane backed by Cloudflare Workers and D1.

The repository includes a standalone installer and a managed-agent mode. Existing subscription links must remain valid during upgrades and migrations.

## Design goals

- Keep the control plane small and low-maintenance.
- Keep customer data collection minimal; accounts do not require email addresses.
- Keep VPN traffic on VPN servers and administrative state in the control plane.
- Make server enrollment and routine operations reproducible.
- Preserve subscription compatibility across releases.

## Architecture

### Control plane

- Static Next.js applications served through Cloudflare Workers assets.
- A Hono API running on Cloudflare Workers.
- Cloudflare D1 for accounts, plans, links, support, invoices, and server state.
- Scheduled maintenance and payment-watcher jobs.
- Cloudflare Turnstile for bot resistance on account flows.

Production domain names, Cloudflare account identifiers, database IDs, and secrets are deployment-specific. Configure them locally and keep them out of source control.

### VPN servers

- Debian or Ubuntu with sing-box and the ContiNET agent.
- The agent enrolls with a one-time credential, fetches its assigned configuration, applies updates, and reports usage and health data.
- Server credentials and private configuration remain on the server or in encrypted deployment secrets.
- Management interfaces should be loopback-bound or firewall-restricted.

### Payments

Automatic crypto payment handling is disabled by default. Before enabling it, operators must configure and validate the public receiving addresses and network contract or token-mint identifiers, verify watcher finality behavior, and exercise settlement using controlled transactions. Private keys must never be stored in this repository or in the Worker.

## Development phases

1. Replace the legacy panel UI while preserving current VPN behavior and subscription URLs.
2. Move control-plane state and APIs to Workers and D1 while keeping existing subscriptions functional through migration.
3. Provide customer accounts, recovery flows, support, plan access, and billing views.
4. Operate multiple VPN servers from the control plane.
5. Enable payment verification and renewal workflows only after network-specific validation.

Potential future work includes WireGuard exits, latency history, speed checks, notifications, backup/restore, and subscription expiry controls. These features are not considered available until implemented and tested in the main product.

## Security and privacy requirements

- Never commit credentials, subscription tokens, private keys, real receiving addresses, server IPs, Cloudflare account or database identifiers, or customer records.
- Store passwords and recovery codes only as strong hashes.
- Use encrypted Worker secrets for control-plane cryptographic material.
- Avoid request logging that could capture private paths, subscription URLs, or credentials.
- Store only data necessary to operate the service and make stored data visible to authorized administrators.
- Test changes in isolated environments and back up state before migrations or production upgrades.

## Verification expectations

Each release should run the applicable API tests, agent tests, production builds, browser tests, and isolated VPN integration tests. A successful build alone does not prove that live routing, server synchronization, subscriptions, or chain watchers are functioning.
