# TON Liquidity AI

TON DEX liquidity research, pool scoring, historical scenario backtesting, and paper-position tracking.

> **Research bootstrap only.** No transaction execution module exists. The app does not custody funds, construct wallet messages, or enable autonomous execution.

## Current capabilities
- Typed normalized pool snapshot model with explicit AMM curve classification and strict API input validation.
- Fee/reward APR screening explicitly labelled **pre-IL APR**.
- Exact 50/50 constant-product IL scenario calculation from relative price ratio.
- Stable-swap, weighted, concentrated, and unknown curves are excluded from the constant-product strategy path.
- Historical constant-product LP scenario backtester with HODL comparison, interval fee estimates, realized rewards, and explicit costs.
- Conservative risk scoring and stale-data checks.
- Dashboard reports accepted snapshot freshness (fresh/stale/mixed/no data) and observation timestamps.
- Entry signals remain blocked until a validated position-specific IL, gas, slippage, and exit-cost model exists.
- STON.fi raw pool discovery adapter; malformed records are rejected, and normalization requires explicit fee-unit, pool-curve, and provider-timestamp resolvers.
- Read-only Telegram Mini App dashboard with TON Connect UI.
- GitHub Actions typecheck, tests, backend build, and Mini App build.

## Safety
- Paper/research mode only. No live order path exists.
- Never request, store, or transmit seed phrases or private keys.
- TON Connect currently displays the connected public address only; wallet proof verification is not implemented.
- Production snapshot ingestion fails closed unless `INGEST_API_TOKEN` is configured.
- Never commit secrets. Set deployment secrets in the hosting provider's environment settings.
- Do not interpret screening APR or backtest results as guaranteed future returns.

## Requirements
- Node.js 20+
- npm

## Run the backend
```bash
npm install
cp .env.example .env
npm run typecheck
npm test
npm run build
npm run dev
```

Backend endpoints:
- `GET /health` — liveness plus explicit persistence/readiness diagnostics.
- `GET /ready` — readiness; returns HTTP 503 when durable persistence is unavailable, PostgreSQL is unreachable, or the required schema/types have drifted.
- `GET /api/dashboard`
- `POST /api/pools/snapshot`

Set a randomly generated `INGEST_API_TOKEN` of at least 32 characters in production and send it as a Bearer token when ingesting snapshots. Production startup fails closed if the token is missing or too short. Only `TRADING_MODE=paper` is accepted.

**Persistence:** local development uses process-memory stores when `DATABASE_URL` is unset. Production requires `DATABASE_URL` and never falls back to memory. Before starting with PostgreSQL, apply `docs/postgres-persistence-schema.sql` using a controlled migration process; startup performs a live `SELECT 1` plus read-only schema/type verification and exits on failure. No schema migrations are run automatically. The HTTP server uses PostgreSQL for accepted snapshot history/current heads and paper positions, restores dashboard snapshots from the database, and checks database connectivity on `/ready` and `/health`. `SIGINT`/`SIGTERM` stop accepting HTTP requests and close the database pool. Store credentials only in the hosting provider's secret environment settings.

PostgreSQL durability does not mean the service has been deployed or externally provisioned. The database, schema, and `DATABASE_URL` still need to be configured in the hosting environment. `/health` remains a liveness endpoint (HTTP 200) and reports `ready=false` when the database probe fails; `/ready` returns HTTP 503 in that case.

## Run the Telegram Mini App locally
```bash
cd web
npm install
cp .env.example .env
npm run dev
```

Before deployment, replace the TON Connect manifest placeholders in `web/public/tonconnect-manifest.json` and set `VITE_TONCONNECT_MANIFEST_URL` to its public HTTPS URL. If the API is hosted on another origin, set `VITE_API_BASE_URL` in the Mini App and add that exact frontend origin to the backend `CORS_ORIGIN` allowlist.

## Example snapshot

Values below are illustrative only, not live pool data.

```json
{
  "poolId": "provider-pool-address",
  "dex": "stonfi",
  "poolCurve": "constant_product",
  "token0": "GRAM",
  "token1": "USDT",
  "tvlUsd": 100000,
  "volume24hUsd": 50000,
  "feeRate": 0.002,
  "rewardApr": 0,
  "volatility30d": 12,
  "observedAt": "2026-12-27T12:00:00.000Z",
  "source": "https://provider.example/pool"
}
```

## Model limitations
- Pre-IL APR annualizes a single 24h observation and is highly unstable; it is not a forecast.
- Constant-product IL math is a historical scenario formula, not a future price predictor. It is not valid for stable-swap or concentrated-liquidity positions.
- The backtester is for 50/50 full-range constant-product pools. It approximates fee share using initial capital divided by interval TVL and requires interval volume plus position-attributable reward/cost inputs.
- Net LP return remains unavailable until IL, fees/rewards, gas, slippage, and exit costs can be estimated for a specific position and holding horizon.
- Production DEX data ingestion and provider verification, historical market-data collection, strategy training/calibrated IL forecasts, TGCloud deployment, TON Connect proof verification, backup/restore validation, monitoring, and security audit remain incomplete. Generic HTTP snapshots and paper positions already use PostgreSQL when `DATABASE_URL` is configured; production startup verifies connectivity/schema and fails closed, but the managed database still must be provisioned and operated.

See [engineering status](docs/ENGINEERING_STATUS.md), [backtest formulas and assumptions](docs/BACKTESTING.md), and [DEX data-source research](docs/DATA_SOURCES.md).
