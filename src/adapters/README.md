# DEX adapters

Adapters must normalize provider responses into `PoolSnapshot`. Do not infer missing TVL, volume, fees, rewards, token prices, or timestamps. Missing/invalid fields must keep a pool out of signal generation.

Provider API contracts are deliberately not hard-coded until each DEX endpoint, schema, rate limit, and attribution policy is verified against its current official documentation. Planned providers: STON.fi, DeDust, TONCO.

A provider adapter should:
1. Fetch from an official/public endpoint.
2. Validate response schema and timestamp.
3. Normalize fee rate as a decimal fraction.
4. Preserve provider/source identifiers.
5. Return explicit errors rather than fabricated fallback data.


## STON.fi fee semantics
The normalized `feeRate` must be the LP-distributed fee component only. STON.fi documents a default total swap fee of 0.3%, split into 0.2% for LPs and 0.1% for the protocol. Do not annualize the total fee as LP income. On-chain V1/V2 pool data expresses fee ratios using a 10,000 denominator; still verify API field/version semantics before configuring the resolver.


## STON.fi V1 PostgreSQL repository

`PostgresStonV1StateRepository` implements the asynchronous state-repository boundary using a node-postgres-compatible pool supplied by the application. It is scoped to one configured pool address, validates every candidate against the committed head while holding a transaction-scoped PostgreSQL advisory lock, and atomically inserts immutable history, advances the head, and prunes to the configured retained window. Exact retries for a retained, already committed masterchain seqno are idempotent; a different payload at the same seqno is rejected as a conflict. Failed transactions roll back all changes. If rollback itself fails, the adapter passes the rollback error to the pool client's release method so node-postgres can evict a connection with uncertain transaction state instead of reusing it. The adapter does not own or close the shared database pool.

Apply `docs/stonfi-v1-state-postgres-schema.sql` before using the adapter. The repository is not wired into server startup and no PostgreSQL driver, credentials, managed database, or deployment has been provisioned in this project. The schema and adapter provide a persistence implementation, not a live production database connection. Provider-reported getter data is still not cryptographic TON state proof or finality.

## STON.fi V1 LP redemption observations

`stonfi-v1-redemption.ts` normalizes raw atomic-unit outputs from the official SDK's V1 `PoolV1.getExpectedLiquidity` getter. It requires the caller to provide the matching pool and token addresses, token/LP decimals, user LP amount, total LP supply, both getter outputs, an observation timestamp, and the HTTPS RPC/source URL. It does not submit a burn transaction or contact a wallet.

The helper is intentionally version-scoped to STON.fi V1. Do not pass V2/V2.1/V2.2 data into it or assume their contract layouts/getters are interchangeable. The normalized observation must still pass `assessLpRedemption` freshness and configured position-share policy before it can feed position-exit calculations. The total LP supply and LP balance must be read from the matching LP jetton/minter and owner wallet at a compatible chain observation; token decimals must come from verified jetton metadata. Numeric outputs use JavaScript numbers, so values outside finite numeric range are rejected and downstream precision remains subject to IEEE-754 limits.


### STON.fi V1 coherent redemption snapshots

Use `normalizeStonV1RedemptionSnapshot` when assembling the pool minter's LP total supply, the owner's LP jetton wallet data, and `PoolV1.getExpectedLiquidity` output. It rejects mismatched wallet owner/master/address, pool identity, block anchors, or getter LP amount. The selected position amount may be smaller than the wallet balance, but cannot exceed it or the LP total supply.

The helper is deliberately provider-injected and performs no network calls. The provider integration must verify the derived LP wallet address against the pool minter and ensure the block anchor actually refers to the state used for every read. Do not treat a caller-supplied block string as provider authentication or cryptographic proof.

## STON.fi V1 pinned read pipeline

`stonfi-v1-read-provider.ts` orchestrates the V1 read-only getter sequence. It first captures a masterchain anchor, then requests the LP wallet address from the pool, LP minter supply, and expected liquidity at that exact masterchain seqno. It reads the derived wallet's `get_wallet_data` at the same seqno and rejects any response whose reported seqno or masterchain root hash differs.

