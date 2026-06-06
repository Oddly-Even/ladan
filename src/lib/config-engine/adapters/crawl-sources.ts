/**
 * Crawl-sources adapter. Natural key = url (immutable; a change is a delete +
 * recreate, not an update). TActual is the global list shape
 * (`CrawlSourceWithCollectionRefs`) so membership round-trips through the spec:
 * whole-site links (NULL `pathPrefix`) ↔ `collections` slug array, path-prefixed
 * links ↔ `subScopes`. The create/update commands return the bare
 * `CrawlSourcePublic` (no collections), so both re-load the global list by url to
 * return the full TActual. basic-auth is resolved from `httpAuth.passwordRef`
 * only when the user changes — it is never rotated on a same-user apply, and
 * export emits a PLACEHOLDER env ref, never the value.
 */
import {
  createSourceCommand,
  createOrphanSourceCommand,
  createSubScopeCommand,
  deleteSourceStandaloneCommand,
  linkSourceToCollectionsCommand,
  unlinkSourceCommand,
  updateSourceCommand,
} from "@/lib/commands/sources";
import {
  listAllCrawlSources,
  type CrawlSourceWithCollectionRefs,
} from "@/lib/sources/crawl-sources";
import { enqueueRun } from "@/lib/sources/crawl-runs";
import type { CrawlSourceCreate, CrawlSourceUpdate } from "@/lib/schemas/crawl-source";
import { stableEqual, type ResolveCtx, type ResourceAdapter } from "../resource-adapter";
import type { SpecCrawlSource } from "../spec";

type TActual = CrawlSourceWithCollectionRefs;

// A crawl source's membership is the set of collection_source links, each either
// whole-site (NULL pathPrefix) or a path-prefixed sub-scope. The PK is
// (collection, source), so a collection links to a source at most once — modeled
// as collection→(pathPrefix|null). The spec splits the same set into `collections`
// (the null-prefix slugs) and `subScopes` (the prefixed ones).
function desiredLinks(s: SpecCrawlSource): Map<string, string | null> {
  const m = new Map<string, string | null>();
  for (const slug of s.collections) m.set(slug, null);
  for (const ss of s.subScopes) m.set(ss.collection, ss.pathPrefix); // sub-scope wins a tie
  return m;
}

function actualLinks(a: TActual): Map<string, string | null> {
  return new Map(a.collections.map((c) => [c.slug, c.pathPrefix]));
}

// Stable comparison key for a link's desired/actual state.
const linkKey = (slug: string, pathPrefix: string | null): string => `${slug} ${pathPrefix ?? ""}`;
const linkKeys = (m: Map<string, string | null>): string[] =>
  [...m].map(([slug, prefix]) => linkKey(slug, prefix)).sort();

/** Map a spec entry to a `CrawlSourceCreate`, resolving basic-auth when present. */
function toCreateInput(s: SpecCrawlSource, ctx: ResolveCtx): CrawlSourceCreate {
  const { collections: _collections, httpAuth, ...rest } = s;
  return {
    ...rest,
    ...(httpAuth
      ? { httpAuth: { user: httpAuth.user, password: ctx.resolveSecret(httpAuth.passwordRef) } }
      : {}),
  };
}

async function reloadByUrl(url: string): Promise<TActual> {
  const all = await listAllCrawlSources();
  const row = all.find((s) => s.url === url);
  if (!row) throw new Error(`crawl source ${url} not found after write`);
  return row;
}

