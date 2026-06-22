import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { authzFromSession } from "@/lib/auth/authz";
import {
  getCuratedDocCommand,
  listCuratedDocsCommand,
  loadCuratedSourceCommand,
} from "@/lib/commands/curated";
import { loadCollectionById } from "@/lib/providers/collections";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import { CuratedWorkspace } from "../_components/curated-workspace";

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
  const [docs, collection, helper] = await Promise.all([
    listCuratedDocsCommand(authz, id),
    loadCollectionById(source.collectionId),
    loadDefaultHelperCompletionModel(),
  ]);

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
        helperAvailable={helper !== null}
        initialDocs={docs.map((d) => ({
          conceptId: d.conceptId,
          title: d.title,
          status: d.status,
          modifiedAt: d.modifiedAt ? d.modifiedAt.toISOString() : null,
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
