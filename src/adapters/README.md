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
