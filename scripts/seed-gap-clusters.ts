/**
 * Seed the Insights surface with sample `gap_cluster` rows so the UI can be
 * explored without waiting for real traffic + a mining pass.
 *
 *   docker exec ladan-dev bash -lc "cd /workspace && bun scripts/seed-gap-clusters.ts"
 *
 * This bypasses the miner entirely (no embedding/completion calls) — it writes
 * believable clusters directly. The centroid is a throwaway vector; it is only
 * used by the miner to merge incoming signals, never by the read path. Rows are
 * attached to the first available collection (so the table shows a name); if
 * there are none, collectionId is left null.
 *
 * DEV ONLY. Re-running first deletes any rows previously inserted by this
 * script (matched on the marker prefix below) so it is idempotent.
 */
import { inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { collection, embeddingModel, gapCluster } from "@/lib/db/schema";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

// A tiny dummy centroid — the read path never looks at it.
const CENTROID = Array.from({ length: 8 }, (_, i) => Math.sin(i));

type Seed = {
  status: "open" | "addressed" | "dismissed";
  themeLabel: string;
  suggestedAction: string;
  exampleQueries: string[];
  signalKinds: Array<"zero_hit" | "low_score" | "error" | "low_groundedness">;
  queryCount: number;
  /** Days ago the cluster was last seen (drives the "recent" sort). */
  lastSeenDaysAgo: number;
  firstSeenDaysAgo: number;
};

const SEEDS: Seed[] = [
  {
    status: "open",
    themeLabel: "Föräldraledighet och VAB",
    suggestedAction:
      "Lägg till en sida som förklarar skillnaden mellan föräldrapenning och VAB, med länkar till ansökan.",
    exampleQueries: [
      "hur ansöker jag om föräldraledighet",
      "skillnad mellan vab och föräldrapenning",
      "kan båda föräldrarna vabba samtidigt",
      "hur många vab-dagar har jag kvar",
    ],
    signalKinds: ["zero_hit", "low_score"],
    queryCount: 42,
    lastSeenDaysAgo: 0,
    firstSeenDaysAgo: 18,
  },
  {
    status: "open",
    themeLabel: "Bygglov för altan och uterum",
    suggestedAction: "Komplettera bygglovssidan med en checklista för altaner och attefallsregler.",
    exampleQueries: [
      "behöver jag bygglov för altan",
      "hur stor altan får jag bygga utan lov",
      "kostnad bygglov uterum",
      "attefallsregler altan höjd",
    ],
    signalKinds: ["low_score", "low_groundedness"],
    queryCount: 31,
    lastSeenDaysAgo: 1,
    firstSeenDaysAgo: 25,
  },
  {
    status: "open",
    themeLabel: "Avgifter för förskola och fritids",
    suggestedAction:
      "Publicera den aktuella maxtaxan och en räknare för förskoleavgift baserad på inkomst.",
    exampleQueries: [
      "vad kostar förskola per månad",
      "maxtaxa fritidshem 2026",
      "syskonrabatt förskoleavgift",
    ],
    signalKinds: ["zero_hit"],
    queryCount: 27,
    lastSeenDaysAgo: 2,
    firstSeenDaysAgo: 12,
  },
  {
    status: "open",
    themeLabel: "Sophämtning och återvinningscentral öppettider",
    suggestedAction:
      "Lägg in öppettider för återvinningscentralen och ett schema för sophämtning per område.",
    exampleQueries: [
      "när töms mina sopkärl",
      "öppettider återvinningscentralen på lördag",
      "hämtning grovsopor beställa",
      "var lämnar jag farligt avfall",
      "byta storlek på soptunna",
    ],
    signalKinds: ["zero_hit", "error"],
    queryCount: 23,
    lastSeenDaysAgo: 0,
    firstSeenDaysAgo: 9,
  },
  {
    status: "open",
    themeLabel: "Parkeringstillstånd för boende",
    suggestedAction:
      "Skapa en steg-för-steg-guide för boendeparkering inklusive avgift och giltighetstid.",
    exampleQueries: [
      "ansöka om boendeparkering",
      "kostnad parkeringstillstånd boende",
      "parkeringstillstånd rörelsehindrad ansökan",
    ],
    signalKinds: ["low_score"],
    queryCount: 14,
    lastSeenDaysAgo: 4,
    firstSeenDaysAgo: 20,
  },
  {
    status: "open",
    themeLabel: "Vatten- och avloppsanslutning ny tomt",
    suggestedAction:
      "Beskriv anslutningsavgift för VA och processen för servisanmälan vid nybyggnation.",
    exampleQueries: [
      "anslutningsavgift vatten och avlopp",
      "hur ansluter jag nytt hus till kommunalt vatten",
      "servisanmälan va",
    ],
    signalKinds: ["low_groundedness", "low_score"],
    queryCount: 11,
    lastSeenDaysAgo: 6,
    firstSeenDaysAgo: 15,
  },
  {
    status: "addressed",
    themeLabel: "Anmälan eldningsförbud",
    suggestedAction:
      "Lade till en sida om eldningsförbud och länk till räddningstjänstens aktuella status.",
    exampleQueries: [
      "är det eldningsförbud just nu",
      "får jag grilla vid eldningsförbud",
      "anmäla eldning trädgårdsavfall",
    ],
    signalKinds: ["zero_hit"],
    queryCount: 19,
    lastSeenDaysAgo: 8,
    firstSeenDaysAgo: 30,
  },
  {
    status: "addressed",
    themeLabel: "Skolskjuts ansökan och regler",
    suggestedAction: "Publicerade avståndsregler och ansökningsblankett för skolskjuts.",
    exampleQueries: [
      "hur långt ska barnet ha till skolan för skolskjuts",
      "ansöka skolskjuts annan adress",
      "skolskjuts vid växelvis boende",
    ],
    signalKinds: ["low_score"],
    queryCount: 16,
    lastSeenDaysAgo: 11,
    firstSeenDaysAgo: 28,
  },
  {
    status: "dismissed",
    themeLabel: "Frågor om vädret",
    suggestedAction: "Inte kommunens ansvarsområde — hänvisa till SMHI. Ingen åtgärd.",
    exampleQueries: ["vad blir det för väder imorgon", "kommer det snöa i helgen"],
    signalKinds: ["zero_hit"],
    queryCount: 7,
    lastSeenDaysAgo: 14,
    firstSeenDaysAgo: 22,
  },
  {
    status: "dismissed",
    themeLabel: "Testfrågor / klotter",
    suggestedAction: "Brus från testtrafik. Ingen åtgärd.",
    exampleQueries: ["asdf", "test test test", "hej"],
    signalKinds: ["error", "zero_hit"],
    queryCount: 4,
    lastSeenDaysAgo: 19,
    firstSeenDaysAgo: 21,
  },
];

// Marker prefix so re-runs are idempotent (we delete our own prior rows).
const MARKER = SEEDS.map((s) => s.themeLabel);

async function main() {
  const [model] = await db.select({ seq: embeddingModel.seq }).from(embeddingModel).limit(1);
  if (!model) {
    console.error("No embedding_model rows — register a provider + model first.");
    process.exit(1);
  }

  const [coll] = await db
    .select({ id: collection.id, name: collection.name })
    .from(collection)
    .limit(1);
  const collectionId = coll?.id ?? null;

  // Idempotent: drop any rows from a previous run of this script.
  const deleted = await db
    .delete(gapCluster)
    .where(inArray(gapCluster.themeLabel, MARKER))
    .returning({ id: gapCluster.id });

  await db.insert(gapCluster).values(
    SEEDS.map((s) => ({
      status: s.status,
      collectionId,
      embeddingModelKey: model.seq,
      themeLabel: s.themeLabel,
      suggestedAction: s.suggestedAction,
      exampleQueries: s.exampleQueries,
      signalKinds: s.signalKinds,
      queryCount: s.queryCount,
      centroid: CENTROID,
      firstSeen: new Date(now - s.firstSeenDaysAgo * DAY),
      lastSeen: new Date(now - s.lastSeenDaysAgo * DAY),
    })),
  );

  console.log(
    `Seeded ${SEEDS.length} gap cluster(s)` +
      (deleted.length ? ` (replaced ${deleted.length} from a prior run)` : "") +
      (coll ? ` attached to collection "${coll.name}".` : " with no collection.") +
      "\nOpen /insights to explore.",
  );
  process.exit(0);
}

main().catch((err) => {
  console.error("seed-gap-clusters: failed", err);
  process.exit(1);
});
