# Engineering status

## Implemented
- Added `docs/postgres-stonfi-v1-state-schema.sql` and `PostgresStonV1StateRepository`, a driver-injected durable STON.fi V1 state-history/head adapter with per-pool advisory locking, duplicate-seqno protection, immutable-history semantics, transactional retention, and real PostgreSQL 16 integration coverage. The adapter remains separate from generic HTTP persistence; it is not exposed by the current HTTP API.\n- Added an asynchronous `StonV1StateRepository` persistence contract for append/latest/list/close; the durable local file journal implements it with Promise-based reads, allowing a future remote database adapter without synchronous database access. The contract requires remote implementations to enforce per-pool ordering and atomically commit state history plus the current head; both file-journal and PostgreSQL implementations now exist; the STON.fi-specific PostgreSQL adapter remains separate from generic HTTP snapshot ingestion.
- Added `initializePersistence` and wired it into `src/server.ts`: development may use process-local research stores, while production refuses to start without `DATABASE_URL`; configured PostgreSQL must pass live `SELECT 1` and read-only schema/type verification before durable adapters are returned. The HTTP dashboard reads snapshots and paper positions from PostgreSQL, `/ready` checks live connectivity, failed bootstrap closes the pool, and SIGINT/SIGTERM close the HTTP server and pool. No migrations are run automatically; schema provisioning remains external.
- Snapshot write boundary is now an asynchronous `SnapshotAcceptanceStore` contract, so memory and PostgreSQL adapters can perform freshness checks, global pool-capacity enforcement, and immutable history/head updates inside one transaction. The PostgreSQL adapter also exposes ordered `listLatest()` and `countPools()` read methods for durable dashboard hydration; real-PostgreSQL integration coverage verifies the committed head view and count after retention. The in-memory adapter remains process-local. The HTTP server selects the PostgreSQL adapter when `DATABASE_URL` is configured; real PostgreSQL integration tests cover concurrent capacity enforcement, retention, latest reads, and runtime reinitialization. Database provisioning and credentials remain external.
- Snapshot storage contract now exposes an atomic `accept(snapshot, maxSnapshots)` operation; the in-memory implementation performs freshness, capacity, and mutation in one synchronous boundary. Direct `set` also rejects duplicate/out-of-order observations. Ingestion ordering uses strict calendar-valid timezone-qualified timestamps, preventing JavaScript date normalization from admitting impossible dates. Persistent adapters must implement `accept` transactionally.
- Journal lifecycle hardened: caller input is cloned before queuing, close blocks new appends and drains accepted writes, uncertain write/sync errors fault the instance until reopen/recovery, and recovery rejects invalid UTF-8. Standalone STON.fi V1 snapshot validation now checks strict calendar dates, fee component bounds and LP fee-rate consistency, including on the first persisted state.
- Added a one-shot STON.fi V1 read/verify/persist collector that composes the pinned pool and token-wallet reads with the asynchronous state repository; it appends only after wallet identity and reserve reconciliation pass and refuses to mix pool identities. This is not a polling scheduler or production ingestion service.
- Durable local `FileStonV1StateJournal` added: append-only JSONL, per-record SHA-256 chain, fsync before in-memory mutation, serialized appends, lifetime single-writer lock, strict replay/transition validation, and fail-closed handling of truncated/corrupt journals. This is local filesystem persistence only; not wired into HTTP ingestion, not a managed DB, and not suitable for ephemeral/serverless storage without a persistent volume.
- Bounded `StonV1StateHistory` added for verified V1 observations: append validates against the latest retained state before mutation, rejects leave history unchanged, and reads return defensive nested copies. This remains process-local and adapter-level; it is not wired to generic HTTP ingestion or durable storage.

- STON.fi V1 raw-state and LP-redemption boundaries now enforce the 256-bit atomic amount limit and a 78-digit pre-parse cap before `BigInt` conversion, including provider-injected pool/wallet reads and caller-supplied LP amounts; oversized values fail closed before downstream reconciliation or RPC calls.
- STON.fi V1 raw pool reader, wallet reconciler, LP redemption input, and sequential state validator all bound raw reserves, collected-fee amounts, wallet balances, and LP amounts to the non-negative 256-bit TVM integer range before `BigInt` conversion; tests cover oversized values and 10,000-digit payloads. The sequential validator additionally binds snapshots to the same pool, HTTPS provider endpoint, token masters/order, and wallet identities; requires both snapshots to be wallet-reconciled and binds them to the same pool, HTTPS provider endpoint, token masters/order, and wallet identities; rejects duplicate/regressing seqnos, conflicting roots at a shared seqno, and non-monotonic observation timestamps. Reports reserve deltas and seqno gaps; it is not cryptographic reorg/proof verification and does not create a live ingestion loop.
- Typed normalized pool snapshot model and strict numeric/source validation at ingestion.
- Fee and reward APR screening explicitly labelled as pre-IL APR.
- Exact 50/50 constant-product IL scenario formula from relative price ratio, with unit tests.
- Historical constant-product scenario backtester comparing LP value against HODL, with interval fee accrual, realized rewards, gas/other costs, exit costs, and input validation.
- Walk-forward regime performance attribution with fold-level drawdown, interval PnL dispersion, positive-interval rates, regime-conditional fold diagnostics, and configurable minimum regime sample thresholds (default 30 test intervals across 3 folds).
- Trailing-window market-regime diagnostics with separate trend, volatility, and TVL-deterioration axes; timestamp and input validation, configurable thresholds, insufficient-history state, and tests for future-data leakage. These deterministic heuristics are diagnostic only, not ML or trading signals.
- Generic expanding-window walk-forward fold builder with strictly chronological train/test separation, configurable test step and fold cap, and timestamp/order validation. It is a validation primitive, not a trained or optimized strategy.
- Constant-product historical data-quality gate checks timezone-qualified timestamps, chronological ordering, price/value/fee ranges, positive TVL, allocation-versus-TVL limits, configurable minimum history, and optional interval-gap warnings; blocking errors stop the backtest without silently repairing data.
- Entry gate unconditionally blocks ENTER signals until position-specific IL, gas, slippage, and exit-cost models are validated.
- Explicit pool-curve classification (constant product, stable swap, weighted variants, concentrated, unknown); risk scoring for stale/future data, TVL, volume, volatility, and unverified curve/source.
- Constant-product strategy gate rejects stable-swap, weighted, concentrated, and unknown curves.
- STON.fi raw pool discovery adapter; malformed records are rejected, and fee units, AMM curve, and provider timestamp must be explicitly resolved before normalization.
- Paper position ledger interface and in-memory development implementation.
- HTTP health, dashboard, and ingestion endpoints; production startup enforces paper-only mode and a strong ingestion token.
- Optional exact-origin CORS allowlist for cross-domain Mini App deployments.
- Payload size, JSON media type, strict UTF-8/JSON decoding, schema, numeric range, strict calendar-valid ISO timestamps, HTTPS source, and in-memory capacity checks.
- Ingestion rejects invalid initial timestamps as well as duplicate, out-of-order, and replayed snapshots so delayed provider responses cannot overwrite newer pool state.
- Snapshot storage enforces key/pool identity and validates positive safe-integer capacity limits before mutation; regression tests cover invalid timestamps, mismatched keys, and invalid limits.
- The in-memory store retains a bounded chronological snapshot history per pool (default 288 observations), with defensive-copy reads and bounded history queries. This supports local research only and is lost on process restart.
- Snapshot acceptance is isolated behind a store contract; the in-memory implementation enforces freshness and capacity before mutation, returns defensive copies, and prevents callers from mutating stored state through input/get/list references. Focused tests cover state preservation, mutation isolation, and pool-capacity behavior.
- Bounded per-pool snapshot history in the in-memory store (default 288 observations); history reads return the newest requested observations in chronological order and defensive copies. Retention is process-local and lost on restart; it is not durable historical storage.
- Dashboard freshness is calculated from accepted observations at request time, with fresh/stale/mixed/no-data states and oldest/newest timestamps; the Mini App displays the summary.
- Read-only Telegram Mini App dashboard with TON Connect UI; wallet proof verification is not implemented.
- Structural LP redemption observation gate with exact DEX/pool/token identity, normalized LP-supply share, freshness and HTTPS source checks; wired into whole-position exit assessment.
- GitHub Actions workflow for backend tests/typecheck/build and Mini App build.


- Telegram Mini App dashboard polling now validates the full `/api/dashboard` runtime payload before rendering: bounded pool/position counts and identifiers, finite monetary values, signal/model enums, bounded warning/rationale text, canonical ISO timestamps, and internally ordered freshness timestamps. Invalid or oversized responses are rejected while the last known-good dashboard remains visible; this is a client-side display boundary, not a substitute for server-side validation.

