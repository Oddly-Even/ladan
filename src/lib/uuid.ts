/**
 * Browser-safe random UUID. `crypto.randomUUID()` is defined only in secure
 * contexts (HTTPS or `localhost`), so on a plain-HTTP origin (a LAN IP, an
 * internal hostname) it is `undefined` and calling it throws. `getRandomValues`
 * has no secure-context requirement, so fall back to assembling an RFC 4122 v4
 * UUID from it. Server code (Node global `crypto`) always takes the fast path.
 */
export function randomUUID(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40; // version 4
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // variant 10
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}
