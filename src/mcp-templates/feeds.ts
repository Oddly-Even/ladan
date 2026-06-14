/**
 * "RSS/Atom feeds" template.
 *
 * Materializes a single `search_feeds` tool scoped to one Collection of feed
 * sources. The setup flow creates/links a `crawlType="feed"` source from a
 * feed URL (or a page that autodiscovers one — e.g. an org's root), so the
 * operator gets a working feed-tracking MCP endpoint in one step.
 *
 * One Collection per server, mirroring `open-eplatform`: cross-collection
 * search would force ranking across embedding-model spaces. Operators with
 * several feeds put them in one Collection, or run multiple servers.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";
import { collectionFilesProvider } from "@/lib/dcat/files/collection-files";

export default defineMcpTemplate({
  id: "feeds",
  name: "RSS/Atom feeds",
  description:
    "Track RSS/Atom feeds (e.g. Riksdagen documents, SKR) and expose them as search_feeds — topical search plus a recency listing with publish-date and category filters, returning structured per-entry records.",
  tags: [{ key: "feeds", label: "Feeds", kind: "system" }],
  parameters: {
    collection: {
      type: "collection_single",
      label: "Collection",
      description:
        "Collection that holds the feed sources for this server. The collection's sources must all use crawlType=feed.",
      required: true,
    },
  },
  setup: {
    kind: "collection_source",
    collectionParam: "collection",
    requiredCrawlType: "feed",
    sourceUrlPlaceholder: "https://data.riksdagen.se/dokumentlista/?doktyp=sfs&utformat=rss",
    sourceDefaults: {
      // Feeds don't walk a link graph; depth/scope are ignored by the runner.
      depth: 0,
      crawlScope: "depth_limited",
      // On by default so an entry's linked article/PDF is indexed too.
      indexLinkedFiles: true,
      excludeUrlPatterns: [],
    },
    readiness: {
      pageType: "feed_entry",
    },
    resourceTags: {
      collection: [{ key: "feeds", label: "Feeds", kind: "system" }],
      source: [{ key: "feeds", label: "Feeds", kind: "system" }],
    },
  },
  files: collectionFilesProvider("collection"),
  materialize(params) {
    const collection = params.collection as string;
    return [
      {
        kind: "search_feeds",
        descriptionOverride: { enabled: true, helperGeneration: true },
        collections: [collection],
      },
      // Always-on disambiguation primitive.
      { kind: "ask_user", descriptionOverride: { enabled: true, helperGeneration: true } },
    ];
  },
});