## Not implemented
- Production-ready DEX ingestion and verified fee/volume semantics for all providers.
- Live PostgreSQL provisioning and migration execution in the hosting environment; production server startup now requires DATABASE_URL, performs live connectivity and read-only schema/type checks, and wires the generic snapshot and paper-ledger adapters. No automatic migrations are performed, and the database URL/schema still require operator provisioning.
- Walk-forward validation, calibrated future IL forecasts, and strategy training.
- Position-specific concentrated-liquidity valuation for TONCO.
- TON Connect proof verification, Telegram bot notifications, and authenticated user sessions.
- TGCloud deployment, platform database/scheduler integration, monitoring, and security audit.

## Model limitations
- The displayed pre-IL APR annualizes a single 24h observation and is highly unstable; it is not a forecast.
- The current backtester is a historical scenario tool for 50/50 full-range constant-product pools only. Fee share is approximated using initial capital divided by interval TVL; it requires interval volume and position-attributable reward/cost inputs.
- Constant-product IL function is a deterministic historical scenario formula, not a future price predictor and not applicable to stable or concentrated-liquidity pools.
- No net LP return is emitted until IL, fees/rewards, gas, slippage, and exit costs can be estimated for a specific position and holding horizon.
- The system remains paper/research only. No transaction execution code is present.


## Deterministic LP stress testing

Added `src/backtest/stress-test.ts` with a deterministic stress runner for the existing 50/50 full-range constant-product historical scenario model. Scenarios explicitly scale relative price ratio, HODL basket USD value, interval TVL, interval volume, and LP fee rate, and can apply a one-time additional exit-cost assumption. The runner compares stressed results against the unchanged baseline and reports absolute deltas.

The scenario engine delegates both baseline and shocked histories to the canonical backtest/data-quality gate. It rejects invalid factors, shocked TVL below the simulated allocation, and fee rates outside the accepted bounds. It does not generate market data, estimate probabilities, infer a HODL USD mark from a relative price ratio, or model executable exit depth/slippage. Stress factors remain explicit research assumptions; this module does not authorize ENTER/EXIT or real execution.


## Constant-product exit quote research model

Added `src/engine/exit-quote.ts` and focused tests. The model calculates constant-product swap output from explicit reserves and an exact normalized input amount, separates curve impact from fee impact, estimates USD slippage from an independently timestamped output-token price, adds explicit gas cost, and blocks stale observations, excessive reserve-share usage, excessive total impact, and uneconomic gas. It requires HTTPS source identifiers and explicit policy thresholds.

This is a swap-only research quote, not an LP redemption calculator or executable DEX quote. It is not connected to live ingestion and does not change the unconditional ENTER block. Production integration still requires verified reserve semantics, token decimals, LP redemption amounts, routing, chain gas estimates, and transaction-level simulation.


## Whole-position exit economics

Added `src/engine/position-exit.ts` with tests. It combines the token0 and token1 swap quotes after a verified DEX-specific adapter supplies exact normalized redemption quantities. The aggregation requires both legs to settle into the same asset, checks exact quote/input amount correspondence and quote accounting consistency, and reports spot-marked gross proceeds, slippage, gas, total exit costs, net proceeds, and net PnL/return versus an explicit USD cost basis. Either blocked leg blocks the complete estimate and returns null PnL fields.

The helper deliberately does not calculate LP redemption or infer LP-token balances from generic pool reserves. DEX-specific redemption semantics, token decimals, route construction, and transaction-level execution still require verified adapters. Gas estimates must not be double-counted when both legs are part of one transaction. This is a research-only accounting layer and does not change paper-only mode or the ENTER gate.


## LP redemption observation boundary

Added `src/adapters/lp-redemption.ts` with focused tests. The validator binds a redemption observation to the expected DEX, pool ID, and exact token order; validates positive normalized LP supply/redemption amounts; computes the LP-supply share; and blocks stale/future or oversized observations. It is connected to `assessPositionExitFromRedemption`, which will not aggregate either swap leg when redemption is blocked.

This is a structural and freshness gate, not provider authentication or proof of an executable/on-chain redemption. Redemption quantities must still come from a DEX-specific quote/decoder whose semantics are independently verified. The module deliberately does not derive token outputs from generic reserves or assume universal LP redemption math. No DEX redemption endpoint is currently wired to it.


## STON.fi V1 expected-liquidity adapter

Added `src/adapters/stonfi-v1-redemption.ts` with tests. It converts raw atomic-unit values from the official SDK V1 `PoolV1.getExpectedLiquidity` getter into the normalized LP redemption observation contract. It requires explicit pool/token identity, token and LP decimals, the user's LP amount, total LP supply, both expected token outputs, a timestamp, and a source URL. The generic LP redemption gate then applies freshness and position-share limits before the result can reach whole-position exit accounting.

This is read-only normalization only: no SDK dependency, RPC call, wallet connection, burn transaction, or live provider integration was added. The adapter is V1-only; other STON.fi contract versions require their own independently verified implementation. The user LP balance, total supply, token decimals, getter outputs, and observation timestamp must be read from compatible chain state. Conversion uses JavaScript number arithmetic and is not suitable for arbitrary-precision financial settlement.


## STON.fi V1 coherent redemption snapshot gate

Added `src/adapters/stonfi-v1-redemption-snapshot.ts` with tests. It composes the existing V1 atomic-unit normalizer with additional structural checks: the LP wallet address must match the expected wallet, its owner must match the requested owner, its jetton master must be the pool/minter, the getter must target that same pool, and all three reads must carry the same non-empty provider-defined block anchor. The exact LP amount passed to the expected-liquidity getter must match the position amount and fit within both the wallet balance and total LP supply.

This does not fetch data, derive the expected LP wallet address, authenticate the RPC provider, or prove that a provider's block identifier is canonical. The caller must independently verify wallet derivation against the pool minter and obtain all reads from a trusted provider at the same chain state. A matching block label is a consistency requirement, not cryptographic proof. No wallet signature, burn, transaction, or live trading path is introduced.

## STON.fi V1 pinned read orchestration

Added `src/adapters/stonfi-v1-read-provider.ts` and tests. The orchestration captures one masterchain seqno/root hash, derives the owner's LP wallet address via the pool getter, reads the LP minter's total supply, reads that LP wallet's owner/master/balance, and reads expected liquidity for the exact LP amount. All reads are requested at the captured seqno and must report the same seqno and root hash. The existing strict snapshot normalizer then verifies wallet ownership, minter identity, amount limits, and converts atomic values.

This is a provider-injected read pipeline, not yet a concrete TON Center HTTP implementation. The provider must implement pinned get-method calls correctly; the orchestrator validates reported anchors but cannot cryptographically authenticate them or verify liteserver proofs. It fails closed on provider errors and has no cache fallback. No transaction or signing functionality is present.


### TON block root-hash encoding hardening

The STON.fi V1 read orchestrator now accepts either a 64-character hexadecimal root hash or TON Center's canonical base64 representation of exactly 32 bytes. Comparisons normalize both representations to the same bytes, and malformed/non-canonical base64 is rejected. This avoids treating the API's serialized `root_hash` as hex-only data.

Important integration boundary: TON Center `runGetMethod` accepts a masterchain `seqno` for historical state queries, while its response also carries a `block_id` for the execution context. A concrete provider must correctly interpret the endpoint's block semantics; it must not blindly compare a shard block root hash with the masterchain root hash. The current provider interface remains an injected contract and no live HTTP provider is claimed.


## Concrete TON Center STON.fi V1 read-only provider

Added `src/adapters/toncenter-stonfi-v1-provider.ts` using `@ton/core`. It calls TON Center API v2 `getMasterchainInfo` and `runGetMethod`, pins each getter request to the captured masterchain seqno, encodes owner-address slice BOCs, decodes address/number stack entries, and reads the STON.fi V1 `get_wallet_address`, `get_jetton_data`, `get_wallet_data`, and `get_expected_liquidity` methods. It validates response envelopes, getter exit codes, stack shape/types, execution block identifiers, HTTPS endpoint configuration, redirects, request timeout, and optional API-key header handling. The anchor cache is bounded; there are no retries or stale-data fallbacks.

TON Center's returned `block_id` is preserved as execution-block metadata and is not conflated with the masterchain anchor: the getter may execute against a basechain shard block. The adapter sends the selected masterchain seqno but cannot independently prove provider honesty or verify liteserver state proofs. The current implementation is concrete RPC transport + parsing, not trustless verification.

The provider is not yet connected to scheduled ingestion, user-specific position discovery, dashboard endpoints, or automated decisions. It is read-only and STON.fi V1-only; no signing, burn, transaction submission, or live trading path was added.


### LP redemption block-context audit trail

`LpRedemptionObservation` and its assessment now optionally retain the requested masterchain seqno/root hash plus each getter's returned execution block ID. The STON.fi V1 read orchestrator attaches all four method/block pairs only when every read includes execution metadata; partial metadata fails closed. The generic LP redemption gate validates the structure and preserves a defensive copy. This improves traceability but does not turn provider-reported block metadata into cryptographic state proof.


