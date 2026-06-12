/**
 * DCAT-AP Feeds producer — DRAFT implementation of the SEMIC living standard
 * (https://semiceu.github.io/LDES-DCAT-AP-feeds/). The spec is a living
 * standard; routes send `x-spec-status: dcat-ap-feeds-draft` and this module
 * keeps all spec-shaped code isolated so revisions stay contained.
 *
 * Per spec:
 *  - members are Activity Streams activities (as:Create / as:Update /
 *    as:Delete) with as:object = entity IRI and as:published = xsd:dateTime
 *  - the entity payload lives in a NAMED GRAPH whose IRI is the activity IRI
 *  - ldes:timestampPath as:published, ldes:versionOfPath as:object
 *  - retention: ldes:LatestVersionSubset amount 1 (only the latest activity
 *    per entity is served; deletes remain as tombstones)
 *  - serialization MUST be application/trig or application/ld+json (we serve
 *    TriG)
 *
 * Two member sources:
 *  - changelog mode (collection-backed endpoints): `dcat_change` rows are the
 *    events; create/update payloads are the entity's CURRENT description from
 *    the files provider (exactly LatestVersionSubset semantics).
 *  - synthetic mode (endpoints with no changelog, e.g. management): one
 *    hash-token as:Update member per current file. Members may lack a
 *    timestamp, which is legal under LatestVersionSubset — consumers process
 *    them by payload hash.
 */
import { createHash } from "node:crypto";
import { Writer, type Quad, type Quad_Object } from "n3";
import { namedNode, literal, quad } from "../rdf/hash";
import { NS } from "../rdf/namespaces";
import { datasetQuads, type CatalogContext } from "../catalog";
import { activityIri, datasetIri, feedPageUrl, feedStreamIri } from "../iris";
import type { EndpointFile } from "../files/types";

export const FEED_PAGE_SIZE = 100;
export const ACTIVITY_SHAPE =
  "https://semiceu.github.io/LDES-DCAT-AP-feeds/shape.ttl#ActivityShape";

const AS = NS.as;
const A = namedNode(NS.rdf + "type");
const XSD_DT = namedNode(NS.xsd + "dateTime");

const PATH_SEP = "\x1f";

export type FeedChange = {
  /** dcat_change.id — the activity token. */
  id: number;
  op: "create" | "update" | "delete";
  /** Endpoint-relative virtual path (collection slug already prefixed). */
  path: string[];
  at: Date;
};

const OP_TO_ACTIVITY: Record<FeedChange["op"], string> = {
  create: AS + "Create",
  update: AS + "Update",
  delete: AS + "Delete",
};

type Member = {
  activity: string;
  entity: string;
  type: string;
  published: Date | null;
  payload: Quad[] | null;
};

function intoGraph(quads: Quad[], graphIri: string): Quad[] {
  const g = namedNode(graphIri);
  return quads.map((q) => quad(q.subject, q.predicate, q.object as Quad_Object, g));
}

/**
 * Latest retained activity per entity IRI, chronological. A replaced upload
 * briefly leaves both a tombstone (old row) and a create (new row) at the
 * same path — newest-per-IRI keeps exactly one.
 */
export function buildFeedMembers(
  changes: FeedChange[],
  files: EndpointFile[],
  ctx: CatalogContext,
): Member[] {
  const fileByPath = new Map(files.map((f) => [f.path.join(PATH_SEP), f]));
  const byEntity = new Map<string, Member>();
  const sorted = [...changes].sort((a, b) =>
    a.at.getTime() === b.at.getTime() ? a.id - b.id : a.at.getTime() - b.at.getTime(),
  );
  for (const c of sorted) {
    const entity = datasetIri(ctx.root, c.path);
    if (c.op !== "delete") {
      const file = fileByPath.get(c.path.join(PATH_SEP));
      // No current file behind a non-delete event (not ready yet, or already
      // superseded) — nothing to publish for this entity.
      if (!file) {
        byEntity.delete(entity);
        continue;
      }
      byEntity.set(entity, {
        activity: activityIri(entity, c.id),
        entity,
        type: OP_TO_ACTIVITY[c.op],
        published: c.at,
        payload: datasetQuads(file, ctx),
      });
    } else {
      byEntity.set(entity, {
        activity: activityIri(entity, c.id),
        entity,
        type: OP_TO_ACTIVITY.delete,
        published: c.at,
        payload: null,
      });
    }
  }
  return [...byEntity.values()];
}

