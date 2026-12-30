import { searchEndpoints } from "../../catalog/service.js";
import { lifecycleNote } from "../lifecycle-note.js";
import { requestFormatWarning } from "../../api/request-formats.js";

export async function handleSearchEndpoints(args: {
  query: string;
}): Promise<string> {
  const results = searchEndpoints(args.query);

  if (results.length === 0) {
    return `No endpoints found matching "${args.query}". Try different search terms or use procore_discover_categories to browse.`;
  }

  const lines: string[] = [
    `Found ${results.length} endpoints matching "${args.query}":\n`,
  ];

  for (const e of results) {
    lines.push(
      `- **${e.method}** \`${e.path}\` — ${e.summary}`
    );
    lines.push(
      `  Category: ${e.category} / ${e.module} | operationId: \`${e.operationId}\``
    );
    if (e.deprecated) lines.push(`  ${lifecycleNote(e)}`);
    const warning = requestFormatWarning(e.method, e.path, e.contentType);
    if (warning) lines.push(`  ${warning}`);
  }

  lines.push(
    "\nPass an operationId as operation_id to procore_get_endpoint_details for parameters."
  );

  return lines.join("\n");
}
