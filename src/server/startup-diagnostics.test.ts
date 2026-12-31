import test from "node:test";
import assert from "node:assert/strict";
import { startupFailureCode } from "./startup-diagnostics.js";

test("startup diagnostics expose stable codes without echoing provider or database secrets", () => {
  const secretUrl = "postgres://operator:super-secret@db.internal:5432/liquidity";
  const error = new Error(`connection failed for ${secretUrl}; api_key=private-value`);
  const code = startupFailureCode(error);
  assert.equal(code, "startup_failed");
  assert.equal(code.includes("super-secret"), false);
  assert.equal(code.includes("private-value"), false);
});

test("startup diagnostics classify known safe configuration failures", () => {
  assert.equal(startupFailureCode(new Error("Production requires DATABASE_URL")), "database_url_required");
  assert.equal(startupFailureCode(new Error("A PostgreSQL pool factory is required when DATABASE_URL is configured")), "persistence_factory_missing");
  assert.equal(startupFailureCode(new Error("PostgreSQL persistence schema is incompatible")), "persistence_schema_incompatible");
  assert.equal(startupFailureCode(new Error("HTTP listener startup failed")), "http_listener_failed");
  assert.equal(startupFailureCode("opaque failure"), "startup_failed");
});
