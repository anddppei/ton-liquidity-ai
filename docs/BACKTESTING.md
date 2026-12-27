# Constant-product LP backtest

The current backtester is a historical scenario calculator for a 50/50, full-range, constant-product position only. It must not be used for stable-swap, weighted, or concentrated-liquidity pools.

## Required historical inputs

Each bar must contain:
- `timestamp`: ISO date-time with an explicit timezone; observations must be strictly increasing.
- `relativePriceRatio`: current token0/token1 price ratio divided by the entry ratio.
- `hodlValueUsd`: current USD value of holding the original 50/50 token basket.
- `intervalVolumeUsd`: volume for this exact interval, not a rolling 24-hour figure.
- `tvlUsd`: USD TVL measured over the same interval.
- `feeRate`: LP fee fraction only. Protocol fee share is excluded.
- `rewardUsd`: rewards actually attributable to the simulated position for this interval.
- `costsUsd`: gas and other position-specific costs during the interval.

## Data-quality gate

`inspectConstantProductHistory` checks timestamps, chronological ordering, price ratios, non-negative financial inputs, positive TVL, allocation-versus-TVL limits, and fee-rate bounds before a backtest can run. Blocking errors reject the backtest; no values are silently repaired or interpolated.

When the expected bar interval is known, pass `expectedIntervalMs` and optionally `maxGapMultiple` to identify large gaps. Gaps are warnings rather than automatic failures because provider outages and market-specific sampling need investigation, not fabricated bars. Configure `minimumBars` for the intended research horizon. A one-bar scenario is not evidence of a robust strategy.

## Calculations

For a 50/50 constant-product pool, impermanent loss versus HODL is:

```text
IL = 1 - 2*sqrt(r)/(1+r)
```

where `r` is the relative price ratio. The LP principal value is the HODL basket value multiplied by `(1 - IL)`.

Estimated fee income per interval supports two explicit allocation assumptions:

```text
fixed_initial_capital:
fees = intervalVolumeUsd * feeRate * (initialCapitalUsd / tvlUsd)

dynamic_marked_equity:
fees = intervalVolumeUsd * feeRate * (prior_interval_marked_equity / tvlUsd)
```

The default remains `fixed_initial_capital` for compatibility. Select `feeShareMode: "dynamic_marked_equity"` in the constant-product backtest or walk-forward evaluator to use the prior interval's marked LP equity as the next interval's fee-share proxy. The first interval always starts from initial capital. The current bar's end mark is never used to calculate that same bar's fees, avoiding look-ahead bias. Dynamic mode includes previously accrued fees/rewards net of costs in marked equity; this is a simplified reinvestment/share-growth assumption, not a simulation of actual LP-token minting or fee compounding mechanics. If the modeled share capital exceeds interval TVL, the run is blocked.

Final simulated LP value:

```text
LP value = HODL value * (1 - IL) + fees + rewards - costs - exit costs
```

## Known approximations

- Both fee-share modes are proxies, not verified LP-token ownership. The fixed mode holds the initial-capital proxy constant; dynamic mode updates it from prior marked equity and assumes accrued returns expand the fee-earning share.
- Neither mode models actual LP-token mint/burn, pool-specific fee growth inside the position, range management, token-specific gas, or transaction-level slippage.
- Rewards and costs must be actual position-attributable historical inputs; pool-level farm APR must not be substituted.
- The result is a historical comparison, not a forecast and not a signal to deploy capital.

Before this is used for strategy selection, add walk-forward tests, multiple market regimes, verified provider provenance, and independent validation against known on-chain position accounting.


## Market-regime diagnostics

`classifyMarketRegimes` labels each observation using a fixed trailing window that includes the current bar and never reads future observations. It reports three independent axes:

- Trend: rising, falling, or sideways from cumulative price-ratio return over the window.
- Volatility: high or normal from the sample standard deviation of per-bar log returns.
- Liquidity: deteriorating or stable from current TVL drawdown versus the maximum TVL in the trailing window.

The composite label prioritizes liquidity stress, then high volatility, then trend. The independent axes remain available so a rising market can simultaneously be volatile or suffer liquidity deterioration. Early observations return `insufficient_data` until the full window exists.

Inputs must use a continuous, consistently denominated price ratio and synchronized positive USD TVL observations. Do not pass per-bar re-based price ratios or mix pool-level and position-level measures. Thresholds are explicit configurable heuristics, not trained parameters. The classifier is diagnostic only: it does not forecast returns, optimize a strategy, validate LP profitability, or authorize ENTER/EXIT actions.

