/**
 * Reset the in-process bearer-auth cache between tests. Integration tests
 * TRUNCATE `api_key` with raw SQL in their own `beforeEach`, which bypasses
 * the service-function invalidation hooks (rotate/revoke/scope) — without
 * this, an entry cached by one test could outlive the rows it was derived
 * from. Tokens and key ids are random per mint, so a real collision is
 * unlikely; this keeps it impossible.
 */
import { beforeEach } from "vitest";
import { _resetApiKeyAuthCache } from "@/lib/auth/api-key-auth-cache";

beforeEach(() => {
  _resetApiKeyAuthCache();
});
