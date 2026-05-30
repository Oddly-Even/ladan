/**
 * Caller-IP extraction for audit_log, with optional coarsening.
 *
 * `auditSourceIp(request)` is the single entry point the request handlers use:
 * it pulls the client IP from the proxy headers and, when `AUDIT_MASK_IP` is
 * set, coarsens it (IPv4 → `/24`, IPv6 → `/48`) so the stored value identifies
 * a network block rather than a household. Returns `undefined` when no IP can
 * be determined (e.g. internal calls) — the audit recorder then omits the
 * field from the hash chain entirely.
 */
import { loadConfig } from "@/lib/config";

/**
 * First hop of `X-Forwarded-For` (the original client; later hops are the
 * proxies). Falls back to `X-Real-IP`. Returns `undefined` when neither is
 * present or the value is empty.
 */
export function clientIpFromRequest(request: Request): string | undefined {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = request.headers.get("x-real-ip")?.trim();
  return real ? real : undefined;
}

/**
 * Coarsen an IP to its network block: IPv4 to `/24` (last octet zeroed),
 * IPv6 to `/48` (first three hextets kept, the rest zeroed). Unrecognized
 * shapes are returned unchanged — better to store a verbatim value than to
 * silently drop it.
 */
export function maskIp(ip: string): string {
  if (ip.includes(".") && !ip.includes(":")) {
    const octets = ip.split(".");
    if (octets.length === 4) return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
    return ip;
  }
  if (ip.includes(":")) {
    // Expand to at most the first three groups, then append the zeroed rest.
    const groups = ip.split(":");
    const kept = groups.slice(0, 3).join(":");
    return `${kept}::/48`;
  }
  return ip;
}

/**
 * The value to store on `audit_log.source_ip`: the client IP, `/24`|`/48`-masked
 * when `AUDIT_MASK_IP` is set, or `undefined` when no IP is available.
 */
export function auditSourceIp(request: Request): string | undefined {
  const ip = clientIpFromRequest(request);
  if (!ip) return undefined;
  return loadConfig().AUDIT_MASK_IP ? maskIp(ip) : ip;
}