## STON.fi V1 pinned on-chain pool-state reader
Added `src/adapters/stonfi-v1-pool-state.ts` and extended the TON Center API v2 provider with the read-only V1 `get_pool_data` getter. The reader pins the call to a captured masterchain seqno, rejects mismatched anchors, validates raw reserves and fee-component bounds, preserves execution-block metadata, and normalizes only the LP fee component using the 10,000 divider. Protocol and referral fees remain separate and are not credited to LPs.

This is raw on-chain state, not a complete market snapshot. It does not infer token decimals, token master identities, USD prices, TVL, volume, APR, rewards, or a trading signal. Token wallet ownership/master metadata and independent market valuation still need verification before any USD-valued pool snapshot can be admitted. The implementation is read-only and does not relax the unconditional ENTER block or enable transaction execution.


## STON.fi V1 pool token-wallet identity verification
Added `readVerifiedStonV1PoolState` to the STON.fi V1 read-only pool-state adapter. After reading `get_pool_data`, it reads `get_wallet_data` for each token wallet at the same captured masterchain seqno. The result is accepted only if each wallet address matches the pool getter, each wallet owner is the pool contract, and each jetton master matches the explicitly configured expected token master in exact token order. Wallet balances must be positive; any anchor mismatch or identity mismatch fails closed.

This validates provider-reported on-chain getter structure only. It does not authenticate the RPC provider, verify state proofs, establish that a configured master is an economically legitimate token, retrieve token metadata decimals, or provide USD valuation/TVL/volume. No trading signal or transaction path is enabled.


### TON Center response resource limits
The concrete read-only TON Center provider now enforces a configurable response-body cap (default 1 MiB, allowed 1 KiB–16 MiB), checks both `Content-Length` and streamed bytes, and requires strict UTF-8 before JSON parsing. Oversized or malformed responses fail closed. This bounds response-memory use but does not authenticate the RPC provider or verify state proofs.


### TON Center TVM integer bounds
The read-only provider bounds numeric stack parsing before `BigInt` conversion. It accepts non-negative values below `2^256` (the positive range of the signed 257-bit TVM integer representation) and rejects oversized decimal text or values outside that range. Regression tests cover the maximum accepted value, an overlong representation, and the first out-of-range value. This is parser hardening only, not proof verification or market-data validation.


### STON.fi V1 reserve and Jetton Wallet balance reconciliation

Added exact token-accounting reconciliation to `readVerifiedStonV1PoolState`. For each token, the observed Jetton Wallet balance must equal the pool's AMM reserve plus its separately tracked collected protocol fees. The invariant is grounded in the upstream STON.fi V1 contract implementation: swaps adjust reserves and collected-fee counters separately, while fee collection transfers the accumulated amount and resets the counter ([router-calls.func](https://github.com/ston-fi/dex-core/blob/6ab5b1cb3ddb6a37a070f980bae84acbb0197814/contracts/pool/router-calls.func), [pool.func](https://github.com/ston-fi/dex-core/blob/6ab5b1cb3ddb6a37a070f980bae84acbb0197814/contracts/pool.func)); the getter exposes reserves and collected protocol fees as separate fields ([official V1 pool reference](https://docs.ston.fi/developer-section/dex/smart-contracts/v1/pool)).

The comparison uses `BigInt` exact arithmetic and rejects both wallet deficits and unexplained excess balances. Tests cover exact reconciliation, excess, deficit, and rejection of an otherwise identity-valid pool with inconsistent accounting. This invariant is specifically audited for STON.fi V1 and must not be generalized to V2 or other DEXs. It remains provider-reported state validation, not cryptographic proof verification; no live trading or ENTER authorization is added.



### Jetton metadata provenance and exact atomic conversion

Added `src/adapters/jetton-metadata.ts` with tests. Metadata is accepted only when its master address exactly matches the configured token, its resolver ID is allowlisted, its name/symbol and decimals are valid, and its timestamp is fresh and timezone-qualified. This is a trusted-resolver boundary, not a cryptographic proof or direct TEP-64 decoder. Arbitrary metadata URLs are not fetched, preventing untrusted on-chain URI values from becoming an SSRF/network-fetch path. The resolver must independently validate the TEP-64 content and any on-chain commitment before returning a candidate.

The same module provides exact `BigInt` conversion from atomic Jetton amounts to decimal strings, with no floating-point rounding and explicit bounds. This should be preferred for raw reserve and balance normalization. It does not yet create a USD market snapshot; token prices, decimals provenance and RPC state proof still require independent validation.


### Independent Jetton USD price consensus gate

Added `src/adapters/token-usd-price.ts` with tests. The gate validates exact token-master identity, trusted source IDs, unique source IDs and provider groups, HTTPS source references, positive finite USD prices, timezone-qualified valid timestamps, freshness/future skew, and maximum deviation from a median consensus. Default minimum is three independent sources; policy controls the allowed deviation.

The gate only assesses already retrieved and normalized observations. It does not fetch URLs, authenticate providers, or prove that distinct provider groups are economically independent. The operator-maintained trust registry must map each source to its actual upstream market-data origin. A missing, stale, correlated, or divergent price set must block USD valuation and downstream LP scoring. No live market source or automated trading path is configured by this change.


### STON.fi V1 verified reserve USD valuation

Added `src/adapters/stonfi-v1-valuation.ts` with tests. It requires the already reconciled STON.fi V1 pool state, trusted metadata assessments for both exact Jetton masters, and independent price consensus for both tokens. It checks token order/identity and a bounded timestamp skew across pool state, metadata, and all price observations, converts atomic reserves with the exact decimal-string helper, then calculates reserve TVL from USD prices.

Only AMM reserves are valued; separately collected protocol fees are excluded from LP reserve TVL. The output deliberately is not a generic `PoolSnapshot`: 24h volume, rewards, APR and trading signal remain absent until separately validated sources are integrated. Final USD arithmetic uses finite JavaScript numbers, while token amounts remain exact decimal strings. This does not authenticate RPC or price providers and does not change paper-only mode or ENTER restrictions.


### Independent pool-volume consensus and fee APR screening

Added `src/adapters/pool-volume.ts` with tests. The volume gate requires the exact DEX/pool identity, allowlisted source IDs, unique provider groups, HTTPS provenance, valid timestamps, a trailing 24-hour window, freshness, and bounded disagreement. The median is used only after all source checks pass.

The same module adds a fee APR screening calculation from consensus 24h USD volume, the LP-distributed fee fraction only, and verified TVL whose valuation timestamp aligns with the volume window end. It annualizes one day's fees by 365 and explicitly excludes IL, rewards, compounding, gas, slippage and exit costs. This is not net APR, a forecast, or an actionable signal. Source independence is not cryptographically established; the trust registry must map independent upstreams correctly.


### Integrated STON.fi V1 fee APR provenance

Added `src/adapters/stonfi-v1-fee-apr.ts` with focused tests. The helper binds LP fee rate to the reconciled STON.fi V1 pool state, TVL to the USD valuation of that exact pool address and token order, and volume to the caller's canonical pool ID with DEX identity `stonfi`. It delegates the final arithmetic to the existing fee APR screening function, preserving its timestamp-alignment guard. The helper does not assume that a canonical provider pool ID is identical to an on-chain pool address.

Tests cover the valid join and reject cross-pool valuation, wrong DEX/volume identity, unreconciled pool state, token-master order mismatch, invalid LP fee, and timestamp skew. This closes a provenance-mixing risk but does not produce net yield or an actionable signal. The 24-hour annualization remains a gross screening estimate; IL, rewards, compounding, gas, slippage and exit costs are excluded.

### STON.fi V1 fee APR integration-boundary hardening

Hardened `estimateStonV1FeeApr` with runtime consistency checks before annualization. It now rechecks both token-wallet ownership/address and exact reserve-plus-collected-fee accounting, verifies the LP fee fraction against the raw V1 fee integer and 10,000 divider, recomputes TVL from the valuation's token amounts and USD prices, and validates volume source-count/ID consistency. Regression tests cover tampered TVL, LP fee drift, wallet/reconciliation mismatches, and malformed consensus metadata.

These checks defend against accidental or malicious mutation of typed objects between adapters. They do not authenticate TON Center or market-data providers, establish true source independence, or provide cryptographic state proofs.

### Constant-product marked-equity risk diagnostics

Extended the historical 50/50 full-range constant-product scenario backtest with chronological marked-equity risk outputs: maximum peak-to-trough drawdown in USD and percent, worst bar-to-bar marked PnL, and positive marked-interval rate. The equity path begins at initial capital and marks simplified LP principal plus cumulative attributable fees/rewards less cumulative position costs. The terminal mark includes the one-time exit cost in drawdown; that one-time cost is not assigned to a historical interval, so it is excluded from worst-interval PnL and positive-interval rate.

The backtest now explicitly rejects non-finite intermediate or final arithmetic instead of returning Infinity/NaN risk or return metrics. Tests cover a loss path, recovery path, terminal exit cost and arithmetic overflow. These metrics inherit the existing fixed initial-capital/TVL fee-share proxy and bar-close sampling limitations; they are not transaction-level drawdown or a forecast.