export const crawlSourcesAdapter: ResourceAdapter<SpecCrawlSource, TActual> = {
  type: "crawlSources",
  label: "crawl source",

  specKey: (s) => s.url,
  actualKey: (a) => a.url,

  // No global "list sources" command exists — read the service directly (RBAC is
  // applied by the engine's own gate). See risks.
  list: () => listAllCrawlSources(),

  refs: (s) =>
    [...desiredLinks(s).keys()].map((slug) => ({ type: "collections" as const, key: slug })),

  fromDb: (a) => ({
    url: a.url,
    crawlType: a.crawlType,
    depth: a.depth,
    crawlScope: a.crawlScope,
    refreshIntervalMinutes: a.refreshIntervalMinutes,
    indexLinkedFiles: a.indexLinkedFiles,
    excludeUrlPatterns: a.excludeUrlPatterns,
    maxRequestsPerMinute: a.maxRequestsPerMinute,
    requestDelaySeconds: a.requestDelaySeconds,
    ...(a.httpAuthUser
      ? {
          httpAuth: {
            user: a.httpAuthUser,
            passwordRef: {
              from: "env" as const,
              var: `${a.url.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}_HTTP_PASSWORD`,
            },
          },
        }
      : {}),
    collections: a.collections.filter((c) => c.pathPrefix === null).map((c) => c.slug),
    subScopes: a.collections
      .filter((c) => c.pathPrefix !== null)
      .map((c) => ({ collection: c.slug, pathPrefix: c.pathPrefix as string })),
  }),

  diff: (s, a) => {
    const changed: string[] = [];
    if (s.crawlType !== a.crawlType) changed.push("crawlType");
    if (s.depth !== a.depth) changed.push("depth");
    if ((s.crawlScope ?? a.crawlScope) !== a.crawlScope) changed.push("crawlScope");
    if ((s.refreshIntervalMinutes ?? a.refreshIntervalMinutes) !== a.refreshIntervalMinutes) {
      changed.push("refreshIntervalMinutes");
    }
    if ((s.indexLinkedFiles ?? a.indexLinkedFiles) !== a.indexLinkedFiles) {
      changed.push("indexLinkedFiles");
    }
    if (!stableEqual(s.excludeUrlPatterns ?? a.excludeUrlPatterns, a.excludeUrlPatterns)) {
      changed.push("excludeUrlPatterns");
    }
    if ((s.maxRequestsPerMinute ?? a.maxRequestsPerMinute) !== a.maxRequestsPerMinute) {
      changed.push("maxRequestsPerMinute");
    }
    if ((s.requestDelaySeconds ?? a.requestDelaySeconds) !== a.requestDelaySeconds) {
      changed.push("requestDelaySeconds");
    }
    if ((s.httpAuth?.user ?? null) !== a.httpAuthUser) changed.push("httpAuth");
    // One membership axis: compare desired vs actual (slug, pathPrefix) links.
    if (!stableEqual(linkKeys(desiredLinks(s)), linkKeys(actualLinks(a))))
      changed.push("collections");
    return changed;
  },

  create: async (authz, s, ctx) => {
    const input = toCreateInput(s, ctx);
    const desired = desiredLinks(s);
    // Anchor the create on a whole-site link when there is one (so the source is
    // born linked); a sub-scope needs the parent to exist first, so a sub-scope-
    // only source is created orphaned, then its prefixed links are added.
    const anchor = [...desired].find(([, prefix]) => prefix === null)?.[0];
    // create*SourceCommand canonicalize the URL (apex→www redirect probe), so
    // reload by the canonical URL they return — `s.url` may be pre-canonical.
    const created =
      anchor !== undefined
        ? await createSourceCommand(authz, anchor, input)
        : await createOrphanSourceCommand(authz, input);
    const wholeSiteRest = [...desired]
      .filter(([slug, prefix]) => prefix === null && slug !== anchor)
      .map(([slug]) => slug);
    if (wholeSiteRest.length > 0) {
      await linkSourceToCollectionsCommand(authz, created.id, wholeSiteRest);
    }
    for (const [slug, prefix] of desired) {
      if (prefix !== null) {
        await createSubScopeCommand(authz, slug, {
          parentCrawlSourceId: created.id,
          pathPrefix: prefix,
        });
      }
    }
    const row = await reloadByUrl(created.url);
    // Run-on-create: enqueue an immediate crawl (self-audits crawl.run.start;
    // returns null on an already-active run, so it's safe to ignore).
    if (s.runOnCreate && row.collections.length > 0) await enqueueRun(row.id);
    return row;
  },

  update: async (authz, s, a, ctx) => {
    const patch: CrawlSourceUpdate = {
      crawlType: s.crawlType,
      depth: s.depth,
      ...(s.crawlScope !== undefined ? { crawlScope: s.crawlScope } : {}),
      ...(s.refreshIntervalMinutes !== undefined
        ? { refreshIntervalMinutes: s.refreshIntervalMinutes }
        : {}),
      ...(s.indexLinkedFiles !== undefined ? { indexLinkedFiles: s.indexLinkedFiles } : {}),
      ...(s.excludeUrlPatterns !== undefined ? { excludeUrlPatterns: s.excludeUrlPatterns } : {}),
      ...(s.maxRequestsPerMinute !== undefined
        ? { maxRequestsPerMinute: s.maxRequestsPerMinute }
        : {}),
      ...(s.requestDelaySeconds !== undefined
        ? { requestDelaySeconds: s.requestDelaySeconds }
        : {}),
    };
    // httpAuth: absent ⇒ keep; null ⇒ clear; new user ⇒ set (resolve); same user ⇒ keep (no rotate).
    if (s.httpAuth === null) patch.httpAuth = null;
    else if (s.httpAuth && s.httpAuth.user !== a.httpAuthUser) {
      patch.httpAuth = {
        user: s.httpAuth.user,
        password: ctx.resolveSecret(s.httpAuth.passwordRef),
      };
    }

    // updateSourceCommand needs a collection slug the source is already linked to.
    const anchorSlug = a.collections[0]?.slug;
    if (anchorSlug) await updateSourceCommand(authz, anchorSlug, a.id, patch);

    // Reconcile membership per collection. A collection links at most once, so a
    // whole-site⇄sub-scope flip or a changed prefix is an unlink + relink. Edge:
    // flipping a source's *sole* membership transiently drops to zero links,
    // which `unlinkSource` treats as "delete the source" — `reloadByUrl` then
    // throws and the promote fails loudly (no silent corruption). Multi-membership
    // flips and plain add/remove are unaffected.
    const desired = desiredLinks(s);
    const have = actualLinks(a);
    const addLink = async (slug: string, prefix: string | null) => {
      if (prefix === null) await linkSourceToCollectionsCommand(authz, a.id, [slug]);
      else
        await createSubScopeCommand(authz, slug, { parentCrawlSourceId: a.id, pathPrefix: prefix });
    };
    for (const [slug, prefix] of desired) {
      if (!have.has(slug)) {
        await addLink(slug, prefix);
      } else if (have.get(slug)! !== prefix) {
        await unlinkSourceCommand(authz, slug, a.id);
        await addLink(slug, prefix);
      }
    }
    for (const [slug] of have) {
      if (!desired.has(slug)) await unlinkSourceCommand(authz, slug, a.id);
    }

    return reloadByUrl(s.url);
  },

  delete: async (authz, a) => {
    // deleteCrawlSource refuses while links remain (returns { kind: "still-linked" });
    // the engine surfaces that verbatim. We don't auto-unlink — a prune that would
    // orphan content in other collections should be explicit, not silent.
    await deleteSourceStandaloneCommand(authz, a.id);
  },
};
