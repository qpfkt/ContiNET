# Checkout and accounting

[Back to the README](../README.md) · [Deployment](deployment.md)

## Purchases and renewals

- Checkout needs an enabled server with a working guard and a heartbeat less than 150 seconds old. For a new assignment the panel shows a pending purchase until the agent returns usable subscription URLs. The balance and plan clock change together on confirmation. An unconfirmed purchase expires after ten minutes without a charge.
- Each maintenance run renews up to 100 ready subscriptions in one transaction and handles up to 16 remaining accounts individually. Failed renewals retry after one minute, doubling up to an hour. The next run picks up the backlog.

## Allowance periods

A managed customer receives one allowance per plan term. A 30-day purchase beginning December 13 at 14:00 UTC runs until January 12 at 14:00 UTC. There is no January 1 reset. An early purchase of the same plan adds time and schedules the next allowance at the old expiry. After a lapse, the next term starts when the purchase is confirmed. Without renewal, access expires.

Migration 0010 carries forward the active calendar counter. It cannot reconstruct traffic discarded by earlier resets. Update the agents and guards on every managed server before enabling the new Worker. Shared links continue to use their configured calendar reset day.

## Traffic measurement

- The guard saves measured traffic every active poll. Bytes it cannot attribute to a subscription stay out of customer quotas. This can undercount connections that start and finish between samples.

## Deposits and address changes

- A deposit qualifies for automatic credit when the chain timestamp falls within the quote window, even if confirmation comes later. Staff review late payments, ambiguous reused amounts and missing or mismatched Solana references. The payment form explains when manual review is needed.
- Pause checkout before changing a wallet. Only outstanding live quotes on that network block rotation. While payments are enabled the watcher also checks retired addresses for 24 hours after rotation. It checks one retired address per tick.

## Diagnostics

- Worker diagnostics record fixed failure categories, status codes and aggregate renewal counts. Invocation logs and traces are disabled to keep subscription URLs out of routine diagnostics.
