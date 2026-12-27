import "dotenv/config";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PoolSnapshot } from "./domain/types.js";
import { assessPool } from "./engine/decision.js";
import { MemoryPaperLedger } from "./paper/ledger.js";

const port = Number(process.env.PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PORT must be an integer between 1 and 65535");
if (process.env.TRADING_MODE !== undefined && process.env.TRADING_MODE !== "paper") {
  throw new Error("Only TRADING_MODE=paper is supported; live execution is not implemented");
}
if (process.env.NODE_ENV === "production" && (process.env.INGEST_API_TOKEN ?? "").length < 32) {
  throw new Error("Production requires a randomly generated INGEST_API_TOKEN of at least 32 characters");
}
const ledger = new MemoryPaperLedger();
const snapshots = new Map<string, PoolSnapshot>();
const decisions = new Map<string, ReturnType<typeof assessPool>>();
const MAX_SNAPSHOTS = 2_000;
const allowedOrigins = (process.env.CORS_ORIGIN ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}
async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 256_000) throw new Error("Payload too large");
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function isNonEmptyString(value: unknown, maxLength = 256): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}
function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function isIsoTimestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}
function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0;
  } catch {
    return false;
  }
}
function isSnapshot(v: unknown): v is PoolSnapshot {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const p = v as Record<string, unknown>;
  if (!isNonEmptyString(p.poolId) || !isNonEmptyString(p.token0) || !isNonEmptyString(p.token1)) return false;
  if (p.token0 === p.token1) return false;
  if (!["constant_product", "stable_swap", "weighted_stable_swap", "weighted_constant_product", "concentrated", "unknown"].includes(String(p.poolCurve))) return false;
  if (!isFiniteNonNegative(p.tvlUsd) || p.tvlUsd === 0 || !isFiniteNonNegative(p.volume24hUsd)) return false;
  if (typeof p.feeRate !== "number" || !Number.isFinite(p.feeRate) || p.feeRate < 0 || p.feeRate > 0.1) return false;
  if (p.rewardApr !== undefined && !isFiniteNonNegative(p.rewardApr)) return false;
  if (p.aprReported !== undefined && !isFiniteNonNegative(p.aprReported)) return false;
  if (p.volatility30d !== undefined && !isFiniteNonNegative(p.volatility30d)) return false;
  if (!isNonEmptyString(p.observedAt, 64) || !isIsoTimestamp(p.observedAt)) return false;
  if (Date.parse(p.observedAt) > Date.now() + 60_000) return false;
  if (!isNonEmptyString(p.source, 512) || !isHttpsUrl(p.source)) return false;
  return ["stonfi", "dedust", "tonco", "unknown"].includes(String(p.dex));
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
      return send(res, 200, { ok: true, mode: "paper", executionEnabled: false, timestamp: new Date().toISOString() });
    }
    if (req.method === "GET" && url.pathname === "/api/dashboard") {
      return send(res, 200, {
        mode: "paper", executionEnabled: false,
        poolsTracked: snapshots.size,
        assessments: [...decisions.values()],
        openPaperPositions: await ledger.listOpen(),
        dataFreshness: "unknown-until-provider-ingestion-is-configured",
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
      const body = await readJson(req);
      if (!isSnapshot(body)) return send(res, 400, { error: "Invalid pool snapshot schema or untrusted source metadata" });
      if (!snapshots.has(body.poolId) && snapshots.size >= MAX_SNAPSHOTS) {
        return send(res, 429, { error: "Snapshot capacity reached; retention/DB storage must be configured" });
      }
      const assessment = assessPool(body);
      snapshots.set(body.poolId, body);
      decisions.set(body.poolId, assessment);
      return send(res, 202, { accepted: true, assessment });
    }
    return send(res, 404, { error: "Not found" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal error";
    return send(res, message === "Payload too large" ? 413 : 400, { error: message });
  }
});
server.listen(port, () => {
  console.log(`TON Liquidity AI API listening on :${port} (paper mode; execution disabled)`);
});