## Walk-forward performance by market regime

`evaluateWalkForwardByRegime` attributes only out-of-sample test-interval PnL to the composite regime assessed at the end of each interval. For each interval, it compares the change in the simplified constant-product LP principal mark with the previous bar, then adds that interval's position-attributable fees and rewards and subtracts costs. HODL PnL is measured over the same interval. Results are grouped by regime and include interval counts, fold counts, positive-LP-interval rate, total PnL, LP-versus-HODL outperformance, and average outperformance per interval.

The evaluator requires one timestamp-aligned regime assessment per source bar, contiguous test slices, and a training endpoint immediately before each test window. Overlapping test windows are rejected to prevent double counting. Intervals whose regime classifier has not yet accumulated its full trailing window are excluded and counted explicitly.

This is interval PnL attribution, not a compounded portfolio equity curve or a complete walk-forward strategy optimizer. The existing constant-product fee-share approximation remains in force. Regime groups with few observations are descriptive only; do not rank or select a strategy from sparse samples. A credible strategy review must also inspect each fold, all regime sample sizes, data provenance, drawdowns, costs, and independent validation. No regime result automatically enables ENTER or real execution.

## Walk-forward risk and sample sufficiency

The walk-forward regime report also exposes per-fold out-of-sample risk metrics:

- LP and HODL PnL and their difference for each test fold.
- Maximum peak-to-trough drawdown in USD and percent, calculated from a fold-local equity path initialized at the configured initial capital.
- Sample standard deviation of interval LP PnL and the percentage of positive LP intervals.
- Regime-conditional PnL and drawdown within each fold.

Regime-conditional drawdown is calculated on the ordered subset of test intervals assigned to that regime, with a fresh initial-capital baseline. It is a conditional diagnostic, not the drawdown of a continuously held regime-switching portfolio. The overall fold drawdown includes every test interval, including intervals whose regime is still `insufficient_data`.

Each regime receives a sample status. By default, at least 30 unique test intervals and 3 distinct folds are required before the regime is marked `sufficient`; both thresholds are configurable. This is a conservative reporting gate, not a statistical significance test. Also inspect fold-to-fold PnL dispersion and the number of positive folds; a positive aggregate result can conceal unstable or concentrated performance.

The report's overall PnL totals include all unique out-of-sample test intervals. Regime-group totals include only intervals with a valid regime classification, so their sum can be lower when warm-up intervals are excluded. Test windows may not overlap. Fold metrics always use canonical source-history bars; supplied fold objects are checked for timestamps and boundaries, not trusted as an alternate source of financial values.


## Deterministic constant-product stress scenarios

`stressTestConstantProduct` re-runs the same validated historical bars with an explicit set of user/research-supplied multiplicative shocks. It reports baseline and stressed results plus deltas for LP value/return, HODL value, fees, costs, and LP-versus-HODL outperformance.

Every scenario must provide:
- `relativePriceRatioMultiplier`: multiplies each bar's entry-relative price ratio and therefore changes the modeled impermanent-loss mark.
- `hodlValueMultiplier`: independently multiplies each bar's USD mark for the original 50/50 HODL basket.
- `tvlMultiplier`: models liquidity withdrawal by scaling interval TVL.
- `volumeMultiplier`: models activity decline by scaling interval volume.
- `feeRateMultiplier`: scales the LP fee fraction; the canonical 0..0.1 fee-rate validation still applies.
- `additionalExitCostUsd`: a one-time extra USD exit-cost assumption deducted from the stressed result.

These factors are deliberately explicit and independent. A price-ratio shock alone does not determine the USD value of the two-token HODL basket, so the caller must supply both price-ratio and HODL-value assumptions. Do not treat illustrative factors as observed market history, probabilities, forecasts, or calibrated stress magnitudes.

The scenario engine does not mutate source bars, invent observations, interpolate missing data, or bypass the canonical data-quality checks. A stressed TVL below the simulated capital allocation, an invalid shocked fee rate, or any other invalid stressed input blocks the scenario. The extra exit cost is only a transparent scalar proxy; it is not a transaction-level slippage, depth, gas, or exit-liquidity model. Do not use this tool as a live signal or as evidence that an LP position can be exited at the modeled price.


