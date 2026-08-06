/**
 * The public token in `/mcp/runtime/{channelRef}`.
 *
 * Deliberately NOT `service_channel.id`. The runtime URL is handed to an
 * external integration and pasted into its configuration, so it must leak no
 * internal identifier, survive being re-pointed, and stay short enough to read
 * back over a support call.
 *
 * 12 random bytes (96 bits) rendered base64url: 16 characters, no padding, no
 * `+` or `/` to escape. Unguessable, but it is NOT a credential on its own — a
 * caller still has to present the channel's grant (or a JWT with the channel
 * URL as audience). See docs/runtime-endpoint.md.
 */
import { randomBytes } from "node:crypto";

/** Character length every minted ref has. Matches the migration's hex backfill. */
export const CHANNEL_REF_LENGTH = 16;

export function mintChannelRef(): string {
  return randomBytes(12).toString("base64url");
}

/**
 * Cheap shape gate before the DB lookup, so a junk path segment never reaches a
 * query. Accepts the base64url alphabet and the migration's hex backfill alike.
 */
export function isValidChannelRef(value: string): boolean {
  return /^[A-Za-z0-9_-]{8,64}$/.test(value);
}
