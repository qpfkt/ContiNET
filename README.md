<p align="center">
  <img src="platform/public/mark.svg" width="60" alt="">
</p>

<h1 align="center">ContiNET</h1>

<p align="center"><strong>Self-hosted VPN subscriptions for one server or a managed fleet.</strong></p>

<p align="center">
  <a href="#standalone-installation">Standalone installation</a> ·
  <a href="#managed-deployment">Managed deployment</a> ·
  <a href="#customer-guide">Customer guide</a> ·
  <a href="#usage-and-renewals">Renewals</a> ·
  <a href="#development">Development</a> ·
  <a href="docs/backup.md">Recovery</a>
</p>

![ContiNET homepage with a globe showing VPN routes and an example subscription plan](docs/images/public.png)

ContiNET gives each customer a subscription URL they can import into a VPN app. They can change which locations appear on their devices without replacing the URL. Operators can run a single sing-box server independently or manage accounts, plans, support and multiple servers through a Cloudflare Worker.

**Project status** — Active development. Screenshots use fictional accounts, usage and server measurements. The repository includes an example Cloudflare configuration. Automatic payments are off by default.

## Choose a deployment

| | Standalone | Managed |
| --- | --- | --- |
| Best fit | A single server and manually issued links | A customer portal and one or more servers |
| Administration | Local CLI and optional web panel | Operator console with staff roles and audit history |
| Subscriptions | Created on the server | Provisioned by agents and delivered through a dedicated subscription domain |
| Requirements | Debian or Ubuntu with systemd | VPN hosts plus Cloudflare Workers, D1, Turnstile and four hostnames |
| Start here | [Install one server](#standalone-installation) | [Deploy the platform](#managed-deployment) |

Both modes use **VLESS Reality over TCP** and optionally **Hysteria2 over UDP**. A location can use a server’s own exit, a SOCKS5 upstream or a server-local WireGuard configuration.

## Customer guide

![Customer dashboard showing term usage, next reset, expiry, device selection and subscription import](docs/images/panel.png)

1. **Create an account.** Enter an invite code if required. Save the recovery code privately. There is no email-based password reset.
2. **Choose a plan.** Check the price, term, included data and device limit. Add funds under **Balance** or choose **Pay with another method** to open a support request.
3. **Connect a device.** In **Overview**, choose your operating system. Install a compatible client such as [Hiddify](https://hiddify.com/app/How-to-install-Hiddify-app/) or [Shadowrocket](https://apps.apple.com/us/app/shadowrocket/id932747118) on supported Apple devices. Import the subscription URL from the clipboard or scan its QR code.
4. **Choose locations.** In **Overview → Edit Nodes**, select the locations you want. Keep at least one online location selected, choose **Save nodes**, then refresh the subscription in each VPN app. Each location includes its available protocols. Your URL stays the same.

<p align="center">
  <img src="docs/images/nodes.png" alt="Edit Nodes with Tokyo, Amsterdam and Istanbul selected and Seattle unchecked" width="420">
</p>

### Usage and renewals

The top of **Overview** shows how much data the selected subscription has used across servers. **Term ends** marks the end of the current allowance. If you have already paid for another term, **Resets** shows when the next allowance begins and **Expires** shows how long you have access.

For example, the screenshot shows a customer who bought two consecutive 30-day terms with 400 GB each.

| Date | What happens |
| --- | --- |
| December 13 | The first term starts with 400 GB. |
| January 1 | The same allowance continues. The calendar change has no effect. |
| January 12 | The second term starts with a fresh 400 GB. |
| February 11 | Access expires unless the customer renews again. |

Buying the same plan early extends access without clearing current usage. To renew automatically, enable **Renew from balance** and keep enough funds available. After a lapse, the new term starts when the purchase is confirmed. [How usage is measured](docs/accounting.md#traffic-measurement)

### If a subscription link leaks

> [!IMPORTANT]
> Anyone with the URL or QR code can use the subscription. Keep both out of screenshots and support tickets. **Edit Nodes** changes the feed but leaves previously imported credentials valid.

1. Open **Overview**, select the affected subscription and choose **Reset subscription link** below **Copy to clipboard**. Confirm the reset.
2. The old URL stops working immediately. Each VPN server replaces its connection credentials when it syncs. Already imported credentials may work until that server syncs.
3. All assigned locations are selected again. Review **Edit Nodes**, then import the new URL or QR code on every trusted device. Refreshing the old URL will no longer work.

Resetting a link preserves usage, balance and expiry. If the new feed is still being prepared, wait for the servers to sync and retry the import.

## Operator console

![Servers view showing location order, exit types, connection counts and health samples](docs/images/operator.png)

| Area | What you can do |
| --- | --- |
| Customers and links | Inspect customer-owned subscriptions under the customer profile. Manage manually issued links under **Links**. |
| Invites and access | Switch between public and invite-only registration, issue codes and review administrative actions. |
| Servers | Enroll or re-key agents, rename and reorder locations, configure SOCKS5 exits and toggle available NordVPN locations. |
| Monitoring | Inspect connection counts, latency and health samples. Run bounded speed tests and configure optional Telegram alerts. |
| Plans and payments | Edit prices, duration, data in GB and device limits. Manage public receiving addresses and review deposits. |
| Support | Reply to tickets and handle requests for alternative payment methods. |

### How the managed system works

The Worker serves the web interfaces and API. D1 stores accounts, plans, balances and deployment state. Each server agent reports health, receives queued changes and returns subscription entries. The customer’s VPN app retrieves those entries, then connects directly to the VPN server. The Worker is outside the VPN traffic path.

```mermaid
flowchart LR
    Browser["Customer or operator"] -->|HTTPS| Worker["Cloudflare Worker"]
    Worker <--> DB[("D1")]
    Agent["Server agent"] <-->|Sync| Worker
    Agent -->|Configures| VPN["sing-box"]
    App["VPN app"] -->|Fetch subscription| Worker
    App -->|VLESS Reality or Hysteria2| VPN
    VPN --> Exit["Direct, SOCKS5 or WireGuard exit"]
```

## Standalone installation

Start with a disposable Debian or Ubuntu host with systemd, Git, Bash and root access. Inspect [setup.sh](setup.sh) before running it. The installer changes system services and networking.

```sh
git clone https://github.com/qpfkt/ContiNET.git
cd ContiNET
sudo sh setup.sh
sudo vpn status
```

Follow the prompts for optional upstreams. Save the generated credentials privately. Use `sudo vpn sub` to retrieve subscription details, `sudo vpn panel` for local panel information and `sudo vpn usage` to check traffic. Import a link on a test device and confirm that traffic passes.

| Default port | Purpose |
| --- | --- |
| TCP 443 | VLESS Reality |
| UDP 443 | Hysteria2 when enabled |
| TCP 8443 | Standalone HTTPS subscriptions and optional panel |
| TCP 80 | Certificate issuance where required by the local HTTPS setup |
| TCP 8098 and 8099 | Local guard API and panel backend. Keep private. |

Match host and provider firewall rules to the features and ports actually selected during setup. Restrict direct management access.

## Managed deployment

> [!NOTE]
> **Upgrading an existing fleet?** Back up the database and hosts, then update the agents and guards on every managed server before deploying the Worker with [migration 0010](platform/migrations/0010.sql). It carries forward the current usage counters. Shared links retain their configured calendar reset day. See [allowance periods](docs/accounting.md#allowance-periods).

Deploy the control plane first. The [deployment walkthrough](docs/deployment.md) covers configuration, keys, first-owner setup, enrollment, verification and upgrades.

1. Prepare four HTTPS origins for the public site, customer panel, operator console and subscription feed. Bind a D1 database and configure Turnstile.
2. Build the platform, apply migrations and deploy with a private configuration. Create the owner account and register an authenticator.
3. In **Servers**, add a server. Run the installer on that host with your actual admin origin and enter the single-use enrollment code at the private prompt.

   ```sh
   sudo env CONTINET_CONTROL=https://admin.example.com sh setup.sh
   sudo vpn status
   ```

4. Confirm the first healthy report. Set the registration policy, create a plan and verify a test account from checkout through subscription import.

**Checkout timing.** A new assignment stays pending until a ready server returns usable entries. The balance is charged and the plan starts together. An unconfirmed purchase expires after ten minutes without a charge. See [checkout and accounting](docs/accounting.md) for retries, metering limitations, payment review and wallet rotation.

## Troubleshooting

| Symptom | First checks |
| --- | --- |
| Sign-in verification unavailable | Check the Turnstile site key, secret and allowed panel and admin hostnames. |
| Server offline or changes pending | Run `sudo vpn status` on the VPN host. Check the agent service, control origin and last report. Wait for confirmation before repeating an edit. |
| Purchase stays pending | Check that a server is enabled, its guard works and its heartbeat is less than 150 seconds old. |
| A location is missing | Check the selected subscription, **Edit Nodes**, server availability and the VPN app’s last refresh. |
| A client cannot connect | Check expiry, usage, device limit and protocol support. Confirm the corresponding TCP or UDP port is reachable. |
| No automatic deposit options | Check whether payments are intentionally disabled. Use the support option until settlement has been verified. |

## Security and recovery

- Keep keys, enrollment codes, proxy passwords, subscription URLs and recovery codes out of Git, logs and issue reports. Report security issues privately to the maintainer.
- Run `sudo vpn backup` on each host. The archive contains private keys and credentials and **is not encrypted**. Encrypt it before off-host storage.
- Back up D1 and Worker configuration separately. Preserve the original `MASTER_KEY` and `PEPPER` in a secure secret store. Server archives omit agent credentials.
- Practice [restoring a server and the control plane](docs/backup.md) on an isolated host before relying on backups. Managed recovery requires the matching logical server identity.

## Development

| Path | Contents |
| --- | --- |
| [src/](src/) | Installer template and Python agent. Rebuild the generated [setup.sh](setup.sh) after edits. |
| [platform/](platform/) | Worker API, D1 migrations, Next.js pages, billing, agent integration and tests |
| [admin/](admin/) | Separate standalone administration interface and API bridge |
| [docs/](docs/) | [Deployment](docs/deployment.md), [accounting](docs/accounting.md), [recovery](docs/backup.md) and [design brief](docs/evolution-brief.md) |
| [.github/workflows/](.github/workflows/) | Platform, admin and isolated fleet checks |

Use Node.js 24, npm, Python 3 and Bash. From the repository root, run the following in each app directory. Replace `platform` with `admin` for the standalone interface.

```sh
cd platform
npm ci
npm test
npm run build
npx playwright install chromium
npm run e2e
```

On Linux CI, use `npx playwright install --with-deps chromium` to install browser system dependencies. Run installer checks from the repository root.

```sh
sh build.sh
bash -n setup.sh
python3 -B -m unittest discover -s platform/tests -p 'test_*.py'
```

For the isolated fleet integration test, use Docker from the repository root.

```sh
docker build -f platform/tests/fleet.Dockerfile -t continet-fleet .
docker run --rm --network none --cap-drop ALL --add-host fixture.example.test:127.0.0.1 continet-fleet
```

Before submitting changes, run the checks for affected components, include the rebuilt installer when changing its sources and use synthetic data in screenshots. Local fixtures do not verify production connectivity or payment settlement.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