## Constant-product exit quote and liquidity gate

`quoteConstantProductExit` provides a research-only swap quote for a specified token amount expected after LP redemption. It uses the constant-product reserve equation and reports:
- output amount at the reserve-ratio spot price and estimated AMM output;
- input-side swap fee, curve-only impact, fee impact, and total output shortfall separately;
- reserve-share usage, USD slippage proxy, explicitly supplied gas cost, estimated total exit cost, and net output value after gas;
- separate freshness checks for pool reserves and the output-token USD price.

Both source URLs must be HTTPS, timestamps must be timezone-qualified, and policy limits for quote age, price age, reserve share, and total price impact are explicit. A quote may return arithmetic estimates with `status: "blocked"`; callers must not treat a blocked quote as executable. Stale data, excessive reserve share, excessive impact, or gas consuming all output value adds a blocking reason.

The caller must supply the exact normalized token amount expected from LP redemption, reserves in matching token units, and a compatible external USD price observation. This function does not calculate LP-token redemption, token decimals, multi-hop routing, network-specific gas, transaction success, or guaranteed execution. The USD slippage proxy values the spot-versus-quoted output difference at the supplied output-token price; it is not an oracle guarantee. This quote is not yet wired to live DEX ingestion and cannot unblock the ENTER gate.


## Whole-position constant-product exit estimate

`assessConstantProductPositionExit` combines two independently validated swap quotes after a DEX-specific adapter has already supplied the exact normalized token0 and token1 redemption amounts. Both legs must convert into the same settlement asset, and each quote's input amount must exactly match its redemption amount.

The report adds the two legs' spot-marked gross proceeds, modeled slippage, gas, total exit costs, net proceeds, and net PnL/return versus an explicit USD cost basis. A blocked quote on either leg blocks the entire position estimate and withholds partial PnL. Quote arithmetic is cross-checked before aggregation so inconsistent proceeds/cost fields are rejected.

This is not a universal LP redemption implementation: pool reserve and LP-supply semantics vary by DEX and must be verified by the adapter. The helper does not derive redemption amounts, normalize token decimals, account for multi-hop routes, model price impact across multiple pools, estimate transaction success, or include taxes/financing. The two legs' quote gas inputs must represent the intended total transaction gas allocation; if both swaps occur in one transaction, do not duplicate a shared gas estimate. It remains research-only and does not enable ENTER or live execution.


## LP redemption observation validation

The whole-position exit path can now consume a structurally validated redemption observation. The gate requires exact DEX/pool/token-order identity, positive normalized LP token amount and supply, positive normalized amounts returned for both underlying tokens, a timezone-qualified observation timestamp, an HTTPS source identifier, and configured freshness/maximum-position-share limits. A blocked redemption prevents both swap quotes from being aggregated into position PnL.

This gate does not authenticate the provider, verify a transaction, or calculate the DEX redemption amounts. Those values must come from a provider-specific adapter with verified units and semantics. No universal reserve-ratio redemption formula is assumed, and no live redemption endpoint is currently connected.


## Constant-product marked-equity risk metrics

The constant-product backtest now tracks a chronological marked LP-equity path. Each bar marks the simplified LP principal using that bar's HODL basket value and impermanent-loss estimate, then adds cumulative position-attributable fees and rewards and subtracts cumulative costs. The path starts at initial capital, so drawdown includes losses from the initial deposit as well as later peak-to-trough declines.

The result exposes:
- `maxDrawdownUsd` and `maxDrawdownPercent`: peak-to-trough drawdown on marked equity. The terminal value also deducts the one-time exit cost, so a large modeled exit cost can increase final drawdown.
- `worstIntervalPnlUsd`: the worst change between consecutive bar marks before the terminal one-time exit cost.
- `positiveIntervalRate`: share of historical bar-to-bar marks with positive PnL, also before the terminal exit cost.

These are risk diagnostics for the same simplified constant-product scenario, not a transaction-level portfolio equity simulation. They inherit the fixed initial-capital/TVL fee-share proxy and do not model changing LP shares, compounding, exact redemption, or intrabar paths. Drawdown based on bar closes can miss losses within an interval. A one-time exit cost affects terminal equity/drawdown but is not assigned to a historical interval. Arithmetic overflow now blocks the backtest rather than returning non-finite PnL or risk metrics.


