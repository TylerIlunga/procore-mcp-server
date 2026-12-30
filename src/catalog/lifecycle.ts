import { loadCatalog } from "./repository.js";
import type { CatalogEntry, EndpointLifecycle } from "./types.js";

export function utcDay(): string {
  return new Date().toISOString().slice(0, 10);
}

export function isCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Dates in the bundled catalog are ISO calendar days. A sunset is not proof of removal. */
export function lifecycleStatus(entry: EndpointLifecycle, asOf = utcDay()) {
  if (!entry.deprecated) return "active";
  return entry.sunset && entry.sunset < asOf ? "past-sunset" : "deprecated";
}

const rank = { active: 0, deprecated: 1, "past-sunset": 2 };

export function compareLifecycle(a: EndpointLifecycle, b: EndpointLifecycle, asOf: string): number {
  return rank[lifecycleStatus(a, asOf)] - rank[lifecycleStatus(b, asOf)];
}

// Only suggest comparisons for the exact same method and path after the API
// version. A shared tag or summary is insufficient to identify a replacement.
type Route = Pick<CatalogEntry, "method" | "path">;
const versionPrefix = /^\/rest\/(v\d+\.\d+)\//;
const routeKey = (entry: Route) => entry.method + " " + entry.path.replace(versionPrefix, "/rest/");
let activeRoutes: Map<string, CatalogEntry[]> | undefined;

export function newerVersions(entry: Route): CatalogEntry[] {
  const version = entry.path.match(versionPrefix)?.[1];
  if (!version) return [];
  if (!activeRoutes) {
    activeRoutes = new Map();
    for (const candidate of loadCatalog()) {
      if (candidate.deprecated || !versionPrefix.test(candidate.path)) continue;
      const key = routeKey(candidate);
      if (!activeRoutes.has(key)) activeRoutes.set(key, []);
      activeRoutes.get(key)!.push(candidate);
    }
  }
  return (activeRoutes.get(routeKey(entry)) ?? []).filter(
    (candidate) => candidate.version.localeCompare(version, "en", { numeric: true }) > 0
  );
}
