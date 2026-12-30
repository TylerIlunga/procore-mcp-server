/** Bad request arguments or a local policy rejection, before any HTTP request. */
export const LOCAL_VALIDATION_ERROR = "LocalValidationError";

export function localValidationError(message: string): Error {
  const err = new Error(message);
  err.name = LOCAL_VALIDATION_ERROR;
  return err;
}