/** Synthetic members for endpoints without a changelog: latest state, hash-keyed. */
export function syntheticFeedMembers(files: EndpointFile[], ctx: CatalogContext): Member[] {
  return files.map((file) => {
    const entity = datasetIri(ctx.root, file.path);
    const token =
      file.contentHash?.slice(0, 16) ??
      createHash("sha256").update(file.path.join("/")).digest("hex").slice(0, 16);
    return {
      activity: activityIri(entity, token),
      entity,
      type: AS + "Update",
      published: file.modifiedAt,
      payload: datasetQuads(file, ctx),
    };
  });
}

export type FeedPage = {
  body: string; // application/trig
  /** Retained set mutates as entities change, so feed pages are never immutable. */
  etag: string;
};

/** Render feed page N from the full member list. Page 0 is the tree:view entry point. */
export function renderFeedPage(
  members: Member[],
  page: number,
  ctx: CatalogContext,
): FeedPage | null {
  const start = page * FEED_PAGE_SIZE;
  if (page < 0 || (start > 0 && start >= members.length)) return null;
  const slice = members.slice(start, start + FEED_PAGE_SIZE);
  const hasNext = members.length > start + FEED_PAGE_SIZE;

  const stream = namedNode(feedStreamIri(ctx.root));
  const view = namedNode(feedPageUrl(ctx.root, page));

  const quads: Quad[] = [
    quad(stream, A, namedNode(NS.ldes + "EventStream")),
    quad(stream, namedNode(NS.tree + "shape"), namedNode(ACTIVITY_SHAPE)),
    quad(stream, namedNode(NS.dcterms + "title"), literal(ctx.config.catalogTitle, "sv")),
    quad(stream, namedNode(NS.ldes + "timestampPath"), namedNode(AS + "published")),
    quad(stream, namedNode(NS.ldes + "versionOfPath"), namedNode(AS + "object")),
    quad(stream, namedNode(NS.tree + "view"), view),
  ];

  // Retention policy node. A named IRI, not a blank node — the SE harvest
  // rules ban blank nodes broadly and a stable IRI costs nothing.
  const policy = namedNode(`${feedPageUrl(ctx.root, page)}#retention`);
  quads.push(
    quad(view, namedNode(NS.ldes + "retentionPolicy"), policy),
    quad(policy, A, namedNode(NS.ldes + "LatestVersionSubset")),
    quad(policy, namedNode(NS.ldes + "amount"), literal("1", namedNode(NS.xsd + "integer"))),
  );

  if (hasNext) {
    const rel = namedNode(`${feedPageUrl(ctx.root, page)}#rel-next`);
    const nextFirst = members[start + FEED_PAGE_SIZE];
    quads.push(
      quad(view, namedNode(NS.tree + "relation"), rel),
      quad(rel, A, namedNode(NS.tree + "GreaterThanOrEqualToRelation")),
      quad(rel, namedNode(NS.tree + "path"), namedNode(AS + "published")),
      quad(
        rel,
        namedNode(NS.tree + "value"),
        literal((nextFirst?.published ?? new Date(0)).toISOString(), XSD_DT),
      ),
      quad(rel, namedNode(NS.tree + "node"), namedNode(feedPageUrl(ctx.root, page + 1))),
    );
  }

  for (const m of slice) {
    const act = namedNode(m.activity);
    quads.push(
      quad(stream, namedNode(NS.tree + "member"), act),
      quad(act, A, namedNode(m.type)),
      quad(act, namedNode(AS + "object"), namedNode(m.entity)),
    );
    if (m.published)
      quads.push(
        quad(act, namedNode(AS + "published"), literal(m.published.toISOString(), XSD_DT)),
      );
    if (m.payload) quads.push(...intoGraph(m.payload, m.activity));
  }

  const writer = new Writer({
    format: "application/trig",
    prefixes: {
      ldes: NS.ldes,
      tree: NS.tree,
      as: AS,
      dcterms: NS.dcterms,
      dcat: NS.dcat,
      foaf: NS.foaf,
      xsd: NS.xsd,
    },
  });
  writer.addQuads(quads);
  let body = "";
  writer.end((e, r) => {
    if (e) throw e;
    body = r;
  });
  const etag = `"feed-${createHash("sha256").update(body).digest("hex").slice(0, 24)}"`;
  return { body, etag };
}
