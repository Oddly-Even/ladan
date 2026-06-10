/**
 * Cloudflare Turnstile for a public completion endpoint's session mint. The
 * widget keys are deployment-wide env (TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY);
 * each endpoint only opts in via its `turnstile_enabled` flag. Which hostnames
 * may solve the widget is governed by the widget's domain allowlist in the
 * Cloudflare dashboard.
 */
import { loadConfig } from "@/lib/config";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileConfig = { sitekey: string; secret: string };

/** The deployment's widget keys, or `null` when Turnstile is not configured. */
export function turnstileConfig(): TurnstileConfig | null {
  const cfg = loadConfig();
  return cfg.TURNSTILE_SITE_KEY && cfg.TURNSTILE_SECRET_KEY
    ? { sitekey: cfg.TURNSTILE_SITE_KEY, secret: cfg.TURNSTILE_SECRET_KEY }
    : null;
}

export async function verifyTurnstile(
  secret: string,
  token: string | undefined,
  ip: string | undefined,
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
    } | null;
    return data?.success === true;
  } catch {
    return false;
  }
}
