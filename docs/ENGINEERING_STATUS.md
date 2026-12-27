# Engineering status

## Implemented in bootstrap
- Typed normalized pool snapshot model.
- Independent fee APR calculation from 24h volume, fee rate, and TVL.
- Net APR screening deduction for configured IL and exit-cost estimates.
- Initial risk scoring for stale data, TVL, volume, volatility, and source verification.
- ENTER / NO_ACTION screening signals; no live order path exists.
- Paper position ledger interface and in-memory development implementation.
- Minimal HTTP API: health, dashboard, and authenticated-when-configured snapshot ingestion.
- Unit tests for core calculations and safety gates.

## Not implemented yet
- Verified live DEX adapters and provider schema validation.
- Persistent database implementation (the current ledger and snapshots are in-memory and reset on restart).
- Historical data ingestion, backtesting, model training, and calibrated IL model.
- Telegram Mini App frontend with read-only dashboard and TON Connect public-address display; TON Connect proof verification and bot notifications are not implemented.
- TGCloud deployment and platform-specific database/scheduler integration.
- Production authentication, rate limiting, observability, and security review.

## Critical modelling caveats
The current IL deduction is a deliberately crude screening proxy based on supplied volatility, not a validated IL forecast. Fee APR extrapolates one 24h observation over a year and can be badly biased by changing volume/TVL. Signals are research flags only, not investment recommendations. Never enable live transactions based on this bootstrap.