The provider interface is intentionally explicit: its implementation must actually pin every underlying TON Center/liteserver call to the requested masterchain seqno and report the anchor used. The orchestrator cannot prove that a dishonest provider's report is truthful, verify cryptographic state proofs, or ensure a public API endpoint supports historical state for every requested seqno. Do not mark an unpinned implementation as conforming. Provider failures propagate; no stale cache or fabricated fallback is used. The pipeline is read-only and does not create burn messages or transactions.

### TON Center block hash representation

The read-orchestration anchor validator accepts canonical 32-byte root hashes represented as 64-character hex or canonical base64 (as returned in TON Center block identifiers). Comparisons are byte-normalized. A concrete TON Center provider must distinguish the masterchain anchor selected by `seqno` from any shard execution block returned by `runGetMethod`; do not compare unrelated block hashes or claim cryptographic proof based only on matching caller-supplied metadata.


## Concrete TON Center API v2 provider for STON.fi V1

`toncenter-stonfi-v1-provider.ts` implements the read-only `StonV1ReadProvider` contract using TON Center API v2 and `@ton/core`:
- captures `getMasterchainInfo.last.seqno/root_hash`;
- sends every `runGetMethod` request with that explicit masterchain `seqno`;
- encodes owner-address slices as BOC and decodes returned TVM address slices;
- parses `get_jetton_data`, `get_wallet_data`, and `get_expected_liquidity` stack entries with strict type/count checks;
- rejects non-zero getter exit codes, malformed JSON/stack/block identifiers, non-HTTPS endpoints, redirects, and timed-out calls;
- sends an optional API key only in the `X-API-Key` header, never in the URL; no retries or stale-data fallback are used.

TON Center's `runGetMethod` response `block_id` is retained as separate execution-block metadata. It may identify a basechain shard block, so it is not compared directly with the masterchain root hash. The requested masterchain seqno is sent to the endpoint and recorded by the adapter, but the response metadata alone is not a cryptographic proof that a provider honored the requested state. Do not describe this integration as trustless proof verification.

The adapter currently exposes a concrete provider for direct read-only use; it is not yet wired into scheduled DEX ingestion, user sessions, dashboard routes, or live LP decisions. STON.fi V1 only. V2-family contracts require separate adapters. It does not submit transactions, sign messages, burn LP tokens, or enable live trading.

The resulting `LpRedemptionObservation` also carries the requested masterchain seqno/root hash and the four returned getter execution block IDs when the provider supplies complete metadata. The generic LP redemption assessment validates and preserves this context for audit. Partial execution-block metadata is rejected rather than silently presented as complete.


## STON.fi V1 read/verify/persist collector

`collectAndPersistStonV1PoolState` composes the pinned TON Center-compatible pool reader, both token-wallet identity/accounting checks, and the asynchronous `StonV1StateRepository` append boundary. It persists only after all read and reconciliation checks succeed, and refuses to mix a different pool into a repository that already contains another pool's history. Repository append errors propagate to the caller.

This is a one-shot collection primitive, not a scheduler or production ingestion service. It does not configure a pool registry, schedule polling, retry RPC failures, authenticate provider state cryptographically, create USD-valued market snapshots, or generate trading signals. A durable local journal can be supplied today; serverless or distributed deployments still need a managed durable repository and scheduler.

## STON.fi V1 on-chain pool-state reader
`stonfi-v1-pool-state.ts` adds `readStonV1PoolState`, backed by the concrete TON Center provider's pinned `get_pool_data` getter. It validates that the read reports the same masterchain seqno/root anchor selected before the call, validates positive raw reserves and integer fee components, retains the execution-block metadata, and exposes the LP fee separately from protocol and referral fee components. The LP fee fraction uses the documented V1 divider of 10,000; protocol/referral fees are not counted as LP income.

The result intentionally contains raw reserve amounts and token wallet addresses, not a generic `PoolSnapshot`. Token decimals, token master identities, USD prices, TVL, volume, rewards, and APR are not inferred. A caller must separately verify token wallet ownership/master metadata and obtain independently timestamped market prices and volume before creating a USD-valued snapshot. This reader is read-only and does not change paper-only mode or the ENTER gate. Provider-reported anchors are consistency metadata, not cryptographic state proof.


