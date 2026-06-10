/**
 * Bounded request-body readers for REST route handlers. Next.js App Router
 * route handlers have NO framework body-size limit (`serverActions.bodySizeLimit`
 * covers server actions only), so a bare `request.json()` / `request.formData()`
 * buffers however many bytes the caller sends before any validation runs.
 * These helpers reject on the declared `Content-Length` up front and, for
 * chunked bodies, stream-read with a hard byte ceiling — so the most a caller
 * can make the server buffer is the route's own limit.
 */

export class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`request body exceeds the ${maxBytes}-byte limit`);
    this.name = "PayloadTooLargeError";
  }
}

async function readBodyBounded(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }
  const body = request.body;
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.length;
      if (total > maxBytes) throw new PayloadTooLargeError(maxBytes);
      chunks.push(value);
    }
  } finally {
    // releaseLock, not cancel(): cancelling races undici's producer (it may
    // still enqueue → async ERR_INVALID_STATE). The unconsumed remainder is
    // torn down with the request, exactly like any body-less rejection.
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export type BoundedBodyResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 413; error: string };

/** `request.json()` with a byte ceiling. 413 over the limit, 400 on bad JSON. */
export async function readJsonBounded(
  request: Request,
  maxBytes: number,
): Promise<BoundedBodyResult<unknown>> {
  let bytes: Uint8Array;
  try {
    bytes = await readBodyBounded(request, maxBytes);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) return { ok: false, status: 413, error: err.message };
    throw err;
  }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, status: 400, error: "malformed JSON body" };
  }
}

/** `request.formData()` with a byte ceiling. 413 over, 400 on bad multipart. */
export async function readFormDataBounded(
  request: Request,
  maxBytes: number,
): Promise<BoundedBodyResult<FormData>> {
  let bytes: Uint8Array;
  try {
    bytes = await readBodyBounded(request, maxBytes);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) return { ok: false, status: 413, error: err.message };
    throw err;
  }
  try {
    // Re-wrap the buffered bytes so the platform multipart parser does the
    // boundary work — only now against a body we know is bounded.
    const bounded = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      // TS's BodyInit doesn't accept the generic Uint8Array<ArrayBufferLike>;
      // hand it the underlying ArrayBuffer slice instead.
      body: bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer,
    });
    return { ok: true, value: await bounded.formData() };
  } catch {
    return { ok: false, status: 400, error: "malformed multipart body" };
  }
}
