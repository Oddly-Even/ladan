import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { authzFromSession } from "@/lib/auth/authz";
import { getSession } from "@/lib/auth/session";
import { loadCreators } from "@/lib/audit/creators";
import {
  getCuratedDocCommand,
  listCuratedDocsCommand,
  loadCuratedSourceCommand,
} from "@/lib/commands/curated";
import { loadCollectionById } from "@/lib/providers/collections";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import { CuratedWorkspace } from "../_components/curated-workspace";
import { mapServicesByCollectionIds } from "@/lib/services/relations";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;
type Search = Promise<{ doc?: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const [t, source] = await Promise.all([
    getTranslations("Curated"),
    loadCuratedSourceCommand(await authzFromSession(), id),
  ]);
  return { title: source ? source.name : t("notFound") };
}

export default async function CuratedSourcePage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Search;
}) {
  const { id } = await params;
  const { doc: docParam } = await searchParams;
  const authz = await authzFromSession();
  const source = await loadCuratedSourceCommand(authz, id);
  if (!source) notFound();
  const [docs, collection, helper, creators, session, servicesByCollection] = await Promise.all([
    listCuratedDocsCommand(authz, id),
    loadCollectionById(source.collectionId),
    loadDefaultHelperCompletionModel(),
    loadCreators("data_source", [id]),
    getSession(),
    mapServicesByCollectionIds([source.collectionId]),
  ]);
  const createdBy = creators.get(id) ?? null;

  // Deep link (?doc=<conceptId>): load that doc server-side so it is preselected
  // without a client-side mount fetch.
  const loaded = docParam ? await getCuratedDocCommand(authz, id, docParam) : null;

  return (
    <div data-fullbleed className="h-full">
      <CuratedWorkspace
        sourceId={id}
        sourceName={source.name}
        collectionName={collection?.name ?? null}
        collectionSlug={collection?.slug ?? ""}
        authorityTier={source.authorityTier}
        sensitivity={source.sensitivity}
        createdAt={new Date(source.createdAt).toISOString()}
        createdBy={createdBy}
        createdByIsSelf={
          !!createdBy && createdBy.kind === "operator" && createdBy.ref === session?.userId
        }
        helperAvailable={helper !== null}
        services={servicesByCollection.get(source.collectionId) ?? []}
        initialDocs={docs.map((d) => ({
          conceptId: d.conceptId,
          title: d.title,
          status: d.status,
          updatedAt: d.updatedAt.toISOString(),
          type: d.type,
          tags: d.tags,
        }))}
        initialDoc={
          loaded
            ? {
                conceptId: loaded.doc.conceptId,
                title: loaded.doc.title,
                frontmatter: loaded.doc.frontmatter,
                body: loaded.doc.body,
                brokenLinks: loaded.brokenLinks,
              }
            : null
        }
      />
    </div>
  );
}
