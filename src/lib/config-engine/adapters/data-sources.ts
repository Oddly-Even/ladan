/**
 * Push data-source adapter. Natural key = `(collection slug, source slug)`. Only
 * **push** sources are config-managed — `web` sources mirror a crawl source and
 * `manual_upload` is runtime file state, so the list is filtered to push. `slug`
 * is the stable identity; `name` is the only mutable field. The create/rename/
 * delete commands operate by (collection, slug), and create/update re-load the
 * deployment-wide overview list to return the full TActual (with doc counts).
 */
import {
  createPushSourceCommand,
  deletePushSourceCommand,
  renamePushSourceCommand,
} from "@/lib/commands/sources";
import { listAllDataSources, type DataSourceOverviewItem } from "@/lib/data-sources/data-sources";
import type { ResourceAdapter } from "../resource-adapter";
import type { SpecDataSource } from "../spec";

type TActual = DataSourceOverviewItem;

async function reload(collection: string, slug: string): Promise<TActual> {
  const all = await listAllDataSources();
  const row = all.find(
    (d) => d.kind === "push" && d.collectionSlug === collection && d.slug === slug,
  );
  if (!row) throw new Error(`push data source ${collection}/${slug} not found after write`);
  return row;
}

export const dataSourcesAdapter: ResourceAdapter<SpecDataSource, TActual> = {
  type: "dataSources",
  label: "data source",

  specKey: (s) => `${s.collection}/${s.slug}`,
  actualKey: (a) => `${a.collectionSlug}/${a.slug}`,

  // No global "list data sources" command exists — read the service directly,
  // filtered to push (the only config-managed kind). RBAC is the engine's gate.
  list: async () => (await listAllDataSources()).filter((d) => d.kind === "push" && d.slug),

  refs: (s) => [{ type: "collections" as const, key: s.collection }],

  fromDb: (a) => ({ collection: a.collectionSlug, slug: a.slug as string, name: a.name }),

  diff: (s, a) => (s.name !== a.name ? ["name"] : []),

  create: async (authz, s) => {
    await createPushSourceCommand(authz, s.collection, {
      kind: "push",
      name: s.name,
      slug: s.slug,
    });
    return reload(s.collection, s.slug);
  },

  update: async (authz, s) => {
    await renamePushSourceCommand(authz, s.collection, s.slug, s.name);
    return reload(s.collection, s.slug);
  },

  delete: async (authz, a) => {
    if (a.slug) await deletePushSourceCommand(authz, a.collectionSlug, a.slug);
  },
};
