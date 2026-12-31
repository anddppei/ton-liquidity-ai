import { useEffect, useState } from "react";
import { TonConnectButton, useTonAddress } from "@tonconnect/ui-react";

type PoolCurve = "constant_product" | "stable_swap" | "weighted_stable_swap" | "weighted_constant_product" | "concentrated" | "unknown";
type Assessment = {
  poolId: string;
  poolCurve: PoolCurve;
  aprBeforeIlEstimate: number;
  netAprEstimate: number | null;
  feeAprEstimate: number;
  rewardApr: number;
  impermanentLossEstimate: number | null;
  ilEstimateStatus: "unavailable" | "estimated";
  riskScore: number;
  confidence: "low" | "medium" | "high";
  warnings: string[];
  signal: "ENTER" | "HOLD" | "EXIT" | "NO_ACTION";
  rationale: string[];
};
type Dashboard = {
  mode: "paper";
  executionEnabled: false;
  poolsTracked: number;
  assessments: Assessment[];
  openPaperPositions: Array<{ id: string; poolId: string; entryValueUsd: number; currentValueUsd: number }>;
  dataFreshness: { status: "no_data" | "fresh" | "stale" | "mixed"; tracked: number; fresh: number; stale: number; newestObservedAt: string | null; oldestObservedAt: string | null };
};

