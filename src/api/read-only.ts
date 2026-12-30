import { localValidationError } from "./local-validation.js";

/** Environment policy only. The session defaults tool cannot change it. */
export function isReadOnly(): boolean {
  const value = process.env.PROCORE_READ_ONLY?.trim().toLowerCase();
  if (value === undefined || value === "false") return false;
  if (value === "true") return true;
  throw new Error("PROCORE_READ_ONLY must be true or false when set.");
}

/** OAuth has its own token transport. This guard applies to all project API calls. */
export function assertMethodAllowed(method: string): void {
  if (isReadOnly() && method.toUpperCase() !== "GET") {
    throw localValidationError("PROCORE_READ_ONLY is enabled. Only GET requests are allowed.");
  }
}
