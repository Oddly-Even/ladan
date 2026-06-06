/**
 * Cloudflare Turnstile verification for a public completion endpoint's session
 * mint. Pure helper — the per-endpoint secret + expected hostname are passed in
 * (stored encrypted on the endpoint row), so there is no env coupling. When an
 * endpoint has no secret configured the route skips this entirely.
 */
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export async function verifyTurnstile(
  secret: string,
  token: string | undefined,
  ip: string | undefined,
  expectedHostname: string | null,
): Promise<boolean> {
  if (!token) return false;
  const form = new URLSearchParams({ secret, response: token });
  if (ip) form.set("remoteip", ip);
  try {
    const res = await fetch(SITEVERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
    });
    const data = (await res.json().catch(() => null)) as {
      success?: boolean;
      hostname?: string;
    } | null;
    if (data?.success !== true) return false;
    // Reject a token solved on another site that shares this sitekey.
    if (expectedHostname && data.hostname !== expectedHostname) return false;
    return true;
  } catch {
    return false;
  }
}
