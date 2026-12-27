import "dotenv/config";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import { assessPool } from "./engine/decision.js";
import { MemoryPaperLedger } from "./paper/ledger.js";
import { isSnapshot } from "./server/validation.js";
import { acceptSnapshot, InMemorySnapshotStore } from "./server/snapshot-store.js";
import { summarizeSnapshotFreshness } from "./server/freshness.js";
import { readJsonBody, RequestBodyError } from "./server/request-body.js";
import { assessServerReadiness } from "./server/readiness.js";

const port = Number(process.env.PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PORT must be an integer between 1 and 65535");
if (process.env.TRADING_MODE !== undefined && process.env.TRADING_MODE !== "paper") {
  throw new Error("Only TRADING_MODE=paper is supported; live execution is not implemented");
}
if (process.env.NODE_ENV === "production" && (process.env.INGEST_API_TOKEN ?? "").length < 32) {
  throw new Error("Production requires a randomly generated INGEST_API_TOKEN of at least 32 characters");
}
const ledger = new MemoryPaperLedger();
const snapshots = new InMemorySnapshotStore();
const decisions = new Map<string, ReturnType<typeof assessPool>>();
const MAX_SNAPSHOTS = 2_000;
const allowedOrigins = (process.env.CORS_ORIGIN ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);

// This server currently uses process-local stores. Never report it as durably
// ready: restarts discard snapshots and paper-ledger state.
const persistence = Object.freeze({ kind: "process_memory", durable: false, restartSafe: false });
const readiness = assessServerReadiness(process.env.NODE_ENV, persistence);

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}
const server = createServer(async (req, res) => {
  try {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.length > 0) {
      if (!allowedOrigins.includes(origin)) return send(res, 403, { error: "Origin is not allowed" });
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
      res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
      res.setHeader("access-control-allow-headers", "Content-Type, Authorization");
    }
    if (req.method === "OPTIONS") {
      if (!origin || !allowedOrigins.includes(origin)) return send(res, 403, { error: "CORS preflight origin is not allowed" });
      res.writeHead(204);
      return res.end();
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") {
      return send(res, 200, {
        ok: true, mode: "paper", executionEnabled: false,
        readiness: readiness.status, ready: readiness.ready, persistence, timestamp: new Date().toISOString(),
      });
    }
    if (req.method === "GET" && url.pathname === "/ready") {
      const ready = readiness.ready;
      return send(res, ready ? 200 : 503, {
        ready, mode: "paper", executionEnabled: false, persistence,
        reason: ready ? undefined : "Production readiness requires durable database-backed snapshot and paper-ledger storage",
      });
    }
    if (req.method === "GET" && url.pathname === "/api/dashboard") {
      return send(res, 200, {
        mode: "paper", executionEnabled: false, persistence,
        poolsTracked: snapshots.size,
        assessments: [...decisions.values()],
        openPaperPositions: await ledger.listOpen(),
        dataFreshness: summarizeSnapshotFreshness(snapshots.list()),
      });
    }
    if (req.method === "POST" && url.pathname === "/api/pools/snapshot") {
      const expected = process.env.INGEST_API_TOKEN;
      if (!expected && process.env.NODE_ENV === "production") {
        return send(res, 503, { error: "Snapshot ingestion is disabled: INGEST_API_TOKEN is not configured" });
      }
      if (expected && req.headers.authorization !== `Bearer ${expected}`) {
        return send(res, 401, { error: "Unauthorized" });
      }
      const body = await readJsonBody(req);
      if (!isSnapshot(body)) return send(res, 400, { error: "Invalid pool snapshot schema or untrusted source metadata" });
      const assessment = assessPool(body);
      const acceptance = await acceptSnapshot(body, snapshots, MAX_SNAPSHOTS);
      if (!acceptance.accepted) {
        if (acceptance.reason === "capacity") {
          return send(res, 429, { error: "Snapshot capacity reached; retention/DB storage must be configured" });
        }
        return send(res, 409, { error: "Snapshot is not newer than the latest accepted observation" });
      }
      decisions.set(body.poolId, assessment);
      return send(res, 202, { accepted: true, assessment });
    }
    return send(res, 404, { error: "Not found" });
  } catch (error) {
    const status = error instanceof RequestBodyError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Internal error";
    return send(res, status, { error: status === 500 ? "Internal server error" : message });
  }
});
server.listen(port, () => {
  console.log(`TON Liquidity AI API listening on :${port} (paper mode; execution disabled; persistence=process_memory)`);
});