Stress-test output now compares baseline and stressed marked-equity risk as well as terminal economics: max drawdown in USD and percentage points, worst interval PnL, and positive interval rate percentage-point change. Comparison arithmetic is checked for non-finite overflow. This remains deterministic scenario analysis over supplied historical bars, not a probability model or forecast.


### Full-cost LP position accounting

The constant-product backtest now exposes operating costs and one-time exit cost as separate result fields, while retaining the aggregate costs field for compatibility. Added `summarizePositionEconomics` to account for a one-time entry cost paid in addition to deployed principal. It reports total cash outlay, net LP PnL/return on total outlay, HODL net comparison, fees, rewards, operating/entry/exit costs and LP-vs-HODL outperformance. It validates cost-breakdown consistency and rejects non-finite arithmetic. This remains a historical accounting layer; it does not source or validate actual execution costs.


### Chronological dynamic fee-share sensitivity

Added `src/backtest/fee-allocation.ts` with two explicit modes: legacy `fixed_initial_capital` and opt-in `dynamic_marked_equity`. Dynamic mode uses prior-interval marked LP equity (including prior accrued fees/rewards net of costs) as the next interval's fee-share capital; the first interval starts at initial capital, so same-bar end marks cannot leak into fee calculations. Both constant-product backtest and walk-forward regime evaluator use the same allocation helper. Walk-forward fee-share state is calculated chronologically over canonical source history before OOS interval attribution, not reset at fold boundaries. The selected mode is reported in backtest results. Invalid inputs, non-finite arithmetic, or modeled share capital above interval TVL fail closed. Dynamic mode is a sensitivity/reinvestment proxy, not verified LP-token ownership or actual fee compounding; fixed mode remains the default.


### Whole-position exit quote integrity checks

Constant-product exit quotes now retain the reserve balances, fee fraction, and output-token USD price used by the calculation. Before combining two legs into a position-level proceeds/PnL estimate, the aggregator independently recomputes the constant-product output, spot output, fee, curve/fee/total impact, reserve share, USD slippage, gross proceeds, and net proceeds from those retained inputs. It rejects mutated or internally inconsistent quote fields and rejects contradictions between a quote's ready/blocked status and its reason list.

This is an arithmetic-integrity check across in-memory adapter boundaries, not provider authentication, state-proof verification, or a guarantee that a quote remains executable. Freshness limits and provenance still originate in the quote creator; callers must not treat a structurally consistent quote as live execution authorization.


### Exit-route token identity binding

Exit quotes now retain explicit DEX, pool, input-token, and output-token identity alongside the reserve/fee snapshot. The whole-position aggregator requires each quote's input token to match the exact token returned by LP redemption and its output token to match the declared common settlement asset. This prevents a mathematically valid quote for a different token pair from being silently attached to a position leg. Route identity is carried for auditability; it is not proof that the pool address, DEX contract, or provider observation is authentic. The caller must still resolve and verify those identities against trusted on-chain state. The two swap routes are not assumed to be the underlying LP pool.


### Exit quote provenance and freshness retention

Exit quote results now retain the original pool and price source URLs, both observation timestamps, the quote's as-of clock, and the maximum accepted age policies. Before whole-position aggregation, each leg revalidates HTTPS source syntax, timezone-qualified timestamps, exact age calculations, and that stale or excessively future-dated observations cannot be marked ready. This prevents accidental mutation of quote freshness fields or loss of source references between in-memory stages.

The as-of clock and source URLs remain caller/provider-supplied metadata. They are not cryptographic attestations, authenticated provider identities, or proof that the observations remain current at the moment of execution. A structurally consistent quote remains research-only and must be refreshed and independently verified before any real-world transaction.


### Constant-product post-swap reserve transition diagnostics

Exit quotes now expose a deterministic reference transition for the generic fee-on-input constant-product model: post-swap input/output reserves, pre/post reserve product (invariant), effective execution price, and output-reserve depletion fraction. The position-exit aggregator independently recomputes every field and rejects tampering, non-positive post-reserves, non-finite invariant arithmetic, or a material invariant decrease. The reference transition assumes the full input including fee remains in pool reserves; fee accounting and invariant behavior must be audited separately for each DEX/version before treating it as protocol-exact. These fields are diagnostics over supplied reserves, not an on-chain execution quote, and do not establish provider authenticity, routing, transaction success, or real slippage.

### STON.fi V1 repository contract semantics

Made the asynchronous `StonV1StateRepository` consistency contract explicit in its public interface and adapter documentation. Implementations must validate the initial snapshot and every forward transition, keep rejected writes invisible, make successful writes durable before exposing them, serialize concurrent appends in invocation order, return defensive copies, and provide bounded chronological history (oldest retained entry first). `close()` must be idempotent, drain accepted writes, and reject new writes. The file journal currently satisfies these semantics for one process and one writer; a future PostgreSQL implementation must enforce them with a per-pool transaction/lock and atomic history-plus-head commit. The interface change does not add a database driver or prove database behavior.



Follow-up hardening: the one-shot observation flow checks the repository's current pool identity before append, rejects accidental cross-pool wiring, and explicitly reports masterchain seqno gaps (`sequenceGap`, `skippedMasterchainBlocks`) on accepted transitions. The repository append remains the atomic authority for concurrent ordering; the preflight check alone is not a concurrency lock. A seqno gap is reported, not silently treated as continuous coverage.


### STON.fi observation continuity diagnostics

The one-shot observation result now surfaces continuity metadata derived only from the repository's committed transition: `sequenceGap`, `seqnoDelta`, and `elapsedMs`. The first observation has no prior transition and reports null delta/elapsed values. A valid forward transition with a seqno jump remains persisted but is explicitly marked as a gap; this preserves the audit record while preventing downstream monitoring from assuming uninterrupted coverage. This diagnostic does not establish shard-block completeness or TON finality.


### Journal health and recovery visibility

The STON.fi V1 local journal now exposes non-sensitive diagnostics for lifecycle state, retained history size, journal bytes, configured/remaining capacity, and latest retained masterchain seqno. Tests verify empty state, post-append counters, close status, and counters reconstructed after restart. The diagnostics intentionally omit paths, provider URLs, credentials, and raw snapshots. They are local counters, not distributed monitoring or backup verification; capacity exhaustion remains fail-closed and requires a separately reviewed archive/rotation procedure.


### STON.fi V1 retained-history health assessment

Added `assessStonV1ObservationHealth` to classify the repository's retained observations as no data, fresh/contiguous, fresh/with gaps, stale, or invalid. It checks timestamp and seqno ordering, computes age against an explicit maximum age, and counts skipped masterchain seqnos within the retained window. Stale data takes precedence over gap/continuity classification. The report explicitly says `retained_window_only`; it does not claim complete lifetime coverage, shard-block completeness, TON finality, or reorg-proof history. Tests cover empty history, contiguous data, multiple gaps, stale data, future timestamps, unordered history, and invalid policy arguments.

The retained-history health check now independently rejects timezone-less/impossible calendar timestamps and mixed pool, contract-version, or provider-source identities within one history window. Added focused regression tests. It remains a diagnostic layered over repository validation, not a replacement for it.


### STON.fi V1 serialized observation supervisor

Added `src/adapters/stonfi-v1-observation-supervisor.ts` with lifecycle and concurrency tests. The supervisor runs an immediate observation followed by fixed-delay cycles, never schedules the next cycle until observation and health assessment complete, and coalesces concurrent manual cycle requests onto one in-flight operation. Start is idempotent; stop cancels future scheduling and drains the active cycle. A cycle is healthy only when the observation is accepted and retained history is fresh and contiguous; gaps, stale/no/invalid data, rejected observations, invalid clocks, and health failures are degraded. Diagnostics retain sanitized counters/results only, not exception messages or credential-bearing URLs.

This is an in-process scheduler only. It is not durable across process restarts, a distributed lock/lease, a provider-call timeout, or a cloud scheduler. Stop intentionally waits for in-flight provider/storage work rather than racing an uncancelled operation that could append after shutdown. Journal recovery remains independent. Paper/research restrictions and the unconditional real-execution disablement are unchanged.


### Atomic compaction for the local STON.fi journal

Added `FileStonV1StateJournal.compact()` and tests for bounded-window retention, replay after compaction, append/compaction queue ordering, empty journals, and shutdown draining. Compaction validates the retained history, writes and fsyncs a temporary file, atomically renames it into place, then fsyncs the containing directory before advancing in-memory hash/byte counters. A failure before replacement leaves the original file authoritative; a failure after replacement marks the instance faulted because durability is uncertain and requires reopening/replay.

Compaction deliberately retains only the configured in-memory history window and resets the hash chain from a new genesis at that retained boundary. It is not an archival backup, signed checkpoint, remote replication, or protection against a malicious rewrite of the entire retained file. Operators still need an independent off-host backup/retention policy before production use.

