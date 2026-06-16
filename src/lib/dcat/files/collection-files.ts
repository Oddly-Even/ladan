/**
 * Files provider for collection-backed templates (knowledge, feeds,
 * open-eplatform): exposes each collection's ready documents (via the same
 * URL→path mapping the browse UI uses) and its collection-owned uploaded
 * files. Paths are rooted at the collection slug so multi-collection
 * endpoints stay collision-free:
 *
 *   <collection>/<host>/<page>.md          crawled/feed documents
 *   <collection>/files/<file name>         uploaded files (incl. dataset pulls)
 *
 * Every file carries its data source as `series` so the DCAT projection can
 * group per-source (one dcat:DatasetSeries per data_source).
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, dataSource, sourceDocument, uploadedFile } from "@/lib/db/schema";
import { curatedDcatPath, fsPathOf, type BrowseDocKind } from "@/lib/sources/page-tree";
import { s3Storage } from "@/lib/files/storage";
import type { EndpointFile, EndpointFileContent, EndpointFilesProvider } from "./types";

const PATH_SEP = "\x1f";

const BROWSE_KINDS = ["web_page", "e_service", "feed_entry", "file", "curated"] as const;

type FileRef =
  | { kind: "document"; id: string }
  | { kind: "uploaded_file"; id: string; storageKey: string; mimeType: string; sizeBytes: number };

type IndexEntry = { file: EndpointFile; ref: FileRef; fetchedAt: Date | null };

function collectionIdsFromParams(params: Record<string, unknown>, paramKeys: string[]): string[] {
  const ids = new Set<string>();
  for (const key of paramKeys) {
    const value = params[key];
    if (Array.isArray(value)) {
      for (const v of value) if (typeof v === "string") ids.add(v);
    } else if (typeof value === "string" && value.length > 0) {
      ids.add(value);
    }
  }
  return [...ids];
}

function docMediaType(kind: string, mimeType: string): string {
  // Web-ish kinds are stored as extracted text and served as markdown; the
  // `file` kind keeps the original mime (the bytes served are still the
  // extracted text — the original binary lives in the crawl cache only).
  return kind === "file" ? mimeType : "text/markdown";
}

async function buildIndex(
  params: Record<string, unknown>,
  paramKeys: string[],
): Promise<Map<string, IndexEntry>> {
  const collectionIds = collectionIdsFromParams(params, paramKeys);
  const index = new Map<string, IndexEntry>();
  if (collectionIds.length === 0) return index;

  const collections = await db
    .select({ id: collection.id, slug: collection.slug, name: collection.name })
    .from(collection)
    .where(inArray(collection.id, collectionIds));
  const collectionById = new Map(collections.map((c) => [c.id, c]));

  const sources = await db
    .select({
      id: dataSource.id,
      collectionId: dataSource.collectionId,
      name: dataSource.name,
      slug: dataSource.slug,
      kind: dataSource.kind,
    })
    .from(dataSource)
    .where(inArray(dataSource.collectionId, collectionIds));
  const sourceById = new Map(sources.map((s) => [s.id, s]));

  const seriesFor = (dataSourceId: string | null): EndpointFile["series"] => {
    const src = dataSourceId ? sourceById.get(dataSourceId) : undefined;
    if (!src) return undefined;
    const col = collectionById.get(src.collectionId);
    return {
      key: src.id,
      title: src.name,
      description: `Data source "${src.name}"${col ? ` in collection "${col.name}"` : ""}.`,
    };
  };

  const docs = await db
    .select({
      id: sourceDocument.id,
      collectionId: sourceDocument.collectionId,
      dataSourceId: sourceDocument.dataSourceId,
      externalId: sourceDocument.externalId,
      kind: sourceDocument.kind,
      title: sourceDocument.title,
      mimeType: sourceDocument.mimeType,
      metadata: sourceDocument.metadata,
      effectiveDate: sourceDocument.effectiveDate,
      publishedAt: sourceDocument.publishedAt,
      fetchedAt: sourceDocument.fetchedAt,
      contentHash: sql<string>`encode(${sourceDocument.contentHash}, 'hex')`,
    })
    .from(sourceDocument)
    .where(
      and(
        inArray(sourceDocument.collectionId, collectionIds),
        eq(sourceDocument.status, "ready"),
        inArray(sourceDocument.kind, [...BROWSE_KINDS]),
      ),
    );

  for (const doc of docs) {
    // Curated docs aren't http(s)-keyed, so `fsPathOf` can't map them — they get
    // a source-scoped `curated/<source-slug>/<concept>.md` path instead.
    const rel =
      doc.kind === "curated"
        ? (() => {
            const src = sourceById.get(doc.dataSourceId);
            return src ? curatedDcatPath(src.slug, doc.externalId) : null;
          })()
        : fsPathOf({ externalId: doc.externalId, kind: doc.kind as BrowseDocKind });
    if (!rel) continue;
    const slug = collectionById.get(doc.collectionId)?.slug;
    if (!slug) continue;
    const path = [slug, ...rel];
    const key = path.join(PATH_SEP);
    const existing = index.get(key);
    // Duplicate URLs (http/https, two data sources) collapse — freshest wins,
    // same rule as the browse UI's buildBrowseIndex.
    if (existing && (existing.fetchedAt?.getTime() ?? 0) >= (doc.fetchedAt?.getTime() ?? 0)) {
      continue;
    }
    const fmDescription =
      doc.kind === "curated" && typeof doc.metadata?.description === "string"
        ? doc.metadata.description
        : null;
    const title = doc.title?.trim() || doc.externalId;
    index.set(key, {
      fetchedAt: doc.fetchedAt,
      ref: { kind: "document", id: doc.id },
      file: {
        path,
        title,
        description: fmDescription ?? title,
        mediaType: docMediaType(doc.kind, doc.mimeType),
        issuedAt: doc.publishedAt,
        modifiedAt: doc.effectiveDate,
        contentHash: doc.contentHash ?? undefined,
        series: seriesFor(doc.dataSourceId),
      },
    });
  }

  const files = await db
    .select({
      id: uploadedFile.id,
      collectionId: uploadedFile.collectionId,
      dataSourceId: uploadedFile.dataSourceId,
      name: uploadedFile.name,
      mimeType: uploadedFile.mimeType,
      sizeBytes: uploadedFile.sizeBytes,
      storageKey: uploadedFile.storageKey,
      createdAt: uploadedFile.createdAt,
      processedAt: uploadedFile.processedAt,
      contentHash: sql<string>`encode(${uploadedFile.contentHash}, 'hex')`,
    })
    .from(uploadedFile)
    .where(
      and(
        inArray(uploadedFile.collectionId, collectionIds),
        isNotNull(uploadedFile.collectionId),
        eq(uploadedFile.status, "ready"),
      ),
    );

  for (const f of files) {
    const slug = f.collectionId ? collectionById.get(f.collectionId)?.slug : undefined;
    if (!slug) continue;
    let path = [slug, "files", f.name];
    if (index.has(path.join(PATH_SEP))) {
      // Same file name twice in one collection — disambiguate with the row id.
      path = [slug, "files", `${f.id.slice(0, 8)}-${f.name}`];
    }
    index.set(path.join(PATH_SEP), {
      fetchedAt: f.processedAt ?? f.createdAt,
      ref: {
        kind: "uploaded_file",
        id: f.id,
        storageKey: f.storageKey,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
      },
      file: {
        path,
        title: f.name,
        description: f.name,
        mediaType: f.mimeType,
        sizeBytes: f.sizeBytes,
        issuedAt: f.createdAt,
        modifiedAt: f.processedAt ?? f.createdAt,
        contentHash: f.contentHash ?? undefined,
        series: seriesFor(f.dataSourceId),
      },
    });
  }

  return index;
}

async function openDocument(id: string): Promise<EndpointFileContent | null> {
  const [row] = await db
    .select({
      kind: sourceDocument.kind,
      mimeType: sourceDocument.mimeType,
      // The masked variant is what every LLM/external read serves.
      text: sql<string>`COALESCE(${sourceDocument.maskedText}, ${sourceDocument.rawText})`,
    })
    .from(sourceDocument)
    .where(eq(sourceDocument.id, id))
    .limit(1);
  if (!row) return null;
  return { mediaType: docMediaType(row.kind, row.mimeType), body: row.text };
}

function nodeStreamToWeb(stream: NodeJS.ReadableStream): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      stream.on("data", (chunk: Buffer | string) => {
        controller.enqueue(typeof chunk === "string" ? Buffer.from(chunk) : new Uint8Array(chunk));
      });
      stream.on("end", () => controller.close());
      stream.on("error", (err) => controller.error(err));
    },
  });
}

/**
 * Build a files provider over the collections named by `paramKeys` —
 * `collection_list` and/or `collection_single` parameter keys of the
 * template (values arrive already resolved to collection ids).
 */
export function collectionFilesProvider(...paramKeys: string[]): EndpointFilesProvider {
  return {
    async list(params) {
      const index = await buildIndex(params, paramKeys);
      return [...index.values()]
        .map((e) => e.file)
        .sort((a, b) => a.path.join("/").localeCompare(b.path.join("/"), "sv"));
    },
    async open(params, path) {
      const index = await buildIndex(params, paramKeys);
      const entry = index.get(path.join(PATH_SEP));
      if (!entry) return null;
      if (entry.ref.kind === "document") return openDocument(entry.ref.id);
      const stream = await s3Storage().get(entry.ref.storageKey);
      return {
        mediaType: entry.ref.mimeType,
        body: nodeStreamToWeb(stream),
        sizeBytes: entry.ref.sizeBytes,
      };
    },
  };
}
