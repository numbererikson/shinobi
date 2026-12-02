import type { Context, MiddlewareHandler } from 'hono';

/**
 * Caps the body of a request on routes anyone can reach.
 *
 * A request that states its length is judged by that number. One that does
 * not (chunked transfer: what a tunnel or reverse proxy makes of a POST
 * without a body, such as the sign-out form or the service worker's receipt)
 * is read here, counting, and handed on as a request with a known length.
 *
 * Hono's own body-limit middleware does that second step with
 * `new Request(c.req.raw, …)`. With the Node adapter's `overrideGlobalObjects:
 * false` (which this server needs, see server-globals.test.ts) `c.req.raw` is
 * the adapter's own object, the built-in constructor refuses it, and every
 * such request ended in a 500. The request below is built from the address
 * and the headers instead, so it does not depend on what `c.req.raw` is.
 */
export function limitBody(maxBytes: number): MiddlewareHandler {
  const tooLarge = (c: Context): Response => c.json({ ok: false, error: `request body is larger than ${maxBytes} bytes` }, 413);

  return async (c, next) => {
    const raw = c.req.raw;
    if (raw.method === 'GET' || raw.method === 'HEAD' || !raw.body) return next();

    const declared = raw.headers.get('content-length');
    if (declared !== null && !raw.headers.has('transfer-encoding')) {
      const length = Number(declared);
      return Number.isFinite(length) && length <= maxBytes ? next() : tooLarge(c);
    }

    const reader = raw.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return tooLarge(c);
      }
      chunks.push(value);
    }
    const body = Buffer.concat(chunks);
    const headers = new Headers(raw.headers);
    headers.delete('transfer-encoding');
    headers.set('content-length', String(body.byteLength));
    c.req.raw = new Request(raw.url, { method: raw.method, headers, body: body.byteLength > 0 ? body : null });
    return next();
  };
}