### STON.fi V1 PostgreSQL durable repository implementation

Added `PostgresStonV1StateRepository` behind the existing asynchronous repository interface, with an injected node-postgres-compatible pool. Each append validates the candidate snapshot and configured pool scope before opening a transaction, acquires a transaction-scoped advisory lock namespaced to that pool, reads and validates the committed head, then inserts immutable history, advances the head, and prunes the retained window before one commit. Any failure attempts a rollback; the shared pool remains owned by the application and is not closed by the repository. Reads decode and revalidate persisted snapshots and return detached copies.

Added `docs/stonfi-v1-state-postgres-schema.sql` with pool/seqno primary-key identity, root hash and observation metadata constraints, JSONB identity checks, recent-history index, and a head foreign key that prevents pruning the current head. Unit tests use a deterministic fake SQL pool to cover forward transitions, retained history, head updates, defensive reads, transaction rollback, duplicate seqnos, pool scoping, and closed lifecycle.

This is an implementation and schema, not a connected database deployment: no PostgreSQL driver/dependency, connection string, managed service, migration runner, server-startup wiring, or production backup/restore test has been added. The adapter stores provider-reported observations and does not provide cryptographic TON state proofs, canonicality, or finality. Paper/research-only operation and real-order disablement remain unchanged.


## Server readiness and persistence truthfulness

The HTTP server now reports its storage class and durability properties explicitly. The current snapshot store and paper ledger are process-local, so `/health` reports liveness plus degraded readiness metadata and `/ready` returns HTTP 503 in production. Readiness policy is isolated in `src/server/readiness.ts` and tested independently: production readiness requires both durable storage and restart safety, not merely a configured database URL. Development/research mode remains usable with memory storage.

The STON.fi V1 PostgreSQL adapter is a separate domain-specific repository and is not interchangeable with the generic HTTP snapshot store or paper ledger. The server intentionally does not advertise PostgreSQL readiness until compatible durable adapters, schema verification, and startup/shutdown lifecycle integration exist. No database URL, credential, or driver is currently configured by this change; no live trading path is introduced.


### Generic PostgreSQL adapters for HTTP snapshots and paper positions

Added `PostgresSnapshotAcceptanceStore` as a pg-compatible injected-pool adapter for the generic `PoolSnapshot` contract, distinct from the STON.fi V1 state repository. It acquires a global capacity advisory lock followed by a pool-scoped advisory lock, checks the current head, enforces pool capacity, inserts immutable history, advances the head, and commits the acceptance decision in one transaction. Duplicate/out-of-order observations and capacity overflow return explicit rejection reasons; SQL failures attempt rollback and always release the checked-out client.

Added `PostgresPaperLedger` for durable paper-position upserts and ordered open-position reads. Position identity, timestamps, status, and non-negative finite monetary values are validated before writes. The adapter only stores research records; it has no wallet, signing, or transaction-broadcast capability. Added `docs/postgres-persistence-schema.sql` for the generic snapshot tables and paper-position table with constraints and indexes.

These adapters are not yet wired into `src/server.ts`: the server still uses process-memory stores, has no PostgreSQL driver or connection configuration, and does not run or verify migrations. The current schema file is a migration input, not an automatically applied migration. Consequently production readiness remains degraded until the adapters are integrated with async read APIs, a managed database, startup verification, graceful pool shutdown, and restart/restore tests. The PostgreSQL adapters are covered by CI integration tests against an ephemeral PostgreSQL 16 service. The generic snapshot adapter now supports a configurable per-pool retained-history limit and prunes old rows in the same transaction as the accepted head update; its real-database retention, stale-observation, and global-capacity tests are running in CI. The HTTP server remains on process-memory stores until full startup wiring, migration verification, and graceful shutdown are implemented.
### PostgreSQL persistence schema type verification

Strengthened `verifyPostgresPersistenceSchema` to validate PostgreSQL native column types in addition to required column names. The verifier now rejects incompatible types such as `text` where the persistence contract requires `jsonb`, `timestamptz`, or `numeric`, and reports missing and incompatible columns separately. Added regression coverage for incompatible native types. Verification remains read-only and does not apply migrations or connect the verifier to HTTP startup; production readiness remains degraded until full server lifecycle wiring is implemented.
### Live PostgreSQL persistence health probe

Added `verifyPostgresPersistenceHealth(pool)`: it executes a live `SELECT 1` probe and then verifies the required persistence schema and native column types. A configured connection string is not considered proof of health; either query failure or schema mismatch rejects verification. The check is read-only and intended as a startup/readiness building block. It is not yet wired into the HTTP server, and the server continues to use process-local stores with production readiness degraded.

## Current HTTP persistence status — 2026-12-29

This section supersedes earlier historical notes in this document that describe the generic HTTP PostgreSQL adapters as not yet wired. The current `src/server.ts` calls `initializePersistence` before listening. In production, startup requires both `DATABASE_URL` and a strong `INGEST_API_TOKEN`; PostgreSQL must pass a live `SELECT 1` and read-only verification of all required generic persistence columns and native types. Startup fails closed and closes the pool if connection or schema verification fails. Schema application remains an explicit operator/migration step; the application does not auto-migrate.

When initialized with PostgreSQL, the HTTP API uses `PostgresSnapshotAcceptanceStore` for atomic snapshot acceptance and dashboard reads, and `PostgresPaperLedger` for paper-position reads/writes. There is no silent production fallback to process memory. In development without `DATABASE_URL`, process-local stores remain available. `/health` is a liveness endpoint that also reports degraded readiness; `/ready` performs a live database connectivity probe and returns 503 when that probe fails. Startup schema/type verification is performed once before the server begins listening. SIGINT/SIGTERM close the HTTP server and then the PostgreSQL pool.

CI #583 (commit `c51f77e02e1d5369185fd6346cb09858330a238c`) passed typecheck, unit tests, API build, Mini App build, and real PostgreSQL 16 integration tests. CI #613 (run `52507449344`) passed the `initializePersistence` runtime integration test against PostgreSQL 16, including a fresh runtime instance reading previously committed snapshot and paper-ledger records.

This is code-level integration, not evidence of a live TGCloud deployment or provisioned production database. Operators still need to provision PostgreSQL, apply `docs/postgres-persistence-schema.sql` through a controlled migration, set secrets in the hosting environment, and validate backup/restore, monitoring, access controls, and operational recovery. Real trading remains disabled; the service is paper/research only.


### Real HTTP process restart integration

Added a PostgreSQL-backed integration test that starts the compiled production HTTP server as a child process with paper mode enforced, waits for live readiness, ingests a valid pool snapshot through the authenticated HTTP endpoint, and verifies the dashboard. The test then sends SIGTERM, requires a clean process exit, starts a new server process against the same database, and verifies that readiness is restored and the previously committed snapshot is visible through the dashboard. It also asserts that both processes report paper mode with execution disabled and cleans up its database records.

This test exercises an actual OS process boundary rather than merely constructing a second adapter/runtime in the same process. It covers graceful SIGTERM shutdown and restart recovery for generic HTTP snapshots; it does not yet prove backup restoration, abrupt-crash recovery, concurrent deployment behavior, or a live TGCloud deployment. The test is running in CI against ephemeral PostgreSQL 16.

### Abrupt HTTP process termination and PostgreSQL recovery

CI #623 (run `52764539859`, commit `2b86331fc408b35ebac80de459c81a3967ff3007`) passed both `verify` and `postgres-integration`. The real PostgreSQL 16 integration test now exercises both graceful SIGTERM and abrupt SIGKILL of the compiled production HTTP server. After each restart, it verifies that the committed pool snapshot and open paper position are restored from PostgreSQL, `/ready` is healthy, and the dashboard remains in `paper` mode with `executionEnabled === false`.

This demonstrates process-crash recovery for committed database state in an ephemeral CI PostgreSQL instance. It does not test PostgreSQL server/host failure, backup restoration, point-in-time recovery, managed-database failover, or TGCloud deployment. Production backup/restore drills and operational recovery procedures remain outstanding. Real transaction execution remains disabled.

### PostgreSQL custom backup and restore verification

CI #627 (run `52836488687`, commit `738b2e7825b9f52b5dd46fdc56d61a54494e8983`) passed both `verify` and `postgres-integration`. The PostgreSQL integration job executed `scripts/postgres-backup-restore.test.mjs` successfully.

The test creates isolated source and destination databases, applies the generic persistence schema, writes representative snapshot history/head and open paper-position records, creates a PostgreSQL custom-format dump, inspects the archive, restores it into the separate destination database, and verifies the restored records and values. The test uses PostgreSQL 16 tooling against the ephemeral CI PostgreSQL service and removes its temporary databases and dump artifacts during cleanup.

