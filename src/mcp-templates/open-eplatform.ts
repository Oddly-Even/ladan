/**
 * "Municipal e-services (Open ePlatform)" template.
 *
 * Materializes a single `search_eservices` tool scoped to one Open
 * ePlatform Collection. Each search hit already carries
 * `municipality_name` (resolved per-page from the source URL → SKL
 * registry at crawl time). The operator-supplied municipality name is still
 * kept on the server template so the UI and tool description can identify
 * which municipality this MCP server represents before any search result is
 * returned.
 *
 * One Collection per server by design — multi-Collection search across
 * different municipalities would force us to rank across embedding-model
 * spaces, which we don't do anywhere else either. Operators with multiple
 * municipalities run multiple MCP servers.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";
import { collectionFilesProvider } from "@/lib/dcat/files/collection-files";

export default defineMcpTemplate({
  id: "open-eplatform",
  name: "Municipal e-services (Open ePlatform)",
  description:
    "Search a municipality's Open ePlatform e-service catalog. Returns structured records per service (name, description, category, login flag, click-through URL).",
  tags: [{ key: "open_eplatform", label: "Open ePlatform", kind: "system" }],
  parameters: {
    municipalityName: {
      type: "municipality",
      label: "Municipality",
      description: "Municipality this Open ePlatform MCP server represents.",
      // Optional: each search hit already carries municipality_name resolved
      // per-page at crawl time. The operator-supplied name only sets the tool
      // title/description, and materialize() tolerates its absence — so a
      // server created before this param existed keeps working.
      required: false,
    },
    collection: {
      type: "collection_single",
      label: "Collection",
      description:
        "Collection that holds the Open ePlatform crawl for this municipality. The collection's sources must all use crawlType=open_eplatform.",
      required: true,
    },
  },
  setup: {
    kind: "collection_source",
    collectionParam: "collection",
    requiredCrawlType: "open_eplatform",
    sourceDefaults: {
      depth: 0,
      crawlScope: "depth_limited",
      indexLinkedFiles: false,
      excludeUrlPatterns: [],
    },
    readiness: {
      pageType: "e_service",
    },
    resourceTags: {
      collection: [{ key: "open_eplatform", label: "Open ePlatform", kind: "system" }],
      source: [{ key: "open_eplatform", label: "Open ePlatform", kind: "system" }],
    },
  },
  files: collectionFilesProvider("collection"),
  materialize(params) {
    const municipalityName =
      typeof params.municipalityName === "string" ? params.municipalityName.trim() : "";
    const collection = params.collection as string;
    return [
      {
        kind: "search_eservices",
        title: municipalityName ? `Search ${municipalityName} e-services` : undefined,
        description: municipalityName
          ? `Search ${municipalityName}'s Open ePlatform e-service catalog. Returns structured records per service (name, description, category, login flag, click-through URL).`
          : undefined,
        descriptionOverride: { enabled: true, helperGeneration: true },
        collections: [collection],
      },
      // Always-on disambiguation primitive.
      { kind: "ask_user", descriptionOverride: { enabled: true, helperGeneration: true } },
    ];
  },
});
