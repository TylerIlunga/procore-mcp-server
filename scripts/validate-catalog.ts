import { readFileSync, existsSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { isCalendarDay, lifecycleStatus, utcDay } from "../src/catalog/lifecycle.js";
import type { CatalogEntry } from "../src/catalog/types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const DATA_DIR = join(ROOT, "data");

function main() {
  console.log("Validating catalog...");

  // Load catalog
  const catalogPath = join(DATA_DIR, "catalog.json");
  if (!existsSync(catalogPath)) {
    console.error("ERROR: catalog.json not found. Run npm run generate first.");
    process.exit(1);
  }

  const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as CatalogEntry[];

  // Load categories
  const categoriesPath = join(DATA_DIR, "categories.json");
  if (!existsSync(categoriesPath)) {
    console.error("ERROR: categories.json not found.");
    process.exit(1);
  }

  const categories = JSON.parse(readFileSync(categoriesPath, "utf8"));

  let errors = 0;

  // Check each catalog entry has a detail file
  const operationIds = new Set<string>();
  for (const entry of catalog) {
    if (operationIds.has(entry.operationId)) {
      console.error(`DUPLICATE operationId: ${entry.operationId}`);
      errors++;
    }
    operationIds.add(entry.operationId);
    for (const date of [entry.deprecatedAt, entry.sunset]) {
      if (date !== undefined && !isCalendarDay(date)) {
        console.error(`Invalid lifecycle date for ${entry.operationId}: ${date}`);
        errors++;
      }
    }
    if (entry.deprecatedAt && entry.sunset && entry.sunset < entry.deprecatedAt) {
      console.error(`Sunset precedes deprecation for ${entry.operationId}`);
      errors++;
    }

    const detailPath = join(
      DATA_DIR,
      "endpoint-details",
      `${entry.operationId}.json`
    );
    if (!existsSync(detailPath)) {
      console.error(`MISSING detail file: ${entry.operationId}.json`);
      errors++;
    }

    // Validate required fields
    if (!entry.method) {
      console.error(`MISSING method for: ${entry.operationId}`);
      errors++;
    }
    if (!entry.path) {
      console.error(`MISSING path for: ${entry.operationId}`);
      errors++;
    }
    if (!entry.category) {
      console.error(`MISSING category for: ${entry.operationId}`);
      errors++;
    }
  }

  // No orphaned detail files: every file must belong to a live catalog entry,
  // or a removed endpoint keeps serving a stale schema.
  const liveIds = new Set(catalog.map((e: { operationId: string }) => `${e.operationId}.json`));
  for (const file of readdirSync(join(DATA_DIR, "endpoint-details"))) {
    if (file.endsWith(".json") && !liveIds.has(file)) {
      console.error(`ORPHANED detail file (endpoint no longer in catalog): ${file}`);
      errors++;
    }
  }

  // Verify counts match
  if (catalog.length !== categories.totalEndpoints) {
    console.error(
      `COUNT MISMATCH: catalog has ${catalog.length} entries, categories says ${categories.totalEndpoints}`
    );
    errors++;
  }

  if (errors > 0) {
    console.error(`\nValidation FAILED with ${errors} errors`);
    process.exit(1);
  }

  console.log(`Validation passed: ${catalog.length} endpoints, ${operationIds.size} unique operationIds`);
  console.log(`Categories: ${Object.keys(categories.categories).length}`);
  const today = utcDay();
  const past = catalog.filter((entry) => lifecycleStatus(entry, today) === "past-sunset");
  console.log(`As of ${today}, ${past.length} operations are past their recorded sunset. See npm run catalog:report.`);
}

main();