This validates the tested logical dump/restore path and representative row integrity. It is not a production backup service or disaster-recovery guarantee: encrypted off-host storage, credentials/key management, scheduling, retention, backup monitoring, restore-point objectives, point-in-time recovery, managed-database failover, and recurring production restore drills remain unimplemented. Production remains paper/research only; real transaction execution is disabled.

### Guarded PostgreSQL backup script

Added `scripts/postgres-backup.sh` for operator-triggered PostgreSQL custom-format backups. It requires explicit database/backup environment settings, uses restrictive file permissions, refuses symlink backup directories and artifact overwrites, writes to temporary files, verifies the archive with `pg_restore --list`, calculates a portable SHA-256 sidecar, and publishes the checksum as the completion marker. Consumers must ignore dump files without their checksum sidecar.

Added `scripts/postgres-backup-script.test.mjs` to cover successful publication/checksum validation and fail-closed cleanup when `pg_dump` fails. CI runs this test alongside the existing PostgreSQL integration and restore tests. The script does not encrypt, upload, schedule, retain, or monitor backups; those controls remain external and must be configured before production use.


The backup publisher was hardened after CI exposed a checksum-sidecar newline regression: the sidecar now receives an explicit newline write, and publication uses same-directory hard links so concurrent runs cannot overwrite an existing dump or checksum. If checksum publication fails after the dump link is created, the EXIT cleanup removes that incomplete dump. The script tests now assert a real newline and cover archive-inspection failure cleanup. These changes were subsequently verified by the passing PostgreSQL integration job in CI run `52850396576`.
### PostgreSQL backup freshness and integrity verification

Added `scripts/postgres-backup-verify.sh` to fail closed unless the newest UTC-timestamped backup for `PGDATABASE` is a non-empty regular file, has a matching non-symlink checksum sidecar with the exact expected digest/name and newline format, passes SHA-256 verification, and is younger than `MAX_BACKUP_AGE_SECONDS` (default 86400). It rejects missing backups, missing or malformed sidecars, checksum tampering, symlink backup directories/artifacts, future mtimes, and stale backups.

Added `scripts/postgres-backup-verify.test.mjs` for fresh valid backup, missing sidecar, stale backup, and checksum-tampering cases, and wired it into the `verify` CI job. Run it operationally with `PGDATABASE`, `BACKUP_DIR`, and optionally `MAX_BACKUP_AGE_SECONDS` set, for example: `PGDATABASE=ton_liquidity BACKUP_DIR=/secure/backups MAX_BACKUP_AGE_SECONDS=86400 bash scripts/postgres-backup-verify.sh`. This is a check command only; it does not schedule backups, send alerts, encrypt or upload artifacts, or replace a restore drill.
Verifier coverage was extended with cases for future-dated backup files, symlinked checksum sidecars, and out-of-range age thresholds. The verifier intentionally checks the newest timestamped artifact and fails closed if that artifact is incomplete or invalid; it does not silently fall back to an older backup.
The backup script regression tests had malformed shell-fixture escaping in the archive-inspection-failure and timestamp-collision cases. Corrected the fixture strings to write actual newlines into the temporary shell executables. The correction was subsequently validated by the passing PostgreSQL integration job in CI run `52850396576`.
Added `scripts/postgres-backup-retention.sh` with a conservative retention policy. It keeps the newest `BACKUP_KEEP_COUNT` complete, checksum-valid backup pairs (default 7), skips missing, empty, symlinked, or checksum-invalid artifacts, and never touches unrelated files. It is dry-run by default; deletion requires the explicit `APPLY=1` environment variable. `scripts/postgres-backup-retention.test.mjs` covers dry-run safety, bounded deletion, unrelated-file preservation, incomplete/symlinked artifacts, and invalid settings. The retention tests are part of the CI `verify` job.

CI exposed a missing `readFile`/`symlink` import in the verifier's symlink-sidecar test; the import has been corrected. The earlier verifier-only ReferenceError was corrected; the complete verifier and retention suites subsequently passed in CI run `52850396576`.
The first retention CI run exposed a test-fixture issue: the test attempted to create a symlink over an existing checksum file. The fixture now removes that sidecar before creating the symlink, so the test actually exercises the intended unsafe-artifact path. The verifier's seven tests passed in that run; the retention suite had three passes and one fixture failure. The corrected suite is awaiting a fresh CI result.
Latest CI verification (`f8d0f84`) passed the full `verify` job: typecheck, 309 project tests, all 7 backup-verifier tests, all 4 backup-retention tests, main build, and Telegram Mini App build. The separate PostgreSQL integration job was still running when this status was recorded; its final backup publication and restore-drill result remains pending.

Retention now validates canonical UTC timestamp filenames and rechecks SHA-256 immediately before deletion, in addition to dry-run-by-default behavior and explicit `APPLY=1` gating.
### Observation supervisor shutdown race hardening
Fixed a lifecycle edge case in `StonV1ObservationSupervisor`: a manually triggered observation cycle can run while the periodic supervisor is in the `stopped` state. Previously, calling `stop()` in that situation returned immediately instead of draining the active operation. `stop()` now enters `stopping` and waits for that in-flight cycle even if `start()` was never called; `runCycle()` rejects new work while stopping. Added a regression test covering the manual-cycle shutdown path and rejection of a new cycle during shutdown.

This remains process-local orchestration. It does not cancel a provider request that never resolves, impose a network timeout, or coordinate multiple service replicas. A hung underlying operation can therefore still delay graceful shutdown; provider-level deadlines and distributed ownership remain separate operational work.
### TON Center masterchain anchor consistency
The TON Center read provider now rejects a second masterchain anchor that reports a different root hash for a seqno already captured by that provider instance. Previously, the seqno-keyed anchor cache could silently replace the root for the same seqno, potentially allowing a getter in an in-flight read context to be associated with a conflicting anchor. The provider now fails closed and preserves the original cached anchor. Added a regression test with two different roots returned for the same seqno.

This is a local consistency guard, not a cryptographic proof of TON finality or fork resolution. The provider still trusts TON Center's API response and its block metadata; independent proof verification remains unimplemented.
The TON Center provider's existing per-request timeout is now also covered by a regression test that simulates a stalled fetch, verifies the AbortSignal fires at the configured 100 ms deadline, and checks the stable timeout error. This validates request-level cancellation in the concrete provider; it does not add a separate supervisor-wide deadline for arbitrary injected adapters.

### TON Center response-body deadline regression coverage

Extended the TON Center timeout regression coverage to the response-body phase: the mocked provider now returns HTTP headers immediately but leaves the response stream open, and the test verifies that the configured request deadline aborts the body read and surfaces the stable timeout error. This protects against a class of stalled responses that a fetch-only timeout test would not fully characterize.

CI run `52893625696` for commit `e8944eee4a17307a4d566e2db69beb586e783003` passed both `verify` and `postgres-integration`. The passing run includes typecheck, project tests, backup verifier and retention tests, backend and Mini App builds, and PostgreSQL integration/backup-restore checks. This is automated CI evidence only; it does not establish a production TON Center connectivity guarantee or live deployment readiness.

Observation collection remains process-local at the scheduler layer. PostgreSQL advisory locking serializes and validates persisted state writes across processes, and exact replay at an already committed seqno is idempotent, but multiple replicas can still perform duplicate upstream reads. A distributed scheduler lease has not been introduced; it requires explicit lease expiry, ownership, crash recovery, and contention tests before it can safely be treated as replica coordination.

### Canonical anchor checks for verified token-wallet reads

The verified pool-state path now compares each token-wallet read's masterchain root hash using the same canonical 32-byte representation as the pool read. This avoids rejecting equivalent hex and canonical Base64 encodings while still requiring the wallet read to match the exact pinned seqno and root bytes. The check also rejects unsafe or mismatched seqnos and malformed root-hash values before wallet data can be accepted. A regression test covers equivalent hex/Base64 roots for both token-wallet reads; the change is recorded in commits `c9e3c77` and `2506c7c`. CI for the test commit is pending at the time of this update. This remains provider-reported consistency validation, not independent cryptographic state-proof verification.

### Provider source URL credential-leak prevention

Hardened persisted-state validation so provider source URLs must be credential-free HTTPS URLs without query strings or fragments. Query parameters and fragments can carry API credentials or other sensitive values; accepting them would persist those values inside observation history and could expose them through diagnostics or exported state. Added regression tests for both query-string and fragment cases. Commits: `d5aa6bb` (validation) and `93c1af4` (tests). CI for the test commit is pending. This does not inspect arbitrary provider error text or guarantee that an upstream URL path itself is free of sensitive data; provider integrations should continue to use headers for credentials.

### TON Center upstream error redaction

The read-only TON Center adapter no longer includes upstream `error` text in thrown exceptions. Provider error strings can echo request URLs, headers, or credentials; exposing only the HTTP status and a safe numeric provider code avoids propagating that untrusted text into logs, diagnostics, or callers. Added a regression test with a simulated credential-bearing URL in the upstream error payload and assertions that neither the secret nor hostname escapes. Commits: `587e5d8` (redaction) and `a35a1f6` (test). CI is pending. This is targeted upstream-body redaction; it does not replace secret-safe logging practices elsewhere in the application.

