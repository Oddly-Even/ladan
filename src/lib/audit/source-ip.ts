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
 * Client IP from the proxy-appended forwarded headers, trust-anchored by
 * `TRUSTED_PROXY_HOPS` (N): each trusted proxy appends exactly one entry to
 * `X-Forwarded-For`, so the real client is the Nth entry from the RIGHT.
 * Everything left of that point arrived from the wire and is attacker-
 * controlled — taking the leftmost entry (the naive reading) would let any
 * caller spoof the IP that feeds `ipAllowCidrs` policy gates, per-IP rate
 * limits, and audit rows. With `TRUSTED_PROXY_HOPS=0` (no proxy) forwarded
 * headers are ignored entirely and the IP is unknown. `X-Real-IP` is honored
 * only when set by a trusted proxy (hops ≥ 1) and XFF is absent.
 */
export function clientIpFromRequest(request: Request): string | undefined {
  const hops = loadConfig().TRUSTED_PROXY_HOPS;
  if (hops < 1) return undefined;
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const entries = xff
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
    // Fewer entries than trusted hops ⇒ the chain is shorter than configured
    // (e.g. a direct hit on a misconfigured port) — treat as unknown rather
    // than trusting a client-supplied value.
    const candidate = entries[entries.length - hops];
    return candidate || undefined;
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
