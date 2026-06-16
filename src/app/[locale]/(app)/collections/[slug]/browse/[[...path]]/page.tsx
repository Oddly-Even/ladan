import { Fragment } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { eq } from "drizzle-orm";
import { ExternalLink, FileText, Folder, FolderTree } from "lucide-react";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import {
  buildBrowseIndex,
  browseHref,
  curatedDcatPath,
  listDirectory,
  resolveFile,
  type BrowseFile,
  type BrowseFolder,
} from "@/lib/sources/page-tree";
import { rewriteOkfLinksToHref } from "@/lib/curated/links";
import {
  getBrowseDocument,
  listBrowseDocsForHost,
  listBrowseHostsForCollection,
} from "@/lib/sources/page-browse";
import { isDcatMetadata, type DcatDatasetMetadata } from "@/lib/dcat/consumer/types";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Markdown } from "@/components/ui/markdown";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Link } from "@/i18n/navigation";

export const dynamic = "force-dynamic";

// Listing rows rendered per directory before the truncation notice kicks in.
const MAX_ENTRIES = 500;

type Translator = Awaited<ReturnType<typeof getTranslations<"Collections.browser">>>;
type Formatter = Awaited<ReturnType<typeof getFormatter>>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Collections.browser");
  return { title: t("metaTitle") };
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Kind label key; DCAT datasets are stored as `feed_entry` but deserve their own label. */
function kindKey(kind: string, provider: string | null): string {
  return provider === "dcat" ? "dcat_dataset" : kind;
}

