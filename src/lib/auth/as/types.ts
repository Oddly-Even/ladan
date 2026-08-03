/**
 * Typed errors for the embedded AS token endpoint. Codes are the RFC 6749
 * §5.2 token-endpoint error vocabulary — the route serializes them verbatim
 * as `{ error, error_description }`. Parallel to `OAuthVerificationError` on
 * the resource-server side (`src/lib/auth/oauth/types.ts`).
 */

export type TokenEndpointErrorCode =
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "unauthorized_client"
  | "unsupported_grant_type"
  | "invalid_scope";

export class IdJagValidationError extends Error {
  readonly code: TokenEndpointErrorCode;

  constructor(code: TokenEndpointErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "IdJagValidationError";
    this.code = code;
  }
}

/**
 * RFC 6749 §5.2: `invalid_client` MAY use 401 (and must when the client
 * attempted authentication); everything else is 400.
 */
export function httpStatusForTokenError(code: TokenEndpointErrorCode): 400 | 401 {
  return code === "invalid_client" ? 401 : 400;
}
