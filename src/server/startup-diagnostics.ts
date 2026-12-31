export type StartupFailureCode =
  | "database_url_required"
  | "persistence_factory_missing"
  | "persistence_schema_incompatible"
  | "persistence_health_probe_failed"
  | "http_listener_failed"
  | "startup_failed";

/** Convert untrusted startup exceptions into stable, secret-free diagnostic codes. */
export function startupFailureCode(error: unknown): StartupFailureCode {
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("Production requires DATABASE_URL")) return "database_url_required";
  if (message.startsWith("A PostgreSQL pool factory is required")) return "persistence_factory_missing";
  if (message.startsWith("PostgreSQL persistence schema is incompatible")) return "persistence_schema_incompatible";
  if (message.startsWith("PostgreSQL health probe")) return "persistence_health_probe_failed";
  if (message === "HTTP listener startup failed") return "http_listener_failed";
  return "startup_failed";
}
