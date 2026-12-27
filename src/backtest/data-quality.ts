import type { ConstantProductBar } from "./constant-product.js";

export type DataQualitySeverity = "error" | "warning";

export interface DataQualityIssue {
  code:
    | "insufficient_history"
    | "invalid_timestamp"
    | "non_increasing_timestamp"
    | "invalid_price_ratio"
    | "invalid_non_negative_value"
    | "zero_tvl"
    | "allocation_exceeds_tvl"
    | "invalid_fee_rate"
    | "large_interval_gap";
  severity: DataQualitySeverity;
  index?: number;
  message: string;
}

export interface ConstantProductDataQualityReport {
  status: "ready" | "blocked";
  barsChecked: number;
  firstTimestamp: string | null;
  lastTimestamp: string | null;
  issues: DataQualityIssue[];
}

function isValidTimezoneQualifiedIsoDateTime(value: string): boolean {
  const match = /^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2})(?:\\.\\d+)?(Z|([+-])(\\d{2}):(\\d{2}))$/i.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, zone, , zoneHourText, zoneMinuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 ||
      calendar.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return false;
  if (zone && zone.toUpperCase() !== "Z" &&
      (Number(zoneHourText) > 23 || Number(zoneMinuteText) > 59)) return false;
  return Number.isFinite(Date.parse(value));
}

export interface DataQualityOptions {
  minimumBars?: number;
  /** Expected spacing between bars. When set, larger gaps are reported. */
  expectedIntervalMs?: number;
  /** A gap above expectedIntervalMs * maxGapMultiple is a warning. */
  maxGapMultiple?: number;
}

/**
 * Inspects historical CP bars without mutating them or silently repairing data.
 * Errors block backtesting; interval gaps are warnings because market closures
 * and provider outages need explicit interpretation by the research workflow.
 */
export function inspectConstantProductHistory(
  bars: readonly ConstantProductBar[],
  initialCapitalUsd: number,
  options: DataQualityOptions = {},
): ConstantProductDataQualityReport {
  const minimumBars = options.minimumBars ?? 1;
  const maxGapMultiple = options.maxGapMultiple ?? 1.5;
  if (!Number.isSafeInteger(minimumBars) || minimumBars < 1) {
    throw new RangeError("minimumBars must be a positive safe integer");
  }
  if (options.expectedIntervalMs !== undefined &&
      (!Number.isFinite(options.expectedIntervalMs) || options.expectedIntervalMs <= 0)) {
    throw new RangeError("expectedIntervalMs must be finite and greater than zero");
  }
  if (!Number.isFinite(maxGapMultiple) || maxGapMultiple < 1) {
    throw new RangeError("maxGapMultiple must be finite and at least one");
  }

  const issues: DataQualityIssue[] = [];
  const add = (code: DataQualityIssue["code"], severity: DataQualitySeverity, message: string, index?: number) => {
    issues.push({ code, severity, message, ...(index === undefined ? {} : { index }) });
  };

  if (!Number.isFinite(initialCapitalUsd) || initialCapitalUsd <= 0) {
    add("invalid_non_negative_value", "error", "initialCapitalUsd must be finite and greater than zero");
  }
  if (bars.length < minimumBars) {
    add("insufficient_history", "error", `At least ${minimumBars} bars are required; received ${bars.length}`);
  }

  let previousTimestamp: number | null = null;
  let firstTimestamp: string | null = null;
  let lastTimestamp: string | null = null;

  bars.forEach((bar, index) => {
    const timestamp = Date.parse(bar.timestamp);
    if (!isValidTimezoneQualifiedIsoDateTime(bar.timestamp) || !Number.isFinite(timestamp)) {
      add("invalid_timestamp", "error", "Timestamp must be a valid ISO date-time with an explicit timezone", index);
    } else {
      firstTimestamp ??= bar.timestamp;
      lastTimestamp = bar.timestamp;
      if (previousTimestamp !== null) {
        if (timestamp <= previousTimestamp) {
          add("non_increasing_timestamp", "error", "Timestamps must be strictly increasing", index);
        } else if (options.expectedIntervalMs !== undefined &&
                   timestamp - previousTimestamp > options.expectedIntervalMs * maxGapMultiple) {
          add("large_interval_gap", "warning", "Gap between observations exceeds the configured interval tolerance", index);
        }
      }
      previousTimestamp = timestamp;
    }

    if (!Number.isFinite(bar.relativePriceRatio) || bar.relativePriceRatio <= 0) {
      add("invalid_price_ratio", "error", "relativePriceRatio must be finite and greater than zero", index);
    }
    for (const [name, value] of [
      ["hodlValueUsd", bar.hodlValueUsd],
      ["intervalVolumeUsd", bar.intervalVolumeUsd],
      ["tvlUsd", bar.tvlUsd],
      ["rewardUsd", bar.rewardUsd],
      ["costsUsd", bar.costsUsd],
    ] as const) {
      if (!Number.isFinite(value) || value < 0) {
        add("invalid_non_negative_value", "error", `${name} must be finite and non-negative`, index);
      }
    }
    if (Number.isFinite(bar.tvlUsd) && bar.tvlUsd === 0) {
      add("zero_tvl", "error", "tvlUsd must be greater than zero", index);
    } else if (Number.isFinite(bar.tvlUsd) && bar.tvlUsd > 0 &&
               Number.isFinite(initialCapitalUsd) && initialCapitalUsd > bar.tvlUsd) {
      add("allocation_exceeds_tvl", "error", "Initial capital cannot exceed pool TVL in this simplified model", index);
    }
    if (!Number.isFinite(bar.feeRate) || bar.feeRate < 0 || bar.feeRate > 0.1) {
      add("invalid_fee_rate", "error", "feeRate must be between zero and 0.1", index);
    }
  });

  return {
    status: issues.some((issue) => issue.severity === "error") ? "blocked" : "ready",
    barsChecked: bars.length,
    firstTimestamp,
    lastTimestamp,
    issues,
  };
}
