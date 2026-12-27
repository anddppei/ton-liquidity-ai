import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PoolSnapshot } from "./domain/types.js";
import { assessPool } from "./engine/decision.js";
import { MemoryPaperLedger } from "./paper/ledger.js";

const port = Number(process.env.PORT ?? 8787);
const ledger = new MemoryPaperLedger();
const snapshots = new Map<string, PoolSnapshot>();
const decisions = new Map<string, ReturnType<typeof assessPool>>();

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}
async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    if (Buffer.concat(chunks).length > 256_000) throw new Error("Payload too large");
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function isSnapshot(v: unknown): v is PoolSnapshot {
  if (!v || typeof v !== "object") return false;
  const p = v as Record<string, unknown>;
  return typeof p.poolId === "string" && typeof p.token0 === "string" && typeof p.token1 === "string"
    && typeof p.tvlUsd === "number" && typeof p.volume24hUsd === "number"
    && typeof p.feeRate === "number" && typeof p.observedAt === "string"
    && typeof p.source === "string" && ["stonfi", "dedust", "tonco", "unknown"].includes(String(p.dex));
}
const server = createServer(async (req, res) => {
  try {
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
      if (expected && req.headers.authorization !== `Bearer ${expected}`) return send(res, 401, { error: "Unauthorized" });
      const body = await readJson(req);
      if (!isSnapshot(body)) return send(res, 400, { error: "Invalid pool snapshot schema" });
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