### Persisted execution-block metadata validation

The immutable STON.fi V1 snapshot validator now validates optional TON execution-block metadata before repository acceptance: workchain must fit signed 32-bit range, shard must be a canonical decimal signed 64-bit integer, seqno must be a non-negative safe integer, and root/file hashes must each encode exactly 32 bytes in canonical hex or base64. This is metadata-shape validation only; it does not prove that the provider's execution block is cryptographically linked to the requested masterchain anchor. Regression coverage includes malformed workchains, shard encodings/ranges, seqnos, hashes, and null metadata. Commits: `d9c1666`, `0d41ec8`, `6260e1e`. CI pending.

### Canonical TON execution-block identifier hardening

The TON Center adapter now validates execution-block identifiers at the RPC boundary: workchain must fit signed 32-bit range, shard must use canonical signed decimal notation (rejecting leading zeros and negative zero) and fit signed 64-bit range, and seqno must be a non-negative safe integer. The persisted snapshot validator applies the same canonical shard rule and explicitly requires root/file hashes to be strings before validating their 32-byte encodings.

Regression tests cover out-of-range and fractional workchains, leading-zero and negative-zero shards, signed 64-bit overflow, unsafe seqnos, and malformed hash metadata. CI run `52896252635` passed both `verify` and `postgres-integration`, including all 320 project tests, backup verification/retention, backend and Mini App builds, PostgreSQL integration, and backup/restore checks.

This validates the shape and canonical representation of provider-reported block metadata only. It does not cryptographically prove the execution block is linked to the requested masterchain anchor or independently verify TON state proofs. The application remains paper/research only; real transaction execution is disabled.

### Secret-safe startup diagnostics

The API startup catch handler no longer logs raw exception messages. PostgreSQL driver and other upstream startup errors can contain credential-bearing connection URLs or provider-controlled text; the server now emits only a stable diagnostic code. Known configuration/schema/listener failures retain coarse classifications, while unrecognized errors map to `startup_failed`. The underlying exception is deliberately not copied into logs.

Regression tests assert that a synthetic PostgreSQL URL and API-key-like value cannot appear in the diagnostic output and that known safe failure classes map to stable codes. HTTP request-body parsing already uses fixed error messages and invalid JSON/UTF-8 details are not echoed.

CI run `52896611019` passed both `verify` and `postgres-integration`: typecheck, complete test suite, backup verifier/retention, backend and Mini App builds, PostgreSQL integration, and backup/restore verification.

Scope note: this change closes the raw startup-exception logging path. It is not a claim that every external deployment log sink, hosting platform log, or third-party dependency is globally scrubbed.

### Observation-health provider URL validation parity

The retained-window health assessor now rejects provider source URLs containing query strings or fragments, in addition to requiring HTTPS and rejecting embedded credentials. This aligns its independent source check with the canonical persisted-state validator and prevents health reports from treating credential-bearing URLs as safe.

Regression tests cover an API-key query parameter and a credential-like URL fragment. CI run `52896893785` passed both `verify` and `postgres-integration`: typecheck, complete tests, backup verification/retention, backend and Mini App builds, PostgreSQL integration, and backup/restore verification.

This is defense-in-depth for health classification; it does not replace canonical validation at provider ingestion or prove provider responses cryptographically.

### Generic snapshot source URL hardening

The shared ingestion validator now rejects HTTPS source URLs containing query strings or fragments, in addition to embedded username/password credentials. This closes the same persistence/logging exposure for generic pool snapshots that was previously addressed in the STON.fi V1 state validator and observation-health assessor.

Regression tests verify both `?api_key=...` and `#credential-fragment` are rejected by `isHttpsUrl()` and by full `PoolSnapshot` validation. CI run `52897190719` passed both `verify` and `postgres-integration`, including typecheck, complete tests, backup verification/retention, backend and Mini App builds, PostgreSQL integration, and backup/restore verification.

This is URL-component hardening, not a guarantee that arbitrary provider URL path segments never contain opaque credentials. Source URLs should remain stable, credential-free endpoint identifiers.

### PostgreSQL snapshot persistence boundary validation

`PostgresSnapshotAcceptanceStore.accept()` now validates every candidate with the shared strict `isSnapshot()` boundary before opening a database connection or transaction. This prevents callers that bypass HTTP ingestion from persisting malformed snapshots, credential-bearing source URLs, invalid numeric values, unsupported metadata, or timestamps outside the accepted future-skew window.

Regression tests assert that a credential-bearing source URL and a non-finite TVL are rejected before PostgreSQL transaction work. CI runs `52897470084` (test commit `3eba90f`) and `52897466670` (implementation commit `f1d62b0`) both passed `verify` and `postgres-integration`, including the full test suite, typecheck, backend and Mini App builds, live PostgreSQL integration, and backup/restore verification.

Validation uses the shared ingestion policy and current wall clock; this adapter-level check is defense in depth and does not replace upstream provenance checks or TON cryptographic proof verification.

### Persisted snapshot read validation and PostgreSQL writer race coverage

`PostgresSnapshotAcceptanceStore.listLatest()` now validates each decoded persisted snapshot with the shared `isSnapshot()` policy and checks that its `poolId` matches the joined head row. Corrupt rows, credential-bearing source URLs, invalid values, or mismatched head/history identities fail closed rather than entering dashboard output.

Regression tests cover valid reads, malformed persisted source URLs, and head/history identity mismatch. The real PostgreSQL integration test now races two independent repository instances writing different roots at the same masterchain seqno, asserts exactly one immutable winner and one conflict, and verifies that a lower unseen seqno is rejected as a regression. The existing rollback test was moved to the next seqno so it continues to exercise an actual head-write failure after the race.

CI run `52898047291` and `52898053099` passed both `verify` and `postgres-integration` for read-path validation. CI run `52898303718` passed both jobs after the cross-instance race fixture correction; the real PostgreSQL integration test, typecheck, complete unit suite, backend build, Mini App build, and backup/restore verification all succeeded.

These checks establish transactional consistency for the tested PostgreSQL deployment and code paths. They do not prove TON canonical-chain ancestry, provider honesty, or cryptographic state validity.


### Full retained-window state validation in observation health

The STON.fi V1 observation-health assessor now validates every retained observation with the canonical state-snapshot validator and validates each adjacent pair with the canonical transition validator. Health classification therefore rechecks raw reserve and fee bounds, LP fee-rate consistency, wallet ownership and balance reconciliation, masterchain root encoding, execution-block metadata shape, and stable pool/token-wallet/token-master identity across the retained window. Corrupted snapshots or identity drift return `invalid_data` and cannot be classified as fresh.

Regression tests cover corrupted wallet balances, token-master substitution, and token-wallet substitution. CI run `52898701906` is validating the implementation and test commits; final job results are pending at the time of this documentation update.

This is validation of stored provider-reported observations and internal accounting consistency. It does not independently verify TON state proofs, canonical-chain ancestry, provider honesty, or trading profitability. Trading execution remains disabled.


## Exact STON.fi V1 reserve-change diagnostics

Added `src/adapters/stonfi-v1-reserve-anomaly.ts` with focused tests. It compares two structurally verified, consecutive V1 observations and calculates absolute reserve changes in basis points using `BigInt` atomic arithmetic. The alert threshold is explicit caller policy (1–10,000 bps); equality does not trigger an alert, and percentage output is floored for display while threshold comparison remains exact.

A threshold breach is diagnostic only: a large reserve move may represent a legitimate swap, liquidity addition/removal, or other on-chain activity. The result always carries `tradingAction: none`; it does not mark the snapshot invalid, infer market manipulation, or authorize ENTER/EXIT. It is not yet wired to live ingestion, dashboard alerts, or cross-provider quote validation.

### Reserve diagnostic precision coverage

Extended reserve-change tests for three important boundaries: a fractional-bps change whose floored display value equals the threshold but whose exact ratio exceeds it; maximum 256-bit atomic reserve values; and a one-sided reserve shock. Threshold decisions continue to use exact `BigInt` cross-multiplication. The returned integer bps fields are explicitly documented as floored display values, not exact fractional percentages.

These tests validate the standalone diagnostic only. They do not establish token prices, USD value, APR, impermanent loss, manipulation, or an actionable signal.

### Retained-window reserve diagnostics

Added `diagnoseStonV1ReserveChangeWindow()` to evaluate each adjacent pair in an oldest-first retained observation window. It returns one deterministic diagnostic identity per pool/masterchain-seqno pair, transition counts, and an explicit `tradingAuthorized: false`. Duplicate or regressed observations are rejected by the existing snapshot/transition validators before any event is emitted. Empty and single-observation windows produce no transitions; threshold input is still validated.

The event identity is a deduplication key only, not a TON finality proof or a globally durable event ledger. The function is a pure analysis primitive and is not yet wired to ingestion, PostgreSQL event persistence, dashboard notifications, or strategy decisions.

