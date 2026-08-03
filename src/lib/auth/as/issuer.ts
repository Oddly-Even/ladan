/**
 * Issuer identity of Ladan's embedded authorization server (the ID-JAG token
 * endpoint). Kept in its own module so both the AS routes and the
 * resource-server verifier (`src/lib/auth/oauth/discovery.ts` local-issuer
 * short-circuit) can import it without pulling in key material or DB access.
 */
import { loadConfig } from "@/lib/config";

/**
 * The AS issuer identifier — `AS_ISSUER` when set, otherwise
 * `PUBLIC_BASE_URL`, always with trailing slashes trimmed. Byte-for-byte this
 * value is: the `iss` claim on minted access tokens, the required `aud` of
 * inbound ID-JAG assertions, and the `issuer` field of the RFC 8414 metadata
 * at `/.well-known/oauth-authorization-server`.
 */
export function asIssuer(): string {
  const config = loadConfig();
  return (config.AS_ISSUER ?? config.PUBLIC_BASE_URL).replace(/\/+$/, "");
}
