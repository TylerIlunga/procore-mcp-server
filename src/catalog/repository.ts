import { readFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import type { CatalogEntry, CategoryIndex, EndpointDetail } from "./types.js";

// Tests load src/catalog/*.ts directly. The compiled server lives in dist/src/catalog/.
const relativeData = import.meta.url.endsWith(".ts") ? "../../data/" : "../../../data/";
const DATA_DIR = fileURLToPath(new URL(relativeData, import.meta.url));

let catalogCache: CatalogEntry[] | null = null;
let categoriesCache: CategoryIndex | null = null;

export function loadCatalog(): CatalogEntry[] {
  if (catalogCache) return catalogCache;
  const raw = readFileSync(join(DATA_DIR, "catalog.json"), "utf8");
  catalogCache = JSON.parse(raw) as CatalogEntry[];
  return catalogCache;
}

export function loadCategories(): CategoryIndex {
  if (categoriesCache) return categoriesCache;
  const raw = readFileSync(join(DATA_DIR, "categories.json"), "utf8");
  categoriesCache = JSON.parse(raw) as CategoryIndex;
  return categoriesCache;
}

export function loadEndpointDetail(
  operationId: string
): EndpointDetail | null {
  if (!findByOperationId(operationId)) return null;
  try {
    const raw = readFileSync(
      join(DATA_DIR, "endpoint-details", `${operationId}.json`),
      "utf8"
    );
    return JSON.parse(raw) as EndpointDetail;
  } catch {
    return null;
  }
}

export function findByOperationId(
  operationId: string
): CatalogEntry | undefined {
  const catalog = loadCatalog();
  return catalog.find((e) => e.operationId === operationId);
}
