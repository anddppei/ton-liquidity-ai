import type { IncomingMessage } from "node:http";

export const MAX_REQUEST_BODY_BYTES = 256_000;

export class RequestBodyError extends Error {
  constructor(message: string, readonly status: 400 | 413 | 415) {
    super(message);
    this.name = "RequestBodyError";
  }
}

export function isJsonMediaType(value: string | undefined): boolean {
  if (!value) return false;
  const mediaType = value.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === "application/json" || /^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(mediaType ?? "");
}

/** Read a bounded JSON request without accepting ambiguous media types or lossy UTF-8. */
export async function readJsonBody(
  req: Pick<IncomingMessage, "headers"> & AsyncIterable<Uint8Array>,
  maxBytes = MAX_REQUEST_BODY_BYTES,
): Promise<unknown> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError("maxBytes must be a positive safe integer");
  if (!isJsonMediaType(req.headers["content-type"])) {
    throw new RequestBodyError("Content-Type must be application/json", 415);
  }
  const declaredLength = req.headers["content-length"];
  if (declaredLength !== undefined) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 0) throw new RequestBodyError("Invalid Content-Length", 400);
    if (length > maxBytes) throw new RequestBodyError("Payload too large", 413);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new RequestBodyError("Payload too large", 413);
    chunks.push(buffer);
  }
  if (size === 0) throw new RequestBodyError("Request body is empty", 400);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    return JSON.parse(text) as unknown;
  } catch {
    throw new RequestBodyError("Request body must be valid UTF-8 JSON", 400);
  }
}
