import { constantProductIlPercent } from "../engine/yield.js";
import type { ConstantProductBar } from "./constant-product.js";

export type FeeShareMode = "fixed_initial_capital" | "dynamic_marked_equity";

/**
 * Produces position-attributable interval fee estimates in chronological order.
 * Dynamic mode uses prior-interval marked equity as the next interval's
 * liquidity-share proxy; it never uses the current bar's future/end mark.
 */
export function calculateConstantProductIntervalFees(
  initialCapitalUsd: number,
  bars: readonly ConstantProductBar[],
  mode: FeeShareMode = "fixed_initial_capital",
): number[] {
  if (!Number.isFinite(initialCapitalUsd) || initialCapitalUsd <= 0) {
    throw new RangeError("initialCapitalUsd must be finite and greater than zero");
  }
  if (mode !== "fixed_initial_capital" && mode !== "dynamic_marked_equity") {
    throw new RangeError("feeShareMode is invalid");
  }

  let priorEquityUsd = initialCapitalUsd;
  let cumulativeFeesUsd = 0;
  let cumulativeRewardsUsd = 0;
  let cumulativeCostsUsd = 0;

  return bars.map((bar) => {
    if (!Number.isFinite(bar.tvlUsd) || bar.tvlUsd <= 0 ||
        !Number.isFinite(bar.intervalVolumeUsd) || bar.intervalVolumeUsd < 0 ||
        !Number.isFinite(bar.feeRate) || bar.feeRate < 0 || bar.feeRate > 0.1 ||
        !Number.isFinite(bar.hodlValueUsd) || bar.hodlValueUsd < 0 ||
        !Number.isFinite(bar.relativePriceRatio) || bar.relativePriceRatio <= 0 ||
        !Number.isFinite(bar.rewardUsd) || bar.rewardUsd < 0 ||
        !Number.isFinite(bar.costsUsd) || bar.costsUsd < 0) {
      throw new RangeError("Fee-share bar contains invalid financial inputs");
    }
    const shareCapitalUsd = mode === "fixed_initial_capital"
      ? initialCapitalUsd
      : Math.max(0, priorEquityUsd);
    if (shareCapitalUsd > bar.tvlUsd) {
      throw new RangeError("Position fee-share capital cannot exceed interval pool TVL");
    }
    const fee = bar.intervalVolumeUsd * bar.feeRate * (shareCapitalUsd / bar.tvlUsd);
    cumulativeFeesUsd += fee;
    cumulativeRewardsUsd += bar.rewardUsd;
    cumulativeCostsUsd += bar.costsUsd;
    const principalUsd = bar.hodlValueUsd *
      (1 - constantProductIlPercent(bar.relativePriceRatio) / 100);
    const markedEquityUsd = principalUsd + cumulativeFeesUsd +
      cumulativeRewardsUsd - cumulativeCostsUsd;
    if (![shareCapitalUsd, fee, cumulativeFeesUsd, cumulativeRewardsUsd,
      cumulativeCostsUsd, principalUsd, markedEquityUsd].every(Number.isFinite)) {
      throw new RangeError("Fee-share allocation arithmetic overflowed");
    }
    priorEquityUsd = markedEquityUsd;
    return fee;
  });
}
