import { lifecycleStatus, newerVersions, utcDay } from "../catalog/lifecycle.js";
import type { CatalogEntry } from "../catalog/types.js";

type Operation = Pick<CatalogEntry, "method" | "path" | "deprecated" | "deprecatedAt" | "sunset">;

/** Reflect the local snapshot without claiming that a dated route has been removed. */
export function lifecycleNote(entry: Operation, asOf = utcDay()): string {
  const status = lifecycleStatus(entry, asOf);
  if (status === "active") return "";
  const notice = entry.deprecatedAt ? `DEPRECATED since ${entry.deprecatedAt}.` : "DEPRECATED.";
  let sunset = "No sunset date recorded.";
  if (entry.sunset) {
    sunset = status === "past-sunset"
      ? `The recorded sunset date (${entry.sunset}) has passed. Verify availability before use.`
      : `Recorded sunset date ${entry.sunset}.`;
  }
  const alternatives = newerVersions(entry).map((e) => `${e.operationId} (${e.version})`);
  const guidance = alternatives.length
    ? `Compare parameters and responses with ${alternatives.join(", ")} before switching.`
    : "Check Procore's migration guidance.";
  return `${notice} ${sunset} ${guidance}`;
}