export default async function BrowsePage({
  params,
}: {
  params: Promise<{ slug: string; path?: string[] }>;
}) {
  const { slug, path: rawPath = [] } = await params;
  // Catch-all params arrive percent-encoded; fs paths are decoded segments.
  const path = rawPath.map(decodeSegment);
  const [t, format, locale] = await Promise.all([
    getTranslations("Collections.browser"),
    getFormatter(),
    getLocale(),
  ]);

  const [c] = await db
    .select({ id: collection.id, slug: collection.slug, name: collection.name })
    .from(collection)
    .where(eq(collection.slug, slug))
    .limit(1);
  if (!c) notFound();

  let body: React.ReactNode;
  if (path.length === 0) {
    const hosts = await listBrowseHostsForCollection(c.id);
    body =
      hosts.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              icon={<FolderTree className="size-5" strokeWidth={1.5} />}
              title={t("empty.title")}
              description={t("empty.description")}
            />
          </CardContent>
        </Card>
      ) : (
        <ListingTable
          slug={c.slug}
          dirPath={[]}
          folders={hosts.map((h) => ({ type: "folder", name: h.host, itemCount: h.docCount }))}
          files={[]}
          t={t}
          format={format}
        />
      );
  } else {
    const docs = await listBrowseDocsForHost(c.id, path[0]!);
    const index = buildBrowseIndex(docs);
    const fileDoc = resolveFile(index, path);
    if (fileDoc) {
      const doc = await getBrowseDocument(c.id, fileDoc.id);
      if (!doc) notFound();
      // Curated internal links are stored as bundle-root `/{conceptId}.md`,
      // meaningless outside the editor — rewrite them to the target's browse URL.
      const resolveCuratedHref =
        fileDoc.kind === "curated"
          ? (conceptId: string) =>
              `/${locale}${browseHref(c.slug, curatedDcatPath(path[1]!, conceptId))}`
          : undefined;
      body = (
        <FileView
          doc={doc}
          kind={fileDoc.kind}
          fileName={path[path.length - 1]!}
          resolveCuratedHref={resolveCuratedHref}
          t={t}
          format={format}
        />
      );
    } else {
      const listing = listDirectory(index, path);
      if (!listing) notFound();
      body = (
        <ListingTable
          slug={c.slug}
          dirPath={path}
          folders={listing.folders}
          files={listing.files}
          t={t}
          format={format}
        />
      );
    }
  }

  return (
    <div>
      <PageHeader
        backHref={`/collections/${c.slug}`}
        backLabel={c.name}
        title={t("title", { name: c.name })}
      />
      <Breadcrumb className="mb-4">
        <BreadcrumbList>
          <BreadcrumbItem>
            {path.length === 0 ? (
              <BreadcrumbPage>{t("breadcrumbRoot")}</BreadcrumbPage>
            ) : (
              <BreadcrumbLink render={<Link href={browseHref(c.slug, [])} />}>
                {t("breadcrumbRoot")}
              </BreadcrumbLink>
            )}
          </BreadcrumbItem>
          {path.map((segment, i) => (
            <Fragment key={i}>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                {i === path.length - 1 ? (
                  <BreadcrumbPage>{segment}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink render={<Link href={browseHref(c.slug, path.slice(0, i + 1))} />}>
                    {segment}
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      {body}
    </div>
  );
}

function ListingTable({
  slug,
  dirPath,
  folders,
  files,
  t,
  format,
}: {
  slug: string;
  dirPath: string[];
  folders: BrowseFolder[];
  files: BrowseFile[];
  t: Translator;
  format: Formatter;
}) {
  const total = folders.length + files.length;
  const entries = [...folders, ...files].slice(0, MAX_ENTRIES);
  return (
    <div className="grid gap-2">
      <div className="border-border-subtle bg-card ring-foreground/5 overflow-hidden rounded-lg border ring-1">
        <Table className="table-fixed">
          <colgroup>
            <col />
            <col className="w-28" />
            <col className="w-36" />
            <col className="w-44" />
          </colgroup>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                {t("columns.name")}
              </TableHead>
              <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                {t("columns.type")}
              </TableHead>
              <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                {t("columns.modified")}
              </TableHead>
              <TableHead className="text-muted-foreground pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                {t("columns.fetched")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((entry) =>
              entry.type === "folder" ? (
                <TableRow key={`d:${entry.name}`}>
                  <TableCell className="px-4">
                    <Link
                      href={browseHref(slug, [...dirPath, entry.name])}
                      className="hover:text-brand inline-flex max-w-full items-center gap-2 font-medium transition-colors"
                    >
                      <Folder
                        className="text-muted-foreground size-4 shrink-0"
                        strokeWidth={1.5}
                        aria-hidden
                      />
                      <span className="truncate">{entry.name}/</span>
                    </Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-xs">
                    {t("itemCount", { count: entry.itemCount })}
                  </TableCell>
                  <TableCell />
                  <TableCell />
                </TableRow>
              ) : (
                <TableRow key={`f:${entry.name}`}>
                  <TableCell className="px-4">
                    <Link
                      href={browseHref(slug, [...dirPath, entry.name])}
                      className="hover:text-brand inline-flex max-w-full items-center gap-2 transition-colors"
                    >
                      <FileText
                        className="text-muted-foreground size-4 shrink-0"
                        strokeWidth={1.5}
                        aria-hidden
                      />
                      {/* DCAT entries display by title — their IRI-derived file
                          names carry fragments (`dcat#dataset.md`). */}
                      <span className="truncate">
                        {entry.doc.provider === "dcat" && entry.doc.title
                          ? entry.doc.title
                          : entry.name}
                      </span>
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge variant="soft">
                      {t(`kind.${kindKey(entry.doc.kind, entry.doc.provider)}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-right text-xs">
                    {entry.doc.modifiedAt
                      ? format.dateTime(entry.doc.modifiedAt, {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })
                      : null}
                  </TableCell>
                  <TableCell className="text-muted-foreground pr-4 text-right text-xs">
                    {entry.doc.fetchedAt
                      ? format.dateTime(entry.doc.fetchedAt, {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })
                      : null}
                  </TableCell>
                </TableRow>
              ),
            )}
          </TableBody>
        </Table>
      </div>
      {total > MAX_ENTRIES ? (
        <p className="text-muted-foreground text-xs">
          {t("truncated", { shown: MAX_ENTRIES, total })}
        </p>
      ) : null}
    </div>
  );
}

function FileView({
  doc,
  kind,
  fileName,
  resolveCuratedHref,
  t,
  format,
}: {
  doc: NonNullable<Awaited<ReturnType<typeof getBrowseDocument>>>;
  kind: BrowseFile["doc"]["kind"];
  fileName: string;
  resolveCuratedHref?: (conceptId: string) => string;
  t: Translator;
  format: Formatter;
}) {
  const candidateUrl = doc.uri ?? doc.externalId;
  // Curated (OKF) docs are keyed by concept id, not a URL — only link out when
  // there is a real http(s) target.
  const originalUrl = /^https?:\/\//i.test(candidateUrl) ? candidateUrl : null;
  const dcatMeta = isDcatMetadata(doc.metadata) ? doc.metadata : null;
  const body =
    resolveCuratedHref && doc.rawText
      ? rewriteOkfLinksToHref(doc.rawText, doc.externalId, resolveCuratedHref)
      : doc.rawText;
  return (
    <Card>
      <CardContent className="grid gap-4">
        <div className="grid gap-1.5">
          <h2 className="text-base font-medium tracking-[-0.01em]">{doc.title ?? fileName}</h2>
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <Badge variant="soft">{t(`kind.${kindKey(kind, dcatMeta ? "dcat" : null)}`)}</Badge>
            {doc.modifiedAt ? (
              <span>
                {t("modifiedAt")}{" "}
                {format.dateTime(doc.modifiedAt, {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })}
              </span>
            ) : null}
            {doc.fetchedAt ? (
              <span>
                {t("fetchedAt")}{" "}
                {format.dateTime(doc.fetchedAt, {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            ) : null}
            {originalUrl ? (
              <a
                href={originalUrl}
                target="_blank"
                rel="noreferrer"
                className="text-brand inline-flex items-center gap-1 underline-offset-2 hover:underline"
              >
                {t("openOriginal")}
                <ExternalLink className="size-3" aria-hidden />
              </a>
            ) : null}
          </div>
        </div>
        {dcatMeta ? <DcatMetadataPanel meta={dcatMeta} t={t} /> : null}
        <Markdown>{body}</Markdown>
      </CardContent>
    </Card>
  );
}

function MetaRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_minmax(0,1fr)] gap-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function MetaLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-brand break-all underline-offset-2 hover:underline"
    >
      {href}
    </a>
  );
}

/**
 * The structured DCAT projection stored in `source_document.metadata` for a
 * harvested dataset: the operator-relevant facts as a definition list plus the
 * pretty-printed JSON (minus the bulky `entityNt` N-Triples blob).
 */
function DcatMetadataPanel({ meta, t }: { meta: DcatDatasetMetadata; t: Translator }) {
  const apiDocs = [
    ...new Set([
      ...(meta.endpointDescription ? [meta.endpointDescription] : []),
      ...meta.conformsTo,
    ]),
  ];
  const { entityNt: _entityNt, ...printable } = meta;
  return (
    <section className="border-border-subtle grid gap-3 rounded-lg border p-4">
      <h3 className="text-sm font-medium">{t("dcat.heading")}</h3>
      <dl className="grid gap-1.5">
        {meta.publisher ? <MetaRow label={t("dcat.publisher")}>{meta.publisher}</MetaRow> : null}
        {meta.keywords.length > 0 ? (
          <MetaRow label={t("dcat.keywords")}>{meta.keywords.join(", ")}</MetaRow>
        ) : null}
        {meta.themes.length > 0 ? (
          <MetaRow label={t("dcat.themes")}>
            {meta.themes.map((iri) => iri.split("/").pop()).join(", ")}
          </MetaRow>
        ) : null}
        {meta.endpointUrl ? (
          <MetaRow label={t("dcat.apiRoot")}>
            <MetaLink href={meta.endpointUrl} />
          </MetaRow>
        ) : null}
        {apiDocs.length > 0 ? (
          <MetaRow label={t("dcat.apiDocs")}>
            <div className="grid gap-0.5">
              {apiDocs.map((href) => (
                <MetaLink key={href} href={href} />
              ))}
            </div>
          </MetaRow>
        ) : null}
        {meta.landingPage ? (
          <MetaRow label={t("dcat.landingPage")}>
            <MetaLink href={meta.landingPage} />
          </MetaRow>
        ) : null}
        {meta.distributions.length > 0 ? (
          <MetaRow label={t("dcat.distributions")}>
            <div className="grid gap-1.5">
              {meta.distributions.map((d) => {
                const url = d.downloadUrl ?? d.accessUrl ?? d.endpointUrl;
                return (
                  <div key={d.iri} className="min-w-0">
                    <span>{d.title ?? d.iri}</span>
                    {d.mediaType ? (
                      <span className="text-muted-foreground font-mono text-xs">
                        {" "}
                        {d.mediaType}
                      </span>
                    ) : null}
                    {url ? (
                      <div>
                        <MetaLink href={url} />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </MetaRow>
        ) : null}
      </dl>
      <Accordion>
        <AccordionItem value="raw" className="border-b-0">
          <AccordionTrigger className="py-1 text-xs">{t("dcat.raw")}</AccordionTrigger>
          <AccordionContent>
            <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed">
              {JSON.stringify(printable, null, 2)}
            </pre>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </section>
  );
}
