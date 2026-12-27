import type { ConstantProductBacktestResult } from "./constant-product.js";

export interface PositionEconomicsReport {
  initialCapitalUsd: number;
  entryCostUsd: number;
  totalCashOutlayUsd: number;
  finalLpProceedsUsd: number;
  finalHodlValueUsd: number;
  feesEarnedUsd: number;
  rewardsEarnedUsd: number;
  operatingCostsUsd: number;
  exitCostUsd: number;
  totalCostsUsd: number;
  netLpPnlUsd: number;
  netLpReturnPercent: number;
  hodlNetPnlUsd: number;
  hodlNetReturnPercent: number;
  lpOutperformanceVsHodlUsd: number;
}

/**
 * Adds one-time entry friction to an already validated CP backtest.
 * Entry costs are assumed to be paid in addition to the deployed principal;
 * operating and exit costs are already deducted by the backtest result.
 * The HODL comparator uses the same total cash outlay for a like-for-like
 * capital-efficiency comparison. This is accounting, not an execution quote.
 */
export function summarizePositionEconomics(
  backtest: ConstantProductBacktestResult,
  entryCostUsd: number,
): PositionEconomicsReport {
  if (!Number.isFinite(entryCostUsd) || entryCostUsd < 0) {
    throw new RangeError("entryCostUsd must be finite and non-negative");
  }

  const values = [
    backtest.initialCapitalUsd,
    backtest.finalIlPercentVsHodl,
    backtest.lpReturnPercent,
    backtest.hodlReturnPercent,
    backtest.outperformanceUsd,
    backtest.finalLpValueUsd,
    backtest.finalHodlValueUsd,
    backtest.feesEarnedUsd,
    backtest.rewardsEarnedUsd,
    backtest.operatingCostsUsd,
    backtest.exitCostUsd,
    backtest.costsUsd,
  ];
  if (!values.every(Number.isFinite) ||
      backtest.initialCapitalUsd <= 0 ||
      backtest.finalLpValueUsd < 0 ||
      backtest.finalHodlValueUsd < 0 ||
      backtest.finalIlPercentVsHodl < 0 || backtest.finalIlPercentVsHodl > 100 ||
      backtest.feesEarnedUsd < 0 ||
      backtest.rewardsEarnedUsd < 0 ||
      backtest.operatingCostsUsd < 0 ||
      backtest.exitCostUsd < 0 ||
      Math.abs(backtest.costsUsd - (backtest.operatingCostsUsd + backtest.exitCostUsd)) >
        1e-9 * Math.max(1, backtest.costsUsd)) {
    throw new RangeError("Backtest result contains invalid or inconsistent position economics");
  }

  const expectedFinalLpValue = backtest.finalHodlValueUsd *
    (1 - backtest.finalIlPercentVsHodl / 100) + backtest.feesEarnedUsd +
    backtest.rewardsEarnedUsd - backtest.costsUsd;
  const expectedLpReturn = (backtest.finalLpValueUsd / backtest.initialCapitalUsd - 1) * 100;
  const expectedHodlReturn = (backtest.finalHodlValueUsd / backtest.initialCapitalUsd - 1) * 100;
  const expectedOutperformance = backtest.finalLpValueUsd - backtest.finalHodlValueUsd;
  const close = (actual: number, expected: number) =>
    Number.isFinite(expected) && Math.abs(actual - expected) <=
      1e-9 * Math.max(1, Math.abs(actual), Math.abs(expected));
  if (!close(backtest.finalLpValueUsd, expectedFinalLpValue) ||
      !close(backtest.lpReturnPercent, expectedLpReturn) ||
      !close(backtest.hodlReturnPercent, expectedHodlReturn) ||
      !close(backtest.outperformanceUsd, expectedOutperformance)) {
    throw new RangeError("Backtest result arithmetic is inconsistent");
  }

  const totalCashOutlayUsd = backtest.initialCapitalUsd + entryCostUsd;
  const totalCostsUsd = entryCostUsd + backtest.costsUsd;
  const netLpPnlUsd = backtest.finalLpValueUsd - totalCashOutlayUsd;
  const hodlNetPnlUsd = backtest.finalHodlValueUsd - totalCashOutlayUsd;
  const netLpReturnPercent = netLpPnlUsd / totalCashOutlayUsd * 100;
  const hodlNetReturnPercent = hodlNetPnlUsd / totalCashOutlayUsd * 100;
  const lpOutperformanceVsHodlUsd = backtest.finalLpValueUsd - backtest.finalHodlValueUsd;

  if (![totalCashOutlayUsd, totalCostsUsd, netLpPnlUsd, hodlNetPnlUsd,
    netLpReturnPercent, hodlNetReturnPercent, lpOutperformanceVsHodlUsd].every(Number.isFinite)) {
    throw new RangeError("Position economics arithmetic overflowed");
  }

  return {
    initialCapitalUsd: backtest.initialCapitalUsd,
    entryCostUsd,
    totalCashOutlayUsd,
    finalLpProceedsUsd: backtest.finalLpValueUsd,
    finalHodlValueUsd: backtest.finalHodlValueUsd,
    feesEarnedUsd: backtest.feesEarnedUsd,
    rewardsEarnedUsd: backtest.rewardsEarnedUsd,
    operatingCostsUsd: backtest.operatingCostsUsd,
    exitCostUsd: backtest.exitCostUsd,
    totalCostsUsd,
    netLpPnlUsd,
    netLpReturnPercent,
    hodlNetPnlUsd,
    hodlNetReturnPercent,
    lpOutperformanceVsHodlUsd,
  };
}
