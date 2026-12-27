import type { PaperPosition } from "../domain/types.js";

export interface PaperLedger {
  listOpen(): Promise<PaperPosition[]>;
  save(position: PaperPosition): Promise<void>;
}

/** In-memory reference implementation for local development only. Replace with durable TGCloud DB storage. */
export class MemoryPaperLedger implements PaperLedger {
  private readonly positions = new Map<string, PaperPosition>();
  async listOpen(): Promise<PaperPosition[]> {
    return [...this.positions.values()].filter((p) => p.status === "open");
  }
  async save(position: PaperPosition): Promise<void> {
    this.positions.set(position.id, structuredClone(position));
  }
}

export function markToMarket(position: PaperPosition, currentValueUsd: number, feesEarnedUsd: number, rewardsEarnedUsd: number, estimatedExitCostUsd: number): PaperPosition {
  for (const n of [currentValueUsd, feesEarnedUsd, rewardsEarnedUsd, estimatedExitCostUsd]) {
    if (!Number.isFinite(n) || n < 0) throw new Error("Paper position values must be finite and non-negative");
  }
  return { ...position, currentValueUsd, feesEarnedUsd, rewardsEarnedUsd, estimatedExitCostUsd };
}

export function paperPnl(position: PaperPosition): number {
  return position.currentValueUsd + position.feesEarnedUsd + position.rewardsEarnedUsd
    - position.entryValueUsd - position.estimatedExitCostUsd;
}
