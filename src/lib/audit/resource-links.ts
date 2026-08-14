/**
 * Map an audit row's target / actor to an in-app resource link, so the event
 * detail can deep-link to whatever the action touched.
 *
 * Two identifier shapes:
 *   - id-routed pages take the `targetId` verbatim (`crawl_source`,
 *     `data_source`, `user`).
 *   - slug-routed pages (`mcp_server`, `collection`) need the slug resolved
 *     from the id by the caller and passed in as `slug`.
 *
 * Provider models / credentials have no per-row page, so they link to the
 * `/providers` list; types with no operator page at all (`source_document`,
 * `staged_file`, a `crawl_run`, …) return null and render as plain text.
 *
 * Returns app-relative paths — the caller wraps them in the locale-aware
 * `Link` from `@/i18n/navigation`.
 */
export function auditTargetHref(
  targetType: string | null,
  targetId: string | null,
  slug: string | null,
): string | null {
  if (!targetType || !targetId) return null;
  switch (targetType) {
    case "mcp_server":
      // The configured-endpoint generation is deleted — historical rows stay
      // readable but unlinked.
      return null;
    case "collection":
      return slug ? `/collections/${slug}` : null;
    case "crawl_source":
      return `/crawls/${targetId}`;
    case "data_source":
      return `/sources/${targetId}`;
    case "user":
      return `/users/${targetId}`;
    case "api_key":
      // Grants have no page of their own; the matrix is the access overview.
      return "/services/matrix";
    case "provider_credential":
    case "completion_model":
    case "embedding_model":
    case "rerank_model":
      return "/providers";
    default:
      return null;
  }
}

/** Link to the actor's own resource page where one exists. */
export function auditActorHref(actorKind: string, actorRef: string | null): string | null {
  if (!actorRef) return null;
  if (actorKind === "operator") return `/users/${actorRef}`;
  if (actorKind === "api-key") return "/services/matrix";
  return null;
}
