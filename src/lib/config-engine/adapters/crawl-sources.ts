/**
 * Crawl-sources adapter. Natural key = url (immutable; a change is a delete +
 * recreate, not an update). TActual is the global list shape
 * (`CrawlSourceWithCollectionRefs`) so membership round-trips through the spec's
 * `collections` slug array. The create/update commands return the bare
 * `CrawlSourcePublic` (no collections), so both re-load the global list by url to
 * return the full TActual. basic-auth is resolved from `httpAuth.passwordRef`
 * only when the user changes — it is never rotated on a same-user apply, and
 * export emits a PLACEHOLDER env ref, never the value.
 */
import {
  createSourceCommand,
  createOrphanSourceCommand,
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

const slugSet = (s: SpecCrawlSource): Set<string> => new Set(s.collections);
const actualSlugs = (a: TActual): Set<string> => new Set(a.collections.map((c) => c.slug));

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

  refs: (s) => s.collections.map((slug) => ({ type: "collections" as const, key: slug })),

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
    collections: a.collections.map((c) => c.slug),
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
    if (!stableEqual([...slugSet(s)].sort(), [...actualSlugs(a)].sort()))
      changed.push("collections");
    return changed;
  },

  create: async (authz, s, ctx) => {
    const input = toCreateInput(s, ctx);
    const [first, ...rest] = s.collections;
    // create*SourceCommand canonicalize the URL (apex→www redirect probe), so
    // reload by the canonical URL they return — `s.url` may be pre-canonical.
    const created =
      first !== undefined
        ? await createSourceCommand(authz, first, input)
        : await createOrphanSourceCommand(authz, input);
    if (first !== undefined && rest.length > 0) {
      await linkSourceToCollectionsCommand(authz, created.id, rest);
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

    const want = slugSet(s);
    const have = actualSlugs(a);
    const toLink = [...want].filter((slug) => !have.has(slug));
    const toUnlink = [...have].filter((slug) => !want.has(slug));
    if (toLink.length > 0) await linkSourceToCollectionsCommand(authz, a.id, toLink);
    for (const slug of toUnlink) await unlinkSourceCommand(authz, slug, a.id);

    return reloadByUrl(s.url);
  },

  delete: async (authz, a) => {
    // deleteCrawlSource refuses while links remain (returns { kind: "still-linked" });
    // the engine surfaces that verbatim. We don't auto-unlink — a prune that would
    // orphan content in other collections should be explicit, not silent.
    await deleteSourceStandaloneCommand(authz, a.id);
  },

  isExternallyManaged: () => false,
};
