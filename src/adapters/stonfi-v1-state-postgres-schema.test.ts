import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("STON.fi PostgreSQL schema matches the runtime adapter table and column contract", async () => {
  const [schema, adapter] = await Promise.all([
    readFile("docs/postgres-stonfi-v1-state-schema.sql", "utf8"),
    readFile("src/adapters/stonfi-v1-state-postgres-repository.ts", "utf8"),
  ]);

  for (const table of ["stonfi_v1_state_history", "stonfi_v1_state_heads", "stonfi_v1_reserve_diagnostics"]) {
    assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
    assert.ok(adapter.includes(table), `adapter must reference ${table}`);
  }
  for (const column of ["pool_address", "masterchain_seqno", "root_hash", "observed_at", "state"]) {
    assert.match(schema, new RegExp(`\\b${column}\\b`));
  }
  assert.ok(schema.includes("PRIMARY KEY (pool_address, masterchain_seqno)"));
  assert.ok(schema.includes("FOREIGN KEY (pool_address, masterchain_seqno)"));
  assert.match(schema, /pg_advisory_xact_lock/);
  assert.ok(schema.includes("PRIMARY KEY (pool_address, event_id)"));
  assert.ok(schema.includes("UNIQUE (pool_address, previous_seqno, current_seqno)"));
  assert.ok(adapter.includes("stonfi_v1_reserve_diagnostics"));
  assert.match(schema, /recorded_at timestamptz/);
  assert.match(adapter, /current_seqno, recorded_at, status, diagnostic/);
});