### STON.fi V1 token-wallet identity verification
`readVerifiedStonV1PoolState` extends the raw `get_pool_data` reader by calling `get_wallet_data` for both pool token wallets at the exact same captured masterchain seqno. It checks each getter-reported wallet address against the pool's address, requires the wallet owner to be the pool contract, and requires the jetton master to match the caller's explicitly configured token0/token1 master addresses in order. Both token wallet balances must be positive, and either mismatched anchor blocks the entire result.

This is a structural identity check against provider-reported getter results, not cryptographic proof verification or independent authentication of the configured token masters. Configuration must come from a trusted pool/token registry. The check does not discover token masters, fetch metadata decimals, infer USD prices, TVL, volume, or APR. It does not yet create a generic market snapshot and does not change paper-only mode.


The TON Center HTTP provider also caps response bodies (default 1 MiB; configurable from 1 KiB to 16 MiB), checks declared and streamed byte counts, and decodes UTF-8 strictly before JSON parsing. Oversized, malformed UTF-8, or invalid JSON responses fail closed; no partial or stale response is used.


TON Center numeric stack values are now bounded before `BigInt` conversion: the adapter accepts only non-negative TVM integers below `2^256`, rejects textual values longer than 78 digits, and fails closed on out-of-range values. This protects parsing from oversized numeric payloads; it does not validate token economics or authenticate RPC state. The public `get_expected_liquidity` provider method also applies the same bound to caller-supplied LP amounts before sending a getter request, even when called outside the higher-level redemption orchestrator.


### STON.fi V1 reserve-to-wallet accounting reconciliation

