# Constant-product LP backtest

The current backtester is a historical scenario calculator for a 50/50, full-range, constant-product position only. It must not be used for stable-swap, weighted, or concentrated-liquidity pools.

## Required historical inputs

Each bar must contain:
- `relativePriceRatio`: current token0/token1 price ratio divided by the entry ratio.
- `hodlValueUsd`: current USD value of holding the original 50/50 token basket.
- `intervalVolumeUsd`: volume for this exact interval, not a rolling 24-hour figure.
- `tvlUsd`: USD TVL measured over the same interval.
- `feeRate`: LP fee fraction only. Protocol fee share is excluded.
- `rewardUsd`: rewards actually attributable to the simulated position for this interval.
- `costsUsd`: gas and other position-specific costs during the interval.

## Calculations

For a 50/50 constant-product pool, impermanent loss versus HODL is:

```text
IL = 1 - 2*sqrt(r)/(1+r)
```

where `r` is the relative price ratio. The LP principal value is the HODL basket value multiplied by `(1 - IL)`.

Estimated fee income per interval is:

```text
fees = intervalVolumeUsd * feeRate * (initialCapitalUsd / tvlUsd)
```

Final simulated LP value:

```text
LP value = HODL value * (1 - IL) + fees + rewards - costs - exit costs
```

## Known approximations

- Fee share assumes `initialCapitalUsd / tvlUsd` is a usable proxy for the position's liquidity share in every interval.
- The model does not yet simulate changing liquidity shares, fee reinvestment, range management, token-specific gas, or transaction-level slippage.
- Rewards and costs must be actual position-attributable historical inputs; pool-level farm APR must not be substituted.
- The result is a historical comparison, not a forecast and not a signal to deploy capital.

Before this is used for strategy selection, add walk-forward tests, multiple market regimes, data-quality checks, and independent validation against known on-chain position accounting.