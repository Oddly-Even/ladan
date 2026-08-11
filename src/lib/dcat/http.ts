/**
 * Shared resolver for the `/dcat/{slug}/…` routes: load the endpoint, gate on
 * the DCAT opt-in (`mcp_server.dcat`) + the template's files provider, run
 * the endpoint's own auth (`resolveMcpServerForRequest` — same `none` /
 * `api_key` / `oauth` model as `/mcp/{slug}`), and hand back everything a
 * route needs to render.
 */
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, dcatChange, instanceSettings, mcpServer } from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";
import { httpStatusForCode } from "@/lib/auth/oauth/types";
import { resolveMcpServerForRequest } from "@/lib/mcp/mcp-servers";
import { getSystemMount } from "@/lib/mcp/system-mounts";
import { getMcpTemplate } from "@/lib/mcp/templates/registry";
import { resolveServerParameterValues } from "@/lib/mcp/templates/materialize";
import type { McpTemplate } from "@/lib/mcp/templates/types";
import type { CatalogContext } from "./catalog";
import type { FeedChange } from "./feed/publish";
import type { EndpointFilesProvider } from "./files/types";
import { dcatRoot } from "./iris";

export type DcatRequestContext = {
  serverId: string;
  slug: string;
  filesProvider: EndpointFilesProvider;
  /** Resolved parameter values, collection params clamped to the key ceiling. */
  params: Record<string, unknown>;
  /** Collection ids the endpoint's params reference (post-clamp). */
  collectionIds: string[];
  ctx: CatalogContext;
};

export type DcatResolution =
  | { ok: true; dcat: DcatRequestContext }
  | { ok: false; response: Response };

function notFound(): Response {
  return Response.json({ error: "not_found" }, { status: 404 });
}

export function collectionParamKeys(template: McpTemplate): string[] {
  return Object.entries(template.parameters)
    .filter(([, decl]) => decl.type === "collection_list" || decl.type === "collection_single")
    .map(([key]) => key);
}

export async function resolveDcatRequest(slug: string, request: Request): Promise<DcatResolution> {
  // The management system mount has no `mcp_server` row — its DCAT config
  // lives on `instance_settings.management_dcat` (migration 0163) and its
  // files provider is the management template's. Same opt-in-before-auth gate.
  const mount = getSystemMount(slug);
  const server = mount
    ? await (async () => {
        const [settings] = await db
          .select({ dcat: instanceSettings.managementDcat })
          .from(instanceSettings)
          .limit(1);
        return {
          id: mount.surfaceId,
          slug: mount.slug,
          templateId: mount.slug,
          parameterValues: {} as Record<string, unknown>,
          dcat: settings?.dcat ?? null,
        };
      })()
    : (
        await db
          .select({
            id: mcpServer.id,
            slug: mcpServer.slug,
            templateId: mcpServer.templateId,
            parameterValues: mcpServer.parameterValues,
            dcat: mcpServer.dcat,
          })
          .from(mcpServer)
          .where(eq(mcpServer.slug, slug))
          .limit(1)
      )[0];
  // Opt-in gate before auth: a non-DCAT endpoint is indistinguishable from a
  // missing one, so the surface can't be probed.
  if (!server?.dcat) return { ok: false, response: notFound() };
  const template = getMcpTemplate(server.templateId);
  if (!template?.files) return { ok: false, response: notFound() };

  const resolved = await resolveMcpServerForRequest(slug, request);
  if (!resolved.ok) {
    const status = httpStatusForCode(resolved.code);
    const headers: Record<string, string> = status === 401 ? { "WWW-Authenticate": "Bearer" } : {};
    return {
      ok: false,
      response: Response.json({ error: resolved.code }, { status, headers }),
    };
  }

  const params = await resolveServerParameterValues(server);
  // An api_key grant's collection ceiling applies to the files surface the
  // same way it clamps retrieval tools.
  const ceiling = resolved.keyCeiling?.collectionIds ?? null;
  const collectionIds = new Set<string>();
  for (const key of collectionParamKeys(template)) {
    const value = params[key];
    if (Array.isArray(value)) {
      const clamped = value.filter(
        (v): v is string => typeof v === "string" && (ceiling === null || ceiling.includes(v)),
      );
      params[key] = clamped;
      for (const id of clamped) collectionIds.add(id);
    } else if (typeof value === "string" && value.length > 0) {
      if (ceiling !== null && !ceiling.includes(value)) {
        params[key] = "";
      } else {
        collectionIds.add(value);
      }
    }
  }

  const config = loadConfig();
  return {
    ok: true,
    dcat: {
      serverId: server.id,
      slug: server.slug,
      filesProvider: template.files,
      params,
      collectionIds: [...collectionIds],
      ctx: {
        root: dcatRoot(config.PUBLIC_BASE_URL, server.slug),
        baseUrl: config.PUBLIC_BASE_URL,
        config: server.dcat,
      },
    },
  };
}

/**
 * Load the endpoint's feed events: `dcat_change` rows for its collections,
 * paths prefixed with the collection slug so they match the files provider's
 * endpoint-relative paths.
 */
export async function loadFeedChanges(collectionIds: string[]): Promise<FeedChange[]> {
  if (collectionIds.length === 0) return [];
  const slugs = await db
    .select({ id: collection.id, slug: collection.slug })
    .from(collection)
    .where(inArray(collection.id, collectionIds));
  const slugById = new Map(slugs.map((c) => [c.id, c.slug]));
  const rows = await db
    .select({
      id: dcatChange.id,
      op: dcatChange.op,
      path: dcatChange.path,
      at: dcatChange.at,
      collectionId: dcatChange.collectionId,
    })
    .from(dcatChange)
    .where(inArray(dcatChange.collectionId, collectionIds));
  const changes: FeedChange[] = [];
  for (const row of rows) {
    const slug = slugById.get(row.collectionId);
    // Tombstones of a deleted collection: the slug is gone, so the dataset
    // IRI can't be reconstructed. Acceptable v1 gap (documented).
    if (!slug) continue;
    changes.push({ id: row.id, op: row.op, path: [slug, ...row.path], at: row.at });
  }
  return changes;
}

/** Shared 304 handling: ETag equality against If-None-Match. */
export function notModified(request: Request, etag: string): boolean {
  const inm = request.headers.get("if-none-match");
  return inm !== null && inm.split(",").some((v) => v.trim() === etag);
}
