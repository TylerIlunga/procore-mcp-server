/** Dated Markdown report from the committed snapshot. Never contacts Procore. */
import { readFileSync } from "node:fs";
import { isRequestUnsupported, requestFormatWarning } from "../src/api/request-formats.js";
import { isCalendarDay, lifecycleStatus, newerVersions, utcDay } from "../src/catalog/lifecycle.js";
import { loadCatalog, loadCategories } from "../src/catalog/repository.js";
import type { CatalogEntry } from "../src/catalog/types.js";
import type { ToolManifestEntry } from "../src/tools/auto-register.js";
import { canRegisterEndpoint } from "../src/tools/endpoint-input.js";

const day = process.argv[2] ?? utcDay();
if (!isCalendarDay(day) || process.argv.length > 3) {
  console.error("Usage: npm run catalog:report -- [YYYY-MM-DD]");
  process.exit(1);
}
const catalog = loadCatalog();
const generated = loadCategories().generatedAt.slice(0, 10);
const manifest: ToolManifestEntry[] = JSON.parse(
  readFileSync(new URL("../data/tools-manifest.json", import.meta.url), "utf8")
);
const tools = manifest.filter(canRegisterEndpoint);
const registered = new Map(tools.map((e) => [e.operationId, e.toolName]));
const deprecated = catalog.filter((e) => e.deprecated);
const upcoming = deprecated.filter((e) => e.sunset && e.sunset >= day)
  .sort((a, b) => a.sunset!.localeCompare(b.sunset!) || a.operationId.localeCompare(b.operationId));
const blocked = catalog.filter((e) => isRequestUnsupported(e.method, e.path));
const caveats = catalog.filter((e) => requestFormatWarning(e.method, e.path, e.contentType));
const row = (label: string, entries: CatalogEntry[]) =>
  `| ${label} | ${entries.length} | ${entries.filter((e) => registered.has(e.operationId)).length} |`;

console.log([
  `# Procore catalog review for ${day} UTC`,
  "",
  `The local catalog was generated on ${generated}. Counts below describe the snapshot and the server's registration rules. They do not measure live availability or usage.`,
  "",
  "| Measure | Operations | Named tools in read/write mode |",
  "|---|---:|---:|",
  row("Total", catalog),
  row("GET", catalog.filter((e) => e.method === "GET")),
  row("Deprecated", deprecated),
  row("Past recorded sunset", deprecated.filter((e) => lifecycleStatus(e, day) === "past-sunset")),
  row("Sunset today or later", upcoming),
  row("Deprecated without a recorded sunset", deprecated.filter((e) => !e.sunset)),
  row("Deprecated with a newer version to compare", deprecated.filter((e) => newerVersions(e).length > 0)),
  row("Request format warnings", caveats),
  row("Unsupported request formats", blocked),
  "",
  `The manifest has ${manifest.length} entries. The server omits ${manifest.length - tools.length} named tools with unsupported requests or required inputs. Both tool modes also expose seven meta tools. Read-only mode restricts the named tools to the GET row.`,
  "",
  "## Upcoming sunsets",
  "",
  "Verify current dates and compare permissions, parameters and responses before migrating. A missing named tool can still appear in saved raw requests.",
  "",
  "| Recorded date | Method and path | Named tool | Newer versions to compare |",
  "|---|---|---|---|",
  ...upcoming.map((e) => {
    const versions = newerVersions(e).map((v) => v.version).join(", ");
    return `| ${e.sunset} | \`${e.method} ${e.path}\` | ${registered.get(e.operationId) ?? "—"} | ${versions || "—"} |`;
  }),
  "",
  "## Named tools omitted from registration",
  "",
  "| Tool in manifest | Reason |",
  "|---|---|",
  ...manifest.filter((e) => !registered.has(e.operationId)).map((e) => {
    const reason = requestFormatWarning(e.method, e.path, e.contentType) ?? "A required query object needs explicit encoding.";
    return `| \`${e.toolName}\` | ${reason} |`;
  }),
].join("\n"));
