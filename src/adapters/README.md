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


## STON.fi V1 LP redemption observations

`stonfi-v1-redemption.ts` normalizes raw atomic-unit outputs from the official SDK's V1 `PoolV1.getExpectedLiquidity` getter. It requires the caller to provide the matching pool and token addresses, token/LP decimals, user LP amount, total LP supply, both getter outputs, an observation timestamp, and the HTTPS RPC/source URL. It does not submit a burn transaction or contact a wallet.

The helper is intentionally version-scoped to STON.fi V1. Do not pass V2/V2.1/V2.2 data into it or assume their contract layouts/getters are interchangeable. The normalized observation must still pass `assessLpRedemption` freshness and configured position-share policy before it can feed position-exit calculations. The total LP supply and LP balance must be read from the matching LP jetton/minter and owner wallet at a compatible chain observation; token decimals must come from verified jetton metadata. Numeric outputs use JavaScript numbers, so values outside finite numeric range are rejected and downstream precision remains subject to IEEE-754 limits.
