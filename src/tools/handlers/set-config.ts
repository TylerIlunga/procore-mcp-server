import { setRuntimeConfig, getRuntimeConfig } from "../../api/client.js";
import { isPositiveId } from "../../api/request-context.js";

export async function handleSetConfig(args: {
  key: string;
  value: string;
}): Promise<string> {
  const allowedKeys = ["company_id", "project_id"];

  if (!allowedKeys.includes(args.key)) {
    return `Invalid config key: "${args.key}". Allowed keys: ${allowedKeys.join(", ")}`;
  }

  if (!isPositiveId(args.value)) {
    return `"${args.key}" must be a positive integer.`;
  }
  const numeric = Number(args.value);
  const value = Number.isSafeInteger(numeric) ? numeric : args.value;

  setRuntimeConfig(args.key, value);

  const config = getRuntimeConfig();
  return `Config updated: ${args.key} = ${value}\n\nCurrent config: ${JSON.stringify(config, null, 2)}`;
}