### Observation-cycle reserve diagnostics

`observeStonV1PoolOnce()` can now optionally compute a reserve-change diagnostic after the repository confirms a committed forward transition. The caller must explicitly supply `reserveChangeThresholdBps` (1–10,000); when omitted, no reserve alert is computed. The diagnostic is emitted only when the pre-read repository head matches the transition's committed previous seqno. Exact retries and stale pre-read heads return no diagnostic, avoiding duplicate or incorrectly attributed events.

Invalid thresholds fail before provider reads or persistence. Diagnostic results remain part of the one-cycle return value only: they are not yet durably stored or delivered as notifications, and `tradingAction` remains `none`. This integration does not turn reserve changes into data-integrity failures or trading signals.

Advisory isolation: reserve-diagnostic calculation is deliberately best-effort after the repository append succeeds. If the optional diagnostic cannot be computed, the observation remains accepted and `reserveDiagnostic` is `null`; analysis failure cannot be misreported as a failed or rolled-back persistence operation. Invalid threshold configuration is still rejected before any provider or repository work.

### Durable STON.fi V1 reserve diagnostics

Added optional `recordReserveDiagnostic()` to the state repository contract and implemented it in `PostgresStonV1StateRepository`. The new `stonfi_v1_reserve_diagnostics` table stores immutable advisory diagnostics independently of bounded observation-history pruning. The repository validates pool/event identity, seqno ordering, threshold, elapsed time, integer display values, canonical signed raw deltas, and `tradingAction: none` before opening a database transaction.

Diagnostic persistence is idempotent: an exact event replay returns `existing`; a reused event ID with a different payload is rejected. PostgreSQL uses the same per-pool transaction advisory lock and a unique `(pool_address, previous_seqno, current_seqno)` constraint as a second line of defense. The observation loop reports `reserveDiagnosticPersistence` separately (`persisted`, `failed`, `not_supported`, or `not_requested`) and never turns a diagnostic-storage failure into a failed state append.

Important recovery boundary: observation append and diagnostic insert are separate transactions. A process crash between them can leave a committed observation without its diagnostic. Replaying the retained state window can backfill the missing event idempotently; there is not yet a background reconciliation worker. Apply the updated `docs/postgres-stonfi-v1-state-schema.sql` migration before expecting PostgreSQL diagnostic persistence to succeed. Older/custom repositories remain compatible but report `not_supported`.

Read path: `PostgresStonV1StateRepository.listReserveDiagnostics(limit = 100)` returns validated diagnostic payloads newest-first, with a strict limit from 1 to 1,000. The PostgreSQL schema also checks that the event ID is exactly derived from pool address and the adjacent seqno pair. Integration coverage verifies idempotent writes, conflicting payload rejection, listing, and survival after the corresponding observation has been pruned.

### Reserve diagnostic crash recovery

`PostgresStonV1StateRepository.reconcileReserveDiagnostics(thresholdBps)` now rebuilds missing reserve diagnostics from every adjacent pair in the currently retained, validated state window. It uses the same deterministic pool/seqno event IDs and idempotent insert path: the result reports transitions checked, newly inserted events, and exact existing replays. Re-running is safe and is covered by unit and real PostgreSQL integration tests.

Recovery is intentionally bounded by state-history retention: it can repair a crash between snapshot commit and diagnostic commit only while both observations in that transition remain retained. It does not claim lifetime recovery and is not yet automatically scheduled. Call it during an operator-controlled recovery/startup task after applying the diagnostic schema; select and retain the same configured threshold policy used by the observation pipeline.

### Observation health storage availability

The retained-history health assessor now distinguishes a repository read failure (`unavailable`) from malformed or invalid retained observations (`invalid_data`). Both remain fail-closed and prevent a healthy classification, but operators can distinguish a storage outage from data-integrity failure without exposing database error text. A malformed runtime return value remains `invalid_data`.


### Supervisor health failure classification

The observation supervisor now maps retained-history health states to stable, distinct failure codes: no data, stale data, sequence gaps, invalid retained data, and unavailable storage. Unexpected health-reader exceptions keep the generic `health_check_failed` code. A failed observation retains precedence over a later health classification, and all external exception text remains excluded from diagnostics. These codes improve operator triage only; every non-contiguous/non-fresh state remains degraded and cannot authorize trading.

## Optional STON.fi V1 server observation runtime

Added `src/server/stonfi-v1-runtime.ts` and wired it into the HTTP server as an opt-in process-local observer. `STONFI_V1_ENABLED=true` requires an existing PostgreSQL connection plus explicit pool address and ordered token0/token1 master addresses. The runtime shares the server's PostgreSQL pool, performs read-only probes of the STON.fi history/head/diagnostic tables, optionally reconciles retained-window reserve diagnostics, and then starts the serial observation supervisor. Shutdown drains the active cycle before closing the repository and shared database pool.

The read-only status endpoint is `GET /api/stonfi-v1/status`; it reports supervisor diagnostics and explicitly states `mode: paper` and `executionEnabled: false`. The feature is disabled by default. Configuration is bounded and fail-closed. Optional settings: `STONFI_V1_POLL_INTERVAL_MS` (default 30000; 1000..3600000), `STONFI_V1_MAX_AGE_MS` (default 120000; 1000..86400000), `STONFI_V1_HISTORY_LIMIT` (default 288; 1..10000), `STONFI_V1_RESERVE_CHANGE_THRESHOLD_BPS` (1..10000), `TONCENTER_BASE_URL`, and `TONCENTER_API_KEY`. Required settings when enabled: `STONFI_V1_POOL_ADDRESS`, `STONFI_V1_TOKEN0_MASTER`, and `STONFI_V1_TOKEN1_MASTER`.

This runtime does not apply migrations and does not verify TON state proofs or provider honesty. Before schema probes or supervisor startup, it acquires a session-level PostgreSQL advisory lock keyed by the normalized pool address and holds the dedicated connection for the observer lifetime. A second process targeting the same pool fails closed; different pools can be observed independently. Before starting, the observer acquires a session-level PostgreSQL advisory lock and increments a persistent per-pool `stonfi_v1_observer_fences.fencing_token` in a transaction. The returned positive bigint is held as a decimal string by the runtime repository. Every state append and reserve-diagnostic write checks the current token with `SELECT ... FOR SHARE` inside its own write transaction before changing rows. The production runtime also constructs its repository with `requireFencingToken: true`; construction fails closed if a future runtime refactor omits the ownership token. Non-runtime/test repository instances may still omit fencing explicitly for isolated adapter tests, so this constructor guard is not a substitute for provisioning the production runtime role and restricting direct SQL access. Token advancement takes a conflicting row lock, so an old transaction must finish before a new token can be issued; after the new token commits, any former observer is rejected even if its process later resumes. The backend-PID check and final pre-append check remain defense in depth, but transaction-level fencing is now the authoritative stale-owner write barrier. Fencing rows must never be reset or deleted during routine cleanup. This protects database writes after ownership transfer; it does not prove TON finality or prevent an already-running provider read from completing. A real-PostgreSQL race test now deliberately pauses an old-token insert after its `FOR SHARE` check, releases the former session lock, and verifies that the replacement observer cannot obtain its next fencing token until the old transaction commits; it then verifies the former writer is rejected. Monitor database connection capacity because each active observer reserves one pool connection. Production enablement still requires the operator to provision PostgreSQL, apply `docs/postgres-stonfi-v1-state-schema.sql`, configure the pool/token addresses and provider credentials in the hosting environment, and verify live health. Privilege boundary note: the current repository needs `DELETE` on `stonfi_v1_state_history` for bounded retention and `UPDATE` on the head/fence tables. Therefore table grants alone do not prevent a holder of the runtime database credential from bypassing repository-level fencing or deleting history directly. The schema comments now state the actual minimum direct-table privileges and explicitly mark stored-procedure encapsulation with revoked direct DML as future hardening, not a delivered guarantee. No API key or database URL should be committed to source control or pasted into chat. Real transaction execution remains absent and disabled.
## Mini App STON.fi observer health

The Telegram Mini App now polls `GET /api/stonfi-v1/status` independently of the generic dashboard, with an 8-second request deadline, no overlapping requests, 30-second healthy polling, and bounded exponential retry on errors. It validates the status payload before rendering and keeps the main dashboard operational if the observer endpoint is unavailable. The UI shows whether the observer is disabled/running/stopped, completed cycles, consecutive failures, retained-window health, latest masterchain seqno, skipped blocks, and a safe human-readable failure reason.

The public status endpoint now returns a deliberately reduced diagnostic projection; it omits the full observation result/state payload. Status values are informational only. `fresh_contiguous` means the retained observation window passed its structural/age checks; it is not cryptographic proof of TON finality or a trading authorization. The frontend accepts provider timestamps with explicit timezone offsets and up to nanosecond fractional precision for display; the backend remains authoritative for validation.