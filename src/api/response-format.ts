/** A response arrived, so the retry loop must stop. */
export class UnsupportedResponseError extends Error {
  override name = "UnsupportedResponseError";
}

/** Never feed advertised binary downloads into text decoding or retry a format error. */
export async function readResponseData(response: Response): Promise<unknown> {
  if (response.body === null || response.headers.get("content-length") === "0") return null;
  const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (type?.startsWith("text/") || type === "application/xml" || type?.endsWith("+xml")) {
    return response.text();
  }
  // Accept JSON even when a server omits the header, or returns a vendor +json type.
  const expectJson = !type || type === "application/json" || type.endsWith("+json");
  if (expectJson) {
    const text = await response.text();
    if (!text.trim()) return null;
    try {
      return JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  } else {
    await response.body.cancel().catch(() => {});
  }
  const reason = expectJson ? "The response was not valid JSON." : "Expected JSON or text.";
  const message = `Unsupported response format (HTTP ${response.status}, ${type || "missing Content-Type"}). ` +
    `${reason} Use Procore for binary downloads.`;
  // Preserve the HTTP error category and retry notice for non-success statuses.
  if (!response.ok) return message;
  throw new UnsupportedResponseError(message);
}
