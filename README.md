# Dominion Grok

A Cloudflare-based crypto market monitoring and automated **paper-trading** desk.

Safety boundary
---------------

* Starts with a simulated USD 20 portfolio.
* Real-money trading, wallet signing, exchange orders, deposits and private-key handling are not implemented.
* Automated entries are paper-only and must pass deterministic risk validation.
* Missing or stale market/safety evidence blocks new entries.
* Paid services or plan upgrades require explicit owner approval.

Current architecture
--------------------

* **Cloudflare Worker:** HTTP API, market-data orchestration, deterministic agent engine, risk validation and paper execution.
* **Cloudflare D1:** paper portfolio, simulated trades, agent events and public wallet watchlist.
* **Cloudflare KV:** market snapshots, RugCheck reports, short-lived cache and scheduled-scan lock.
* **Workers AI:** optional advisory analysis only; it cannot approve or execute trades.
* **Cloudflare Static Assets:** responsive trading dashboard.

Public data sources
-------------------

* Kraken public spot API for BTC, ETH and SOL.
* GeckoTerminal public API for new Solana pools, token prices and pool metrics.
* RugCheck public token reports for mint/freeze authority, holder concentration and risk evidence.
* Public endpoints are rate-limited and may become unavailable. Stale data blocks new paper entries.

Paper-only strategy defaults
----------------------------

* Initial simulated balance: **$20**.
* Standard position: **5%** of available paper cash.
* Strong-momentum position: **8%**.
* Aggressive **40%** tier: disabled.
* Stop-loss: **20%** below simulated entry.
* BTC risk-off trigger: **2.5% hourly decline**, which halves the selected 5%/8% paper position size.
* Maximum simulated order size: **3% of the token's reported market capitalization**; missing market-cap data blocks entries.
* Minimum liquidity: **$10,000**.
* Maximum top-10 holder concentration: **25%**.
* Maximum normalized RugCheck score: **40**.
* Require revoked mint/freeze authorities, immutable metadata, a non-rugged report, positive 1h/5m momentum, fresh market data and a positive market-cap value.
* Maximum 3 open paper positions and at most 1 new simulated entry per minute.
* Simulation assumptions: 0.10% fee and 0.20% slippage per side; these are estimates, not exchange quotes.

These are conservative simulation defaults, not verified parameters from any promotional trading demonstration. The separate maximum-token-market-cap ceiling remains unset; the per-order size is still capped at 3% of reported token market capitalization. The Copy Activity Agent monitors up to five enabled public Solana wallet addresses stored in D1; it flags observed buys of at least $100 for review and never signs or copies real transactions.

API routes
----------

* `GET /` — dashboard
* `GET /api/health` — service and binding health
* `GET /api/markets/overview` — major markets and new Solana pools
* `GET /api/markets/solana/safety?address=...` — RugCheck evidence for one mint
* `GET /api/agents/status` — live status for the 12 agents and validated paper candidates
* `GET /api/risk/rules` — active paper risk defaults
* `POST /api/risk/validate` — validate a proposed paper signal without placing an order
* `GET /api/paper/portfolio` — simulated balance
* `GET /api/paper/trades` — simulated trade history
* `POST /api/ai/analyze` — bounded, advisory-only Workers AI analysis

Development
-----------

```
npm install
npm run dev
npm run typecheck
```

See [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md) for the staged delivery plan and operating constraints.

Free-tier expectations
----------------------

The project is designed around free tiers and public endpoints, subject to quotas, API limits and availability. Workers Cron runs at one-minute intervals; it is not a millisecond trading engine and does not promise unlimited scans.
