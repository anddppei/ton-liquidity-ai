# DEX data-source research

Research checked on 2026-12-27. Endpoints and schemas must be revalidated during implementation and monitored for breaking changes.

## STON.fi
- Official REST API base: `https://api.ston.fi`
- Pool discovery: `GET /v1/pools`
- Per-pool data: `GET /v1/pools/{addr_str}`
- Pool statistics: `GET /v1/stats/pool?since=...&until=...`
- Farms: `GET /v1/farms` and `GET /v1/farms/by_pool/{pool_addr_str}`
- Current OpenAPI: `https://api.ston.fi/api-doc/openapi.json`
- The OpenAPI schema includes pool statistics with token volumes/liquidity and LP price in USD. USD TVL and USD volume must be derived only when token amounts/decimals and trustworthy prices are available; never assume raw token units are USD.
- Sources: https://docs.ston.fi/developer-section/dex/api/reference and https://api.ston.fi/swagger-ui/

## DeDust
- Official docs describe pool discovery at `GET https://api.dedust.io/v2/pools`.
- Developer news has announced migration guidance to the mainnet host `https://mainnet.api.dedust.io/v2/`; verify the live response/schema before choosing the production base URL.
- DeDust supports volatile constant-product and stable-swap pool types; the pool curve must be preserved in the normalized model because risk and IL differ by pool type.
- Sources: https://docs.dedust.io/reference/getting-available-pools and https://docs.dedust.io/docs/concepts

## TONCO
- Indexer / GraphQL endpoint: `https://indexer.tonco.io`
- Pool discovery is available via GraphQL `pools`.
- Farming APR endpoint: `GET https://api-farming.tonco.io/apr?pool={pool_address}`
- TONCO is concentrated liquidity; an APR value for a pool is not a universal LP return. A position's tick range, liquidity distribution, price movement, fee growth, and time out of range matter. Treat pool APR as provider metadata, not as expected net yield for an arbitrary position.
- Sources: https://docs.tonco.io/en/technical-reference/integration-faq.html and https://docs.tonco.io/ru/technical-reference-en.html

## Adapter acceptance criteria
An adapter may emit a normalized `PoolSnapshot` only after:
1. Schema validation and provider identity verification.
2. Explicit token decimals and USD pricing provenance.
3. TVL and volume converted to USD using the same valuation timestamp.
4. Fee rate semantics (pool fee vs protocol fee vs LP fee) verified.
5. Observation timestamp and source URL retained.
6. Missing or stale data causes a rejected snapshot, never a zero-filled or invented value.

For concentrated-liquidity pools, add a position-specific model before ranking them alongside full-range constant-product pools.


## Pool-curve classification rules (verified 2026-12-27)

- STON.fi is not safe to treat as one universal curve across all versions: its V2 pool getter exposes `get_pool_type` values including `constant_product`, `stableswap`, `weighted_stableswap`, and `weighted_const_product`. Its V2 fee ratio uses a denominator of 10,000 (a 1% fee is represented by 100). Only the LP fee component belongs in LP fee APR; protocol fees must not be counted as LP income.
- STON.fi V1 is documented as constant-product and its fee divider is also 10,000.
- DeDust distinguishes volatile constant-product pools from stable-swap pools. Stable-swap pools must not be sent through the constant-product IL/backtest engine.
- TONCO is concentrated liquidity: APR depends on the individual position's liquidity share and price range; out-of-range positions stop earning swap fees. The pool-level APR must not be treated as the expected APR for an arbitrary position.
- The normalized model therefore requires an explicit `poolCurve` classification. Unknown or unsupported curves are excluded from the constant-product strategy path.

Sources:
- STON.fi V2 pool type and fee units: https://docs.ston.fi/developer-section/dex/smart-contracts/v2/pool
- STON.fi V1 constant-product and fee divider: https://docs.ston.fi/developer-section/dex/smart-contracts/v1/pool
- DeDust volatile vs stable-swap curves: https://docs.dedust.io/docs/concepts
- TONCO position-specific APR: https://docs.tonco.io/en/liquidity-providing-tutorial/how-apr-is-calculated.html
- TONCO out-of-range behavior: https://docs.tonco.io/en/liquidity-providing-tutorial/adding-liquidity.html


## Independent volume-source registry

The pool-volume consensus adapter requires an operator-maintained `trustedSources` registry. Each entry binds one canonical `sourceId` to one operator-assigned `providerGroup`; an observation is accepted only when both values exactly match that registry. Provider groups must represent genuinely independent data ownership or infrastructure, not merely different URLs, API keys, endpoints, or brand names. Multiple endpoints backed by the same upstream indexer belong to one group and cannot count as separate confirmations.

The consensus result carries the validated `sources` provenance records alongside `sourceIds`. Both the generic fee-APR calculator and the STON.fi V1 integration require the operator registry as a separate input and re-check every source-to-group mapping, group uniqueness, and consistency between the provenance and source-ID arrays at their public calculation boundaries. A registry is not copied from the consensus object and cannot be replaced by self-reported provenance. Hand-built or mutated consensus objects, missing registries, unknown sources, and remapped groups are rejected. The registry is configuration supplied by the operator; it is not inferred from observation claims. If the independence relationship cannot be established, do not count the sources as independent and return NO ACTION.


## Operator registry configuration

`POOL_VOLUME_TRUSTED_SOURCES_JSON` is an optional JSON array of `{sourceId, providerGroup}` mappings. The parser rejects malformed JSON, unknown fields, non-canonical identifiers, duplicate source IDs, more than 50 entries, and registries that describe fewer than two provider groups. It does not infer independence from distinct URLs or endpoint names. Leave the setting unset until the operator has verified independent data ownership/infrastructure; in that state volume consensus is unavailable and the strategy must return NO ACTION.

This parser is configuration groundwork only: the current STON.fi V1 runtime collects on-chain pool state and does not yet ingest volume observations or invoke the fee-APR pipeline. Do not treat the presence of this environment variable as evidence that production volume consensus is active.

The API validates this setting during startup (before opening PostgreSQL connections) and exposes `GET /api/volume-sources/status`. The endpoint reports only whether the registry is configured and the number of source/provider groups; it always returns `pipelineActive: false` until live volume ingestion and fee-APR integration are implemented. A configured registry is not a trading signal and cannot enable ENTER.
