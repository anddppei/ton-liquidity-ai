import "dotenv/config";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import { Pool } from "pg";
import { assessPool } from "./engine/decision.js";
import { isSnapshot } from "./server/validation.js";
import { acceptSnapshot } from "./server/snapshot-store.js";
import { summarizeSnapshotFreshness } from "./server/freshness.js";
import { readJsonBody, RequestBodyError } from "./server/request-body.js";
import { assessServerReadiness } from "./server/readiness.js";
import { initializePersistence, type ClosablePgPoolLike } from "./server/persistence.js";
import { listenWithCleanup } from "./server/lifecycle.js";
import { startupFailureCode } from "./server/startup-diagnostics.js";
import { initializeStonV1ObservationRuntime } from "./server/stonfi-v1-runtime.js";
import { readTrustedPoolVolumeSources } from "./server/trusted-volume-sources.js";
import { assessVolumeSourceStatus } from "./server/volume-source-status.js";

const port = Number(process.env.PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PORT must be an integer between 1 and 65535");
if (process.env.TRADING_MODE !== undefined && process.env.TRADING_MODE !== "paper") {
  throw new Error("Only TRADING_MODE=paper is supported; live execution is not implemented");
}
if (process.env.NODE_ENV === "production" && (process.env.INGEST_API_TOKEN ?? "").length < 32) {
  throw new Error("Production requires a randomly generated INGEST_API_TOKEN of at least 32 characters");
}

function createPgPool(connectionString: string): ClosablePgPoolLike {
  const driver = new Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
  driver.on("error", () => {
    // Avoid an unhandled EventEmitter error; /ready will independently probe connectivity.
    console.error("Unexpected idle PostgreSQL client error");
  });
  return {
    query: async <Row = Record<string, unknown>>(sql: string, values?: unknown[]) => {
      const result = await driver.query(sql, values as any[] | undefined);
      return { rows: result.rows as Row[], rowCount: result.rowCount };
    },
    connect: async () => {
      const client = await driver.connect();
      return {
        query: async <Row = Record<string, unknown>>(sql: string, values?: unknown[]) => {
          const result = await client.query(sql, values as any[] | undefined);
          return { rows: result.rows as Row[], rowCount: result.rowCount };
        },
        release: (error?: Error | boolean) => client.release(error),
      };
    },
    end: () => driver.end(),
  };
}

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

async function startServer(): Promise<void> {
  // Validate operator trust configuration before opening database connections.
  const trustedVolumeSources = readTrustedPoolVolumeSources(process.env);
  const volumeSourceStatus = assessVolumeSourceStatus(trustedVolumeSources);
  const persistence = await initializePersistence({
    nodeEnv: process.env.NODE_ENV,
    databaseUrl: process.env.DATABASE_URL,
    createPool: createPgPool,
  });
  let stonV1Runtime: Awaited<ReturnType<typeof initializeStonV1ObservationRuntime>>;
  try {
    stonV1Runtime = await initializeStonV1ObservationRuntime({
      env: process.env,
      ...(persistence.stonV1SqlPool ? { pool: persistence.stonV1SqlPool } : {}),
    });
  } catch (error) {
    await persistence.close().catch(() => undefined);
    throw error;
  }
  const closeResources = async (): Promise<void> => {
    try {
      await stonV1Runtime?.close();
    } finally {
      await persistence.close();
    }
  };
  const readiness = assessServerReadiness(process.env.NODE_ENV, persistence.status);
  const MAX_SNAPSHOTS = 2_000;
  const allowedOrigins = (process.env.CORS_ORIGIN ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);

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
        let databaseHealthy = true;
        try { await persistence.checkHealth(); } catch { databaseHealthy = false; }
        const ready = readiness.ready && databaseHealthy;
        return send(res, 200, {
          ok: true, mode: "paper", executionEnabled: false,
          readiness: ready ? "ready" : "degraded", ready, persistence: persistence.status,
          timestamp: new Date().toISOString(),
        });
      }
      if (req.method === "GET" && url.pathname === "/ready") {
        let databaseHealthy = true;
        try { await persistence.checkHealth(); } catch { databaseHealthy = false; }
        const ready = readiness.ready && databaseHealthy;
        return send(res, ready ? 200 : 503, {
          ready, mode: "paper", executionEnabled: false, persistence: persistence.status,
          reason: ready ? undefined : !databaseHealthy
            ? "Database connectivity check failed"
            : "Production readiness requires durable database-backed snapshot and paper-ledger storage",
        });
      }
      if (req.method === "GET" && url.pathname === "/api/volume-sources/status") {
        return send(res, 200, {
          ...volumeSourceStatus,
          mode: "paper",
          executionEnabled: false,
          note: "Registry configuration is validated, but live volume ingestion and fee-APR pipeline are not integrated.",
        });
      }
      if (req.method === "GET" && url.pathname === "/api/stonfi-v1/status") {
        const diagnostics = stonV1Runtime?.supervisor.diagnostics;
        const cycle = diagnostics?.lastCycle;
        return send(res, 200, {
          enabled: stonV1Runtime !== null,
          mode: "paper",
          executionEnabled: false,
          observation: diagnostics ? {
            status: diagnostics.status,
            cycleInFlight: diagnostics.cycleInFlight,
            cyclesCompleted: diagnostics.cyclesCompleted,
            consecutiveFailures: diagnostics.consecutiveFailures,
            lastCycle: cycle ? {
              startedAtMs: cycle.startedAtMs,
              completedAtMs: cycle.completedAtMs,
              durationMs: cycle.durationMs,
              status: cycle.status,
              failureCode: cycle.failureCode,
              health: cycle.health,
            } : null,
          } : null,
        });
      }
      if (req.method === "GET" && url.pathname === "/api/dashboard") {
        const [poolsTracked, snapshots, openPaperPositions] = await Promise.all([
          persistence.countSnapshots(), persistence.listSnapshots(), persistence.ledger.listOpen(),
        ]);
        return send(res, 200, {
          mode: "paper", executionEnabled: false, persistence: persistence.status,
          poolsTracked, assessments: snapshots.map((snapshot) => assessPool(snapshot)), openPaperPositions,
          dataFreshness: summarizeSnapshotFreshness(snapshots),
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
        const acceptance = await acceptSnapshot(body, persistence.snapshots, MAX_SNAPSHOTS);
        if (!acceptance.accepted) {
          if (acceptance.reason === "capacity") {
            return send(res, 429, { error: "Snapshot capacity reached; retention/DB storage must be configured" });
          }
          return send(res, 409, { error: "Snapshot is not newer than the latest accepted observation" });
        }
        return send(res, 202, { accepted: true, assessment });
      }
      return send(res, 404, { error: "Not found" });
    } catch (error) {
      const status = error instanceof RequestBodyError ? error.status : 500;
      const message = error instanceof Error ? error.message : "Internal error";
      return send(res, status, { error: status === 500 ? "Internal server error" : message });
    }
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; closing HTTP server and persistence pool`);
    server.close((error) => {
      void closeResources().then(() => {
        if (error) {
          console.error("HTTP server shutdown failed");
          process.exitCode = 1;
        }
      }).catch(() => {
        console.error("Persistence pool shutdown failed");
        process.exitCode = 1;
      });
    });
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));

  try {
    await listenWithCleanup(server, port, closeResources);
    console.log(`TON Liquidity AI API listening on :${port} (paper mode; execution disabled; persistence=${persistence.status.kind})`);
  } catch {
    console.error("TON Liquidity AI API failed to bind its HTTP listener");
    throw new Error("HTTP listener startup failed");
  }
}

void startServer().catch((error: unknown) => {
  // Upstream errors can echo connection URLs or provider-controlled text. Log only a stable code.
  console.error(`TON Liquidity AI API startup failed (${startupFailureCode(error)})`);
  process.exitCode = 1;
});
