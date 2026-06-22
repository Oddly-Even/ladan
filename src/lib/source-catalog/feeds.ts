/**
 * Feed entries of the source catalog. Only verified, working feed URLs are
 * listed. To add one:
 *   1. Confirm the URL returns RSS/Atom (the feed runner parses RSS 2.0,
 *      RSS 1.0, and Atom).
 *   2. Append a `FeedCatalogEntry` row below. `label`/`description` are
 *      content (source names, not UI chrome) and are intentionally not
 *      translated.
 *
 * Riksdagen's document API serves any document-list query as RSS with
 * `&utformat=rss`; one row per `doktyp` keeps the picker flat. SKR's only
 * public feed (pressmeddelanden) is exposed via an opaque SiteVision portlet
 * URL — instead of pinning that brittle id, the SKR row points at the site
 * root and the runner resolves the feed via `<link rel="alternate">`
 * autodiscovery (see `discover.ts`). A `feedUrl` may therefore be either a
 * feed URL (Riksdagen) or a page URL that autodiscovers one (SKR).
 */
import type { FeedCatalogEntry } from "./types";

/**
 * Build a Riksdagen document-list RSS URL for a `doktyp` code. `sz` overrides
 * the API's default page size of 20 — a larger window gives a real initial
 * backfill and headroom between polls (entries accumulate, never pruned). 200
 * is the upper bound we fetch in one request; we don't paginate.
 */
function riksdagen(doktyp: string): string {
  return `https://data.riksdagen.se/dokumentlista/?doktyp=${doktyp}&sort=datum&sortorder=desc&utformat=rss&sz=200`;
}

export const FEED_CATALOG: readonly FeedCatalogEntry[] = [
  {
    id: "riksdagen-sfs",
    kind: "feed",
    provider: "Riksdagen",
    label: "Riksdagen – Författningar (SFS)",
    description: "Lagar och förordningar i Svensk författningssamling, senaste först.",
    sectors: ["nationell"],
    // The actual statutes and regulations — the highest-authority source.
    authority: "primary_law",
    feedUrl: riksdagen("sfs"),
  },
  {
    id: "riksdagen-prop",
    kind: "feed",
    provider: "Riksdagen",
    label: "Riksdagen – Propositioner",
    description: "Regeringens propositioner till riksdagen.",
    sectors: ["nationell"],
    // Förarbeten — official preparatory works used to interpret law.
    authority: "authority_guidance",
    feedUrl: riksdagen("prop"),
  },
  {
    id: "riksdagen-bet",
    kind: "feed",
    provider: "Riksdagen",
    label: "Riksdagen – Betänkanden",
    description: "Utskottens betänkanden.",
    sectors: ["nationell"],
    authority: "authority_guidance",
    feedUrl: riksdagen("bet"),
  },
  {
    id: "riksdagen-mot",
    kind: "feed",
    provider: "Riksdagen",
    label: "Riksdagen – Motioner",
    description: "Motioner från riksdagens ledamöter.",
    sectors: ["nationell"],
    // Members' proposals — official documents, but not authoritative guidance.
    authority: "official_site",
    feedUrl: riksdagen("mot"),
  },
  {
    id: "riksdagen-rskr",
    kind: "feed",
    provider: "Riksdagen",
    label: "Riksdagen – Riksdagsskrivelser",
    description: "Riksdagens skrivelser till regeringen.",
    sectors: ["nationell"],
    authority: "authority_guidance",
    feedUrl: riksdagen("rskr"),
  },
  {
    id: "riksdagen-sou",
    kind: "feed",
    provider: "Riksdagen",
    label: "Riksdagen – Statens offentliga utredningar (SOU)",
    description: "Betänkanden i serien Statens offentliga utredningar.",
    sectors: ["nationell"],
    authority: "authority_guidance",
    feedUrl: riksdagen("sou"),
  },
  {
    id: "riksdagen-ds",
    kind: "feed",
    provider: "Riksdagen",
    label: "Riksdagen – Departementsserien (Ds)",
    description: "Utredningar och förslag i departementsserien.",
    sectors: ["nationell"],
    authority: "authority_guidance",
    feedUrl: riksdagen("ds"),
  },
  {
    id: "riksdagen-kom",
    kind: "feed",
    provider: "Riksdagen",
    label: "Riksdagen – EU-förslag (KOM)",
    description: "EU-kommissionens förslag (KOM-dokument).",
    sectors: ["nationell"],
    // EU Commission proposals — official, but proposals rather than guidance.
    authority: "official_site",
    feedUrl: riksdagen("kom"),
  },
  {
    id: "skr-press",
    kind: "feed",
    provider: "SKR",
    label: "SKR – Pressmeddelanden och debattartiklar",
    description:
      "Pressmeddelanden och debattartiklar från Sveriges Kommuner och Regioner (SKR:s enda publika RSS-flöde, hittas via autoupptäckt från skr.se).",
    sectors: ["kommun"],
    // Page URL, not a feed URL: the runner autodiscovers SKR's feed from the
    // site root, so we don't pin the opaque SiteVision portlet id.
    feedUrl: "https://skr.se/",
  },
];
