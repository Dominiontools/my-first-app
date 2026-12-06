Dominion Grok — Build Plan
==========================

Operating boundary
------------------

* Paper trading only; initial simulated balance: USD 20.
* No private keys, wallet signing, deposits, or real-money order execution.
* Missing or stale market/safety evidence blocks new simulated entries.
* No paid service or plan upgrade without explicit owner approval.

Architecture
------------

* Cloudflare Worker: HTTP API, market-data orchestration, 12 deterministic agents, risk validation and paper execution.
* Cloudflare D1: portfolio, token-specific paper trades, wallet watchlist and agent events.
* Cloudflare KV: market snapshots, RugCheck reports, cache and scheduled-scan lock.
* Workers AI: optional advisory analysis only; deterministic rules remain authoritative.
* Cloudflare Static Assets: responsive market dashboard.

Data feeds
----------

* Kraken public spot API for BTC, ETH and SOL.
* GeckoTerminal public API for Solana pools and current prices, with DexScreener public API fallback for discovery and position prices when GeckoTerminal is rate-limited.
* RugCheck public reports for token authority, metadata, holder concentration and risk evidence.
* All sources are cached and rate-limited. A failed or stale source blocks new entries.

Conservative paper-entry rules
------------------------------

* Starting balance: $20.
* 5% standard position; 8% for strong 1h/5m momentum.
* 40% aggressive tier disabled.
* 20% stop-loss trigger checked by the one-minute scan; a fast price gap can produce a worse simulated fill, so it is not a guaranteed maximum loss.
* BTC one-hour decline of 2.5% or more halves the selected paper position size (5% becomes 2.5%; 8% becomes 4%).
* Each simulated order is capped at 3% of the token's reported market capitalization; missing market-cap evidence blocks entries.
* Minimum liquidity $10,000.
* Top-10 holder concentration maximum 25%.
* Maximum normalized RugCheck score 40.
* Require revoked mint and freeze authorities, immutable metadata, non-rugged report, positive 1h and 5m momentum, and fresh market data.
* Maximum three open paper positions and one new entry per scheduled scan.
* Paper simulation cost assumptions: 0.10% fee and 0.20% slippage per side.
* A separate maximum-token-market-cap ceiling remains unset; the per-order market-cap sizing cap is enforced.
* Copy-activity monitoring supports up to five user-provided public Solana wallet addresses, checks up to three recent transactions per wallet per scan, and flags estimated buys of at least $100 for review; it never copies automatically.

Automation
----------

A one-minute Cloudflare Cron Trigger refreshes public market data, checks open paper positions for the stop-loss, validates new candidates and may open at most one paper position per scan. It never submits real orders. The live Worker is deployed from `Dominiontools/my-first-app` on `main` at `https://my-first-app.oluwaloyesamuel52.workers.dev/`.

Verified deployment checks (6 Dec 2026): TypeScript CI passes; health, portfolio, trade history, risk rules, strategy, market overview and agent-status endpoints respond; the Solana fallback returned 19 fresh profiles; one validated 5% paper position was automatically opened by the scheduled scan. The Copy Activity Agent remains waiting for a user-provided public wallet watchlist.

Completion standard
-------------------

A stage is complete only after the relevant resource or feature has been created and verified. A deployed URL alone is not proof that market data, persistence, safety checks or simulated trading works. End-to-end tests must verify the live dashboard, data providers, D1 persistence, Cron activity, and paper-only safeguards.