const POOL_CURVES = new Set<PoolCurve>(["constant_product", "stable_swap", "weighted_stable_swap", "weighted_constant_product", "concentrated", "unknown"]);
const SIGNALS = new Set(["ENTER", "HOLD", "EXIT", "NO_ACTION"]);
const FRESHNESS = new Set(["no_data", "fresh", "stale", "mixed"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}
function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}
function isTimestampOrNull(value: unknown): value is string | null {
  if (value === null) return true;
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

/** Treat the API as an untrusted runtime boundary; malformed fields must not reach React rendering. */
function isDashboardResponse(value: unknown): value is Dashboard {
  if (!isRecord(value) || value.mode !== "paper" || value.executionEnabled !== false
    || !isNonNegativeSafeInteger(value.poolsTracked) || value.poolsTracked > 2_000
    || !Array.isArray(value.assessments) || value.assessments.length > 2_000
    || !Array.isArray(value.openPaperPositions) || value.openPaperPositions.length > 2_000
    || !isRecord(value.dataFreshness)) return false;

  const poolIds = new Set<string>();
  for (const item of value.assessments) {
    if (!isRecord(item) || typeof item.poolId !== "string" || item.poolId.length === 0 || poolIds.has(item.poolId)
      || typeof item.poolCurve !== "string" || !POOL_CURVES.has(item.poolCurve as PoolCurve)
      || item.poolId.length > 256
      || !isFiniteNumber(item.aprBeforeIlEstimate) || !isNullableFiniteNumber(item.netAprEstimate)
      || !isFiniteNumber(item.feeAprEstimate) || !isFiniteNumber(item.rewardApr)
      || !isNullableFiniteNumber(item.impermanentLossEstimate)
      || !["unavailable", "estimated"].includes(String(item.ilEstimateStatus))
      || !isFiniteNumber(item.riskScore) || item.riskScore < 0 || item.riskScore > 100
      || !["low", "medium", "high"].includes(String(item.confidence))
      || !isStringArray(item.warnings) || item.warnings.length > 100
      || item.warnings.some((warning) => warning.length > 1_000)
      || !SIGNALS.has(String(item.signal)) || !isStringArray(item.rationale)
      || item.rationale.length > 100 || item.rationale.some((reason) => reason.length > 1_000)) return false;
    poolIds.add(item.poolId);
  }
  if (value.assessments.length !== value.poolsTracked) return false;

  const positionIds = new Set<string>();
  for (const position of value.openPaperPositions) {
    if (!isRecord(position) || typeof position.id !== "string" || position.id.length === 0
      || position.id.length > 256 || positionIds.has(position.id)
      || typeof position.poolId !== "string" || position.poolId.length === 0 || position.poolId.length > 256
      || !isFiniteNumber(position.entryValueUsd) || position.entryValueUsd < 0 || position.entryValueUsd > 1e15
      || !isFiniteNumber(position.currentValueUsd) || position.currentValueUsd < 0 || position.currentValueUsd > 1e15) return false;
    positionIds.add(position.id);
  }

  const freshness = value.dataFreshness;
  if (!FRESHNESS.has(String(freshness.status)) || !isNonNegativeSafeInteger(freshness.tracked)
    || !isNonNegativeSafeInteger(freshness.fresh) || !isNonNegativeSafeInteger(freshness.stale)
    || freshness.fresh + freshness.stale !== freshness.tracked
    || freshness.tracked !== value.poolsTracked
    || !isTimestampOrNull(freshness.newestObservedAt) || !isTimestampOrNull(freshness.oldestObservedAt)) return false;
  if (freshness.tracked === 0) {
    return freshness.status === "no_data" && freshness.newestObservedAt === null && freshness.oldestObservedAt === null;
  }
  if (freshness.newestObservedAt === null || freshness.oldestObservedAt === null
    || Date.parse(freshness.oldestObservedAt) > Date.parse(freshness.newestObservedAt)) return false;
  if (freshness.status === "fresh") return freshness.fresh === freshness.tracked && freshness.stale === 0;
  if (freshness.status === "stale") return freshness.stale === freshness.tracked && freshness.fresh === 0;
  return freshness.status === "mixed" && freshness.fresh > 0 && freshness.stale > 0;
}

const API = import.meta.env.VITE_API_BASE_URL ?? "";

function fmt(value: number | null): string {
  return value !== null && Number.isFinite(value) ? `${value.toFixed(2)}%` : "—";
}
function shortId(value: string): string {
  return value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
}

export default function App() {
  const wallet = useTonAddress();
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    window.Telegram?.WebApp?.ready();
    window.Telegram?.WebApp?.expand();
    let active = true;
    let timer: number | undefined;
    let controller: AbortController | undefined;
    let failures = 0;
    const schedule = (delayMs: number) => {
      if (!active) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => { void load(); }, delayMs);
    };
    const load = async () => {
      if (!active || controller) return;
      const requestController = new AbortController();
      controller = requestController;
      const timeout = window.setTimeout(() => requestController.abort(), 8_000);
      try {
        const response = await fetch(`${API}/api/dashboard`, { cache: "no-store", signal: requestController.signal });
        if (!response.ok) throw new Error(`API HTTP ${response.status}`);
        const payload: unknown = await response.json();
        if (!isDashboardResponse(payload)) throw new Error("Invalid dashboard response");
        const data = payload;
        if (active) {
          setDashboard(data);
          setError("");
          failures = 0;
        }
      } catch (e) {
        if (active && !requestController.signal.aborted) {
          setError(e instanceof Error ? e.message : "API unavailable");
        } else if (active) {
          setError("API request timed out");
        }
        failures = Math.min(failures + 1, 4);
      } finally {
        window.clearTimeout(timeout);
        if (controller === requestController) controller = undefined;
        if (active) {
          setLoading(false);
          schedule(failures === 0 ? 30_000 : Math.min(5_000 * (2 ** (failures - 1)), 60_000));
        }
      }
    };
    void load();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
      controller?.abort();
    };
  }, []);

  return (
    <main className="shell">
      <header className="topbar">
        <div><div className="eyebrow">TON NETWORK · LIQUIDITY RESEARCH</div><h1>Liquidity AI</h1></div>
        <TonConnectButton />
      </header>

      <section className="safety">
        <span className="dot" />
        <div><strong>PAPER MODE</strong><p>Реальные транзакции отключены. Агент только анализирует данные и ведёт виртуальные позиции.</p></div>
      </section>

      <section className="metrics">
        <article className="metric"><span>Пулы в анализе</span><strong>{dashboard?.poolsTracked ?? "—"}</strong></article>
        <article className="metric"><span>Открытые Paper LP</span><strong>{dashboard?.openPaperPositions?.length ?? "—"}</strong></article>
        <article className="metric"><span>Кошелёк</span><strong className="wallet">{wallet ? shortId(wallet) : "Не подключён"}</strong></article>
      </section>

      <section className="panel">
        <div className="panel-head"><div><div className="eyebrow">DATA QUALITY</div><h2>Свежесть данных</h2></div><span className="tag">{dashboard?.dataFreshness.status ?? "—"}</span></div>
        <div className="pool-stats">
          <div><span>Свежие (до 5 мин)</span><b>{dashboard?.dataFreshness.fresh ?? "—"}</b></div>
          <div><span>Устаревшие</span><b>{dashboard?.dataFreshness.stale ?? "—"}</b></div>
          <div><span>Всего</span><b>{dashboard?.dataFreshness.tracked ?? "—"}</b></div>
        </div>
        <p className="muted">Последнее наблюдение: {dashboard?.dataFreshness.newestObservedAt ? new Date(dashboard.dataFreshness.newestObservedAt).toLocaleString() : "нет данных"}. Свежесть пересчитывается при каждом запросе.</p>
      </section>

      <section className="panel">
        <div className="panel-head"><div><div className="eyebrow">POOL INTELLIGENCE</div><h2>Оценка пулов</h2></div><span className="tag">RESEARCH</span></div>
        {loading && <p className="muted">Загрузка данных…</p>}
        {error && <p className="notice">API пока недоступен: {error}. Подключите backend и источники DEX.</p>}
        {!loading && !error && dashboard?.assessments.length === 0 && (
          <div className="empty"><strong>Пока нет проверенных данных</strong><p>Агент не подставляет демонстрационные APR и не генерирует сигналы без подтверждённых снимков пулов.</p></div>
        )}
        {dashboard?.assessments.map((item) => (
          <article className="pool" key={item.poolId}>
            <div className="pool-head"><strong>{shortId(item.poolId)}</strong><span className={`signal ${item.signal.toLowerCase()}`}>{item.signal}</span></div>
            <p className="muted">Модель пула: {item.poolCurve.replaceAll("_", " ")}</p>
            <div className="pool-stats">
              <div><span>APR до IL</span><b>{fmt(item.aprBeforeIlEstimate)}</b></div>
              <div><span>Net APR</span><b>{fmt(item.netAprEstimate)}</b></div>
              <div><span>Риск</span><b>{item.riskScore}/100</b></div>
            </div>
            <p className="muted">{item.rationale.join(" · ")}</p>
            <p className="warning">IL: {item.ilEstimateStatus === "unavailable" ? "не рассчитан — вход запрещён" : fmt(item.impermanentLossEstimate)}</p>
            {item.warnings.length > 0 && <p className="warning">{item.warnings.join(" · ")}</p>}
          </article>
        ))}
      </section>

      <footer>* APR до IL — предварительная исследовательская оценка, не прогноз доходности. Коннект кошелька пока используется только для отображения публичного адреса; proof-верификация не реализована.</footer>
    </main>
  );
}
