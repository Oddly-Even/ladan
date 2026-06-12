/**
 * Dev-only stub seeder for the push folder hierarchy UI. Creates (or reuses)
 * a push source on an existing collection and upserts documents with nested
 * SharePoint-style `path` chains so the Folders tree on /sources/push/[id]
 * has something to render. Skips the drain/embed step on purpose — most rows
 * are flipped straight to `ready` (one `failed`, one left `pending`) for
 * visual variety without provider calls.
 *
 *   docker exec ladan-dev bash -lc "cd /workspace && bun scripts/seed-push-folders.ts"
 */
import { eq, and } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { dataSource, sourceDocument } from "@/lib/db/schema";
import { ensurePushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { upsertPushDocumentRaw } from "@/lib/data-sources/documents";

const COLLECTION_SLUG = "push-api-test";

const stub = (title: string) =>
  `# ${title}\n\nDetta är ett stub-dokument för att demonstrera mappstrukturen i UI:t.\n`;

const docs: { externalId: string; title: string; path?: string[]; status?: string }[] = [
  { externalId: "sp-welcome", title: "Välkommen till intranätet" },
  { externalId: "sp-hr-pol-semester", title: "Semesterpolicy", path: ["HR", "Policyer"] },
  { externalId: "sp-hr-pol-distans", title: "Distansarbetespolicy", path: ["HR", "Policyer"] },
  {
    externalId: "sp-hr-pol-friskvard",
    title: "Friskvårdsbidrag",
    path: ["HR", "Policyer", "Förmåner"],
  },
  { externalId: "sp-hr-rek-intervju", title: "Intervjuguide", path: ["HR", "Rekrytering"] },
  {
    externalId: "sp-ek-faktura-rutin",
    title: "Leverantörsfakturor – rutin",
    path: ["Ekonomi", "Fakturering"],
  },
  {
    externalId: "sp-ek-budget-2026",
    title: "Budgetdirektiv 2026",
    path: ["Ekonomi", "Budget", "2026"],
  },
  { externalId: "sp-it-bestall-dator", title: "Beställa dator", path: ["IT"] },
  { externalId: "sp-it-sak-losenord", title: "Lösenordspolicy", path: ["IT", "Säkerhet"] },
  {
    externalId: "sp-it-sak-incident",
    title: "Incidentrutin",
    path: ["IT", "Säkerhet"],
    status: "failed",
  },
  {
    externalId: "sp-proj-web-styrgrupp",
    title: "Styrgruppsmöte 2026-05-12",
    path: ["Projekt", "Nya hemsidan", "Möten"],
  },
  {
    externalId: "sp-proj-web-krav",
    title: "Kravspecifikation v2",
    path: ["Projekt", "Nya hemsidan"],
    status: "pending",
  },
];

const source = await ensurePushDataSourceForCollection(COLLECTION_SLUG, {
  name: "SharePoint demo (stub)",
  slug: "sharepoint-demo-stub",
});

for (const doc of docs) {
  await upsertPushDocumentRaw(source.id, {
    externalId: doc.externalId,
    title: doc.title,
    path: doc.path,
    markdown: stub(doc.title),
    metadata: { seededBy: "seed-push-folders" },
  });
  // No drain worker pass here, so fake the terminal status for the UI.
  const status = doc.status ?? "ready";
  if (status === "pending") continue; // upsert already left it pending
  await db
    .update(sourceDocument)
    .set(
      status === "failed"
        ? { status: "failed", error: "Stub: simulerat indexeringsfel" }
        : { status: "ready" },
    )
    .where(
      and(
        eq(sourceDocument.dataSourceId, source.id),
        eq(sourceDocument.externalId, doc.externalId),
      ),
    );
}

const [src] = await db.select().from(dataSource).where(eq(dataSource.id, source.id));
console.log(`Seeded ${docs.length} stub documents into push source "${src?.name}" (${source.id})`);
console.log(`Open: /sources/push/${source.id}`);
process.exit(0);
