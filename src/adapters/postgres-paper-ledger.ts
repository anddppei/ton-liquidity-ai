import type { PaperPosition } from "../domain/types.js";
import type { PaperLedger } from "../paper/ledger.js";
import type { PgPoolLike } from "./postgres-snapshot-store.js";

interface PaperPositionRow {
  id: string; pool_id: string; opened_at: Date | string;
  entry_value_usd: string | number; current_value_usd: string | number;
  fees_earned_usd: string | number; rewards_earned_usd: string | number;
  estimated_exit_cost_usd: string | number; status: "open" | "closed";
}
function fromRow(row: PaperPositionRow): PaperPosition {
  return {
    id: row.id, poolId: row.pool_id,
    openedAt: row.opened_at instanceof Date ? row.opened_at.toISOString() : new Date(row.opened_at).toISOString(),
    entryValueUsd: Number(row.entry_value_usd), currentValueUsd: Number(row.current_value_usd),
    feesEarnedUsd: Number(row.fees_earned_usd), rewardsEarnedUsd: Number(row.rewards_earned_usd),
    estimatedExitCostUsd: Number(row.estimated_exit_cost_usd), status: row.status,
  };
}

/** Durable paper-only ledger. It cannot submit, sign, or broadcast transactions. */
export class PostgresPaperLedger implements PaperLedger {
  constructor(private readonly pool: PgPoolLike) {}

  async listOpen(): Promise<PaperPosition[]> {
    const result = await this.pool.query<PaperPositionRow>(
      `SELECT id, pool_id, opened_at, entry_value_usd, current_value_usd,
              fees_earned_usd, rewards_earned_usd, estimated_exit_cost_usd, status
       FROM paper_positions WHERE status = 'open' ORDER BY opened_at, id`,
    );
    return result.rows.map(fromRow);
  }

  async save(position: PaperPosition): Promise<void> {
    validatePosition(position);
    await this.pool.query(
      `INSERT INTO paper_positions
       (id, pool_id, opened_at, entry_value_usd, current_value_usd, fees_earned_usd,
        rewards_earned_usd, estimated_exit_cost_usd, status, updated_at)
       VALUES ($1,$2,$3::timestamptz,$4,$5,$6,$7,$8,$9,clock_timestamp())
       ON CONFLICT (id) DO UPDATE SET
         pool_id=EXCLUDED.pool_id, opened_at=EXCLUDED.opened_at,
         entry_value_usd=EXCLUDED.entry_value_usd, current_value_usd=EXCLUDED.current_value_usd,
         fees_earned_usd=EXCLUDED.fees_earned_usd, rewards_earned_usd=EXCLUDED.rewards_earned_usd,
         estimated_exit_cost_usd=EXCLUDED.estimated_exit_cost_usd, status=EXCLUDED.status,
         updated_at=clock_timestamp()`,
      [position.id, position.poolId, position.openedAt, position.entryValueUsd,
       position.currentValueUsd, position.feesEarnedUsd, position.rewardsEarnedUsd,
       position.estimatedExitCostUsd, position.status],
    );
  }
}

function validatePosition(position: PaperPosition): void {
  if (!position || typeof position.id !== "string" || !position.id.trim()
      || typeof position.poolId !== "string" || !position.poolId.trim()
      || !Number.isFinite(Date.parse(position.openedAt))
      || !["open", "closed"].includes(position.status)) {
    throw new TypeError("Invalid paper position identity, timestamp, or status");
  }
  for (const value of [position.entryValueUsd, position.currentValueUsd, position.feesEarnedUsd,
    position.rewardsEarnedUsd, position.estimatedExitCostUsd]) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError("Paper position amounts must be finite and non-negative");
  }
}
