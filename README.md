# TON Liquidity AI

TON DEX liquidity research, pool scoring, and paper-position tracking.

> **Current release: research bootstrap only.** This repository does not submit transactions, construct wallet messages, custody funds, or enable autonomous execution.

## What exists
- Typed normalized pool snapshot model.
- Fee APR screening from observed 24h volume, fee rate, and TVL.
- Net APR screening with explicit IL/exit-cost deductions.
- Initial risk scoring and stale-data entry gate.
- Research signals: `ENTER` / `NO_ACTION`.
- Paper position ledger interface.
- HTTP API for health, dashboard, and snapshot ingestion.
- Historical 50/50 constant-product LP scenario backtester with HODL comparison and explicit cost accounting.
- Unit tests and GitHub Actions CI.

## Safety defaults
- `TRADING_MODE=paper` is the only supported mode.
- No transaction execution module exists.
- Never request, store, or transmit seed phrases or private keys.
- Do not treat APR estimates or signals as guarantees or investment advice.
- Ingestion can be protected with `INGEST_API_TOKEN`; configure it in the deployment environment, never commit it.

## Quick start
Requires Node.js 20+.

Backend API:

Frontend Mini App (separate Vite app):

```bash
cd web
npm install
cp .env.example .env
npm run dev
```

Before deployment, replace the TON Connect manifest placeholders and set `VITE_TONCONNECT_MANIFEST_URL` to the public HTTPS manifest URL. The current UI only displays the connected public address; it does not verify TON Connect proofs or initiate transactions.

Requires Node.js 20+.

```bash
npm install
cp .env.example .env
npm run typecheck
npm test
npm run dev
```

API:
- `GET /health`
- `GET /api/dashboard`
- `POST /api/pools/snapshot` (Bearer token required when `INGEST_API_TOKEN` is configured)

Example snapshot:
```json
{
  "poolId": "provider-pool-address",
  "dex": "stonfi",
  "token0": "GRAM",
  "token1": "USDT",
  "tvlUsd": 100000,
  "volume24hUsd": 50000,
  "feeRate": 0.003,
  "rewardApr": 0,
  "volatility30d": 12,
  "observedAt": "2026-12-27T12:00:00.000Z",
  "source": "verified-provider-adapter"
}
```

The example values are illustrative only, not live pool data.

## Important limitations
- Snapshots and paper positions currently live in memory and reset on process restart.
- No verified provider adapter is enabled yet. Unknown or missing data must not be fabricated.
- The current IL deduction is a rough screening proxy, not a calibrated forecast.
- One 24h volume observation annualized into APR is highly unstable; production scoring must use historical windows and robust outlier checks.
- No production authentication, durable database, Telegram Mini App, TON Connect proof verification, or TGCloud deployment is included yet.

See [engineering status](docs/ENGINEERING_STATUS.md) and [data source research](docs/DATA_SOURCES.md).