Stress comparisons now include changes in maximum drawdown (USD and percentage points), worst marked interval PnL, and positive marked-interval rate (percentage points), in addition to terminal value, return, fees, costs, and HODL outperformance. This makes risk deterioration visible even when a scenario's terminal return remains superficially acceptable. Deltas compare the same bar-close model; they do not capture intrabar drawdown or make the stress assumptions probabilistic.


## Full-cost position economics

`summarizePositionEconomics` adds a one-time entry cost to a completed constant-product backtest and reports cash-in/cash-out economics. Entry cost is assumed to be paid in addition to the deployed LP principal. The backtest separately reports interval operating costs and the one-time terminal exit cost; the summary adds entry cost to those amounts without deducting any cost twice.

The report includes total cash outlay (principal plus entry cost), final LP proceeds, fee income, attributable rewards, operating costs, entry cost, exit cost, total costs, net LP PnL and net return on total cash outlay. The HODL comparator uses the same total cash outlay, while LP-versus-HODL outperformance compares the two final asset values directly.

This is an accounting wrapper over the existing simplified historical model. It does not estimate entry execution, token-specific gas, actual redemption, price impact, or whether the assumed costs were achievable. Supply only position-attributable historical costs. Do not mix entry costs into bar-level costs or terminal exit costs, or they will be double-counted.


## Dynamic fee-share sensitivity

The backtest and walk-forward regime evaluator expose the same `feeShareMode` choice so a research run can compare fixed initial-capital allocation with a chronological marked-equity proxy. The walk-forward evaluator calculates the fee-share path over the full canonical source history before attributing only out-of-sample interval PnL; this preserves the state carried into each test window and avoids resetting fee-share capital at fold boundaries. The default remains fixed mode, and the selected mode is included in the backtest result for auditability.

Dynamic mode is a sensitivity assumption, not a more authoritative estimate. In particular, it can overstate fee capture if fees are not reinvested or if the provider's TVL/volume windows are misaligned. Compare both modes, inspect the raw input provenance, and do not treat either result as a live signal.


## Fee-share model sensitivity comparison

`compareConstantProductFeeShareModes` runs the same canonical history twice: once with fixed initial-capital allocation and once with dynamic marked-equity allocation. It reports both full backtest results and deltas for terminal LP value, return, fees, drawdown, worst interval PnL, and positive interval rate. `terminalValueSensitivityPercent` expresses the absolute terminal value spread as a percentage of initial capital.

This spread is a model-assumption sensitivity diagnostic only. It is not a confidence interval, statistical error bar, or forecast. If the dynamic mode is blocked by its position-share/TVL guard, the comparison is blocked rather than silently dropping the dynamic result. A large spread means the result depends materially on the reinvestment/share-growth assumption and should be treated as less robust until actual position-level fee accounting is available.


## Position-size / TVL sensitivity

`analyzeConstantProductCapitalSensitivity` re-runs one identical historical bar series for an explicitly ordered list of position sizes. Every size is passed through the canonical backtest and its data-quality and allocation-versus-TVL gates. The report retains each scenario as either `ready` with its complete backtest result or `blocked` with the reason; it never silently drops an oversized position. Allocation percentages are `null` when the corresponding TVL extreme is non-finite or non-positive, rather than emitting Infinity or NaN.

For context, each scenario reports the position size as a percentage of the lowest and highest observed interval TVL. The allocation-at-minimum-TVL figure is the most restrictive observed size ratio in the supplied history. A ready result only means the simplified model's configured checks passed; it does not prove that the pool could accept the position without market impact, that volume and TVL are correctly synchronized, or that fees would scale linearly with capital.

Use a range of realistic position sizes and compare net return, fees, drawdown, and blocked scenarios. The tool does not extrapolate volume, simulate a price impact caused by the tested position, estimate market capacity, or change the underlying bar data. It is a historical sensitivity diagnostic, not an execution-capacity quote or trading signal.


The sensitivity analyzer also accepts `maxTvlShareFraction` (0..1, default 1 for compatibility). When configured, a scenario is blocked if its capital would exceed that fraction of any observed interval TVL. The report exposes `maxAllowedCapitalUsd`, calculated from the lowest valid TVL in the history and the configured fraction. This is a conservative screening ceiling, not a proof of market capacity: it does not model the price impact caused by the position or guarantee proportional fee capture. For example, a 5% policy means the tested position must remain at or below 5% of every interval's observed TVL.