`readVerifiedStonV1PoolState` now requires each pool token Jetton Wallet balance to equal the corresponding AMM reserve plus the accumulated protocol-fee amount:
`walletBalance = reserve + collectedProtocolFee`.
This is not a guessed invariant: in the STON.fi V1 contract implementation, swaps decrease the output reserve by output + protocol fee + referral fee, add the protocol fee to the separate collected-fee counter, and transfer output/referral amounts; collection later transfers the accumulated protocol fees and resets that counter. See the pinned upstream implementation in [router-calls.func](https://github.com/ston-fi/dex-core/blob/6ab5b1cb3ddb6a37a070f980bae84acbb0197814/contracts/pool/router-calls.func) and [pool.func](https://github.com/ston-fi/dex-core/blob/6ab5b1cb3ddb6a37a070f980bae84acbb0197814/contracts/pool.func), plus the [V1 pool getter schema](https://docs.ston.fi/developer-section/dex/smart-contracts/v1/pool).

Both token sides are checked using exact integer arithmetic. Any excess or deficit fails closed; the caller must not treat a mismatch as usable liquidity. This catches unsolicited transfers, inconsistent provider responses, incomplete state reads, and accounting drift. The check is valid only for the audited STON.fi V1 contract behavior; do not reuse it for V2 or other DEXs without a separate contract-level audit. Matching provider-reported anchors are still not cryptographic state proofs.



The HTTP boundary also requires an explicit JSON media type (`application/json` or `application/*+json`), allowing normal charset parameters but rejecting HTML/text responses before JSON parsing. This prevents a proxy/error page from being treated as an API payload.


## Jetton metadata trust boundary

`jetton-metadata.ts` validates metadata supplied by a configured trusted resolver: exact expected master address, resolver allowlist, bounded name/symbol, decimals from 0 through 30, and timezone-qualified freshness. It does not fetch arbitrary TEP-64 content URIs, follow metadata URLs, or claim cryptographic/on-chain verification. The resolver is responsible for independently validating the token's metadata source and any on-chain content commitment. Unknown resolver, mismatched master, stale/future metadata, or malformed fields must block valuation.

`jettonAtomicToDecimal` converts raw atomic amounts to exact decimal strings using `BigInt`; it does not use floating-point arithmetic or round. Keep amounts as decimal strings through valuation/ledger boundaries where possible. Do not silently coerce them to JavaScript `number`.


## Independent token USD price consensus

`token-usd-price.ts` accepts already normalized observations only from configured source IDs. It requires the exact expected Jetton master, distinct source IDs and provider groups, HTTPS source references, positive finite prices, fresh timezone-qualified timestamps, and a bounded deviation from the median. Default policy requires three independent source groups and a maximum 2% deviation when configured accordingly.

This is a fail-closed data-quality gate, not proof that providers are truly independent or honest. The trusted-source registry must map providers to genuinely independent market-data origins; two APIs relaying the same upstream oracle do not count as independent. Do not fetch arbitrary source URLs from observations. A failed consensus must block USD TVL, APR and all actionable signals.


## STON.fi V1 reserve-based USD valuation

`stonfi-v1-valuation.ts` combines only a `StonV1VerifiedPoolState`, assessed metadata for both exact token masters, and independent USD price consensus for both tokens. It preserves token order, checks all observation timestamps against a configurable skew, converts reserve atomic units using verified decimals, and computes reserve TVL from the two USD marks. Protocol-fee balances are not added to AMM reserves/LP TVL.

The output is a valuation result, not a complete `PoolSnapshot`: it intentionally has no volume, reward APR, or signal. It uses JavaScript number arithmetic only at the final USD valuation boundary; exact token quantities remain available as decimal strings. Reject non-finite/underflowing amounts. Do not feed this into APR screening until a separately validated, time-aligned 24h volume source exists.


## Independent 24-hour pool volume and fee APR screening

`pool-volume.ts` requires trusted, distinct source IDs and provider groups for the exact DEX/pool, positive or zero finite USD volume, fresh observation timestamps, matching 24-hour windows, and bounded source disagreement. It returns a median volume consensus only when all checks pass.

`estimateFeeAprFromVolume` annualizes the validated trailing 24-hour volume using the LP fee share only, then divides annualized fee revenue by a time-aligned verified reserve TVL. This is a screening metric assuming constant volume and fee share; it excludes IL, rewards, compounding, gas, slippage and exit costs. It is not net APR, a forecast, or a trading signal. Provider independence remains an operator trust-registry responsibility.


## Integrated STON.fi V1 fee APR provenance

`stonfi-v1-fee-apr.ts` joins the already reconciled STON.fi V1 pool state, the USD valuation derived from that exact pool address and token order, and a 24-hour volume consensus for the caller's canonical pool ID. It takes the LP fee rate only from the verified V1 pool state and TVL only from the matching reserve valuation. It deliberately does not assume that a provider pool ID equals an on-chain address. Cross-pool, wrong-DEX, token-order, unreconciled-state, invalid-fee and timestamp mismatches fail closed.

The result remains gross fee APR screening from one trailing 24-hour window annualized by 365. It is not net yield, a forecast, an ENTER signal, or a substitute for position-specific IL, rewards, gas, slippage and exit-cost modeling.

### STON.fi V1 fee APR input consistency

The integrated fee APR helper also re-checks its runtime inputs before annualization: each token wallet audit must match the pool's wallet address and owner; the observed wallet balance must exactly equal reserve plus collected protocol fees; the LP fee fraction must equal the raw on-chain fee divided by 10,000; the valuation TVL must reconcile to its two token amounts and USD marks; and the volume consensus source count/IDs must be internally consistent. These checks protect against hand-assembled or mutated typed objects crossing the integration boundary. They do not authenticate the upstream provider or replace the original resolver/source trust policies.

## STON.fi V1 sequential state consistency

`stonfi-v1-state-sequence.ts` validates two already wallet-reconciled V1 pool states before a caller appends the newer observation to a research history. It binds the transition to the same pool address, canonical HTTPS provider endpoint, token masters in exact token order, and token-wallet addresses. It rejects duplicate or regressing masterchain seqnos, conflicting roots at one seqno, non-increasing observation timestamps, and snapshots without both successful wallet-balance reconciliations.

Accepted transitions report the seqno gap, elapsed observation time, and exact atomic reserve deltas. A seqno gap is diagnostic rather than an automatic rejection because a pool need not update in every masterchain block. This validator does not prove canonical chain history, detect all reorgs, authenticate the RPC provider, or verify state proofs; it is a strict consistency boundary for caller-managed history. It must not be interpreted as a live feed or an execution authorization.


## STON.fi V1 validated state history

`stonfi-v1-state-history.ts` provides a bounded process-local history for verified V1 snapshots. The first snapshot is retained; every subsequent append must pass `validateStonV1StateTransition` against the latest retained state before any mutation occurs. Rejected transitions leave history unchanged. Returned snapshots are defensive copies, including nested anchor, wallet-audit, and reconciliation objects.

This history is an adapter-level research primitive and is not yet wired to the generic HTTP ingestion store. It is not durable across process restarts. A production integration must persist the state and its masterchain anchor atomically and define explicit reorg/finality handling; the current sequence validator alone does not establish cryptographic canonicality.


## Durable local STON.fi V1 state journal

`stonfi-v1-state-journal.ts` adds a single-writer append-only JSONL journal for already verified V1 snapshots. It validates each snapshot and forward transition before writing, serializes concurrent appends in call order, flushes each record with `fsync`, and restores the bounded in-memory view on startup. Every record is linked to its predecessor with a SHA-256 checksum chain. Startup fails closed on malformed JSON, schema errors, checksum/chain mismatch, invalid state transitions, or a truncated final line. A lifetime lock file prevents two instances from writing the same journal concurrently.

Operational limits are intentional: this is local filesystem persistence, not a managed database or a guarantee of persistence on ephemeral/serverless filesystems. It is single-process/single-writer, not a distributed lock. A process crash may leave a stale lock file that must only be removed after confirming the old writer is no longer running. The checksum chain detects accidental corruption but is not keyed authentication and cannot prevent a malicious party from rewriting the entire file and recomputing hashes. It does not prove TON canonicality, handle chain reorgs, or replace a managed durable store with transactional semantics and backups. Configure a persistent volume and controlled single writer before production use.


### Journal and snapshot-validation hardening

The local V1 journal now snapshots caller input before queuing writes, rejects new appends as soon as shutdown begins, drains previously accepted writes before releasing its lock, and permanently faults the current instance after any uncertain write/sync failure. Recovery rejects invalid UTF-8 rather than silently decoding replacement characters. The standalone snapshot validator also checks calendar-valid timezone-qualified timestamps, fee-component bounds, consistency between raw LP fee and normalized LP fee rate, and non-negative collected-fee amounts before the first history entry can be accepted.

These checks reduce local corruption and lifecycle races; they do not provide distributed locking, cloud durability, TON state-proof verification, or reorg finality.


## STON.fi V1 state repository boundary

`stonfi-v1-state-repository.ts` defines the asynchronous `StonV1StateRepository` contract for append, latest-state reads, history reads, and close. All reads are Promise-based so a future PostgreSQL implementation can query durable state without exposing synchronous database access. The contract now makes its consistency semantics explicit: the first append validates a complete snapshot; later appends validate a forward transition from the latest committed state; a rejected append must not mutate visible history; successful appends become visible only after durable persistence; concurrent writes preserve invocation order; and reads return defensive copies. `list()` is bounded by configured retention and returns retained entries oldest-first. `close()` is idempotent, drains accepted writes, and rejects later appends.

`FileStonV1StateJournal` implements this contract for one pool per journal file. A remote implementation must serialize/lock per pool, validate against the committed head, and commit history plus head atomically. The current file journal remains single-process/single-writer and is not a distributed repository. The interface contract is not a substitute for conformance tests against each concrete implementation.


## Proposed PostgreSQL persistence for STON.fi V1

`docs/postgres-stonfi-v1-state-schema.sql` proposes a history table keyed by pool address and masterchain seqno plus a head pointer with a foreign key to the committed history row. The documented writer protocol takes a transaction-scoped per-pool advisory lock, validates the candidate against the committed head, inserts immutable history, and updates the head in one transaction. Duplicate seqnos (including conflicting roots) fail at the primary key. Retention is separate maintenance and must preserve the head row. This is a schema and transaction contract only: no PostgreSQL driver, credentials, migrations runner, or runtime adapter is configured. Provider-returned state is still not a cryptographic TON proof or reorg/finality guarantee.



The observation boundary also performs a preflight repository-pool identity check before append, preventing accidental reuse of a repository already populated for another pool. This check is diagnostic; concurrent append ordering and transition validation must still be enforced atomically by the repository. Accepted results expose `sequenceGap`, `seqnoDelta`, and `elapsedMs` from the repository's committed transition. The first observation reports null transition metrics rather than inventing a previous seqno. A forward seqno jump is persisted but explicitly surfaced as a coverage gap; it is not silently treated as uninterrupted observation.


### Observation-loop repository isolation guard

`observeStonV1PoolOnce` reads the repository's latest committed state before appending. If the repository already contains a different pool address, the observation is rejected without mutation. A failure to read the repository head also blocks the append. This catches accidental cross-pool wiring at the orchestration boundary; it does not replace the repository's required one-pool-per-instance contract or provide a distributed lock.


### STON.fi V1 journal operational diagnostics

The local file journal exposes a read-only `diagnostics` snapshot with lifecycle status (`open/closing/closed/faulted`), retained history count, on-disk journal byte count, configured byte limit, remaining capacity, and latest retained masterchain seqno. It intentionally omits filesystem paths, provider URLs, credentials, and state payloads. Counters are process-local observations of this journal instance; they are not a distributed health check or a replacement for filesystem monitoring and backups. Capacity exhaustion still blocks writes; operators must archive/rotate using a separately verified procedure rather than deleting or truncating an active journal.


## STON.fi V1 observation health

`stonfi-v1-observation-health.ts` classifies the repository's retained history as `no_data`, `fresh_contiguous`, `fresh_with_gaps`, `stale`, or `invalid_data`. It validates chronological timestamps and increasing masterchain seqnos, computes the latest observation age against an explicit caller-supplied threshold, and counts seqno gaps/skipped seqnos only within the retained list. Staleness takes precedence over continuity so old data cannot appear healthy merely because its retained sequence is contiguous.

The result explicitly labels coverage as `retained_window_only`: a bounded journal/history cannot establish lifetime completeness. The check is a monitoring diagnostic, not a TON finality/reorg proof, shard-block completeness guarantee, or trading signal. The caller supplies `nowMs` and `maxAgeMs` so policy is explicit and deterministic in tests.

The health assessment also rejects timezone-less or impossible calendar timestamps and mixed pool/version/provider-source identities inside one retained window. This is defensive monitoring validation; it does not replace repository-level state validation.

The health assessment additionally parses provider sources as URLs, requires HTTPS and a hostname, and rejects embedded credentials. Malformed source identifiers are classified as invalid retained data rather than being surfaced as trusted provenance.


## STON.fi V1 observation supervisor

`stonfi-v1-observation-supervisor.ts` adds process-local fixed-delay orchestration around the existing one-shot observer and retained-history health check. It starts with an immediate cycle, waits for each observation plus health assessment to finish before scheduling the next cycle, and coalesces concurrent manual cycle requests onto the same in-flight promise. Repeated `start()` calls are idempotent; `stop()` cancels future scheduling and waits for the active cycle to finish. Diagnostics expose only lifecycle state, cycle counts, failure streak, and the last sanitized cycle result.

A cycle is healthy only when the observation was accepted and retained history is `fresh_contiguous`. Rejected reads/writes, stale/no data, invalid history, sequence gaps, invalid clocks, or health-check errors are degraded. Exception text is never retained, preventing accidental leakage of credential-bearing provider URLs. The cadence is fixed-delay rather than fixed-rate, so slow RPC or persistence work cannot overlap or cause catch-up bursts.

This supervisor is deliberately not a durable scheduler, distributed lease, process watchdog, retry engine, or cloud deployment. It does not cancel a provider call that is already in progress; stop waits for that call and its health check to settle. A process restart loses scheduler counters and cadence, while the append-only journal remains the separate recovery source. No signal from this supervisor authorizes ENTER/EXIT or real transactions.


### Atomic journal compaction

The local STON.fi V1 journal now exposes `compact()`. It serializes with append operations, validates the retained chronological window, writes a replacement file with exclusive creation and restrictive permissions, fsyncs the replacement, atomically renames it over the active journal, and fsyncs the parent directory before updating in-memory chain metadata. A pre-rename failure leaves the original journal authoritative; a post-rename durability uncertainty faults the instance and requires close/reopen recovery. Compaction preserves only the configured retained window and starts a new SHA-256 chain at its oldest retained record. It does not preserve pruned history or create an authenticated checkpoint; archive copies and off-host backups remain separate operational requirements.
