/**
 * Build `se.oddlyeven.kommun` from the in-repo arrays.
 *
 * The repo stays the source of truth and the bundle is a BUILD ARTIFACT, not a
 * second copy to maintain: adding a catalog entry or a recipe upstream is still
 * a one-line array edit, and CI turns the same arrays into the published
 * archive. Nothing here is hand-authored bundle content.
 *
 * Every resource digest goes through `canonicalizeResource` — the same function
 * apply and the drift check use — so a bundle built here and a deployment that
 * installed it agree on what "unchanged" means by construction.
 */
import { sign as signBytes, createPrivateKey } from "node:crypto";

import { RECIPE_DEFAULTS } from "@/lib/recipes/catalog";
import { projectRecipe } from "@/lib/recipes/resolve";
import { SOURCE_CATALOG } from "@/lib/source-catalog/builtin";
import { writeBundleArchive } from "./archive";
import { fingerprintResource } from "./fingerprint";
import { manifestDigest, type BundleManifest, type BundleResourceManifest } from "./manifest";
import { BUNDLE_MANIFEST_VERSION } from "./types";
import { keyFingerprint } from "./trust";

export const KOMMUN_BUNDLE_ID = "se.oddlyeven.kommun";

/** The selection groups the operator ticks. Coarse on purpose — one decision each. */
const GROUPS = [
  {
    key: "kallkatalog",
    name: "Källkatalog",
    description:
      "Verifierade öppna datakällor från Riksdagen, SKR, Boverket, Skolverket, Kolada, SCB och Socialstyrelsen. Posterna är erbjudanden — ingenting hämtas förrän du installerar en källa.",
  },
  {
    key: "recept",
    name: "Recept",
    description:
      "Kuraterade promptrecept som visas i både Eneo (MCP-prompts) och OpenWebUI (snedstreckskommandon).",
  },
  {
    key: "taggar",
    name: "Taggordlista",
    description: "Ett startvärde för den kontrollerade taggordlistan, anpassat för kommuner.",
  },
] as const;

/**
 * Tag seed for the municipal vertical. Plain content, not UI chrome, so it is
 * Swedish here for the same reason recipe bodies are.
 */
const TAG_SEED: { key: string; label: string; description: string; facet: string }[] = [
  {
    key: "bygglov",
    label: "Bygglov",
    description: "Lov, anmälan och tillsyn enligt PBL.",
    facet: "topic",
  },
  {
    key: "detaljplan",
    label: "Detaljplan",
    description: "Planbesked, planprocess och gällande planer.",
    facet: "topic",
  },
  {
    key: "skola",
    label: "Skola",
    description: "Förskola, grundskola och gymnasium.",
    facet: "topic",
  },
  {
    key: "socialtjanst",
    label: "Socialtjänst",
    description: "Stöd, omsorg och bistånd.",
    facet: "topic",
  },
  { key: "miljo", label: "Miljö", description: "Miljötillsyn, avfall och vatten.", facet: "topic" },
  {
    key: "styrdokument",
    label: "Styrdokument",
    description: "Policyer, riktlinjer och reglementen.",
    facet: "content-type",
  },
  {
    key: "e-tjanst",
    label: "E-tjänst",
    description: "Digitala tjänster invånare kan använda direkt.",
    facet: "content-type",
  },
  {
    key: "invanare",
    label: "Invånare",
    description: "Riktar sig till invånare, inte till handläggare.",
    facet: "audience",
  },
  {
    key: "handlaggare",
    label: "Handläggare",
    description: "Internt arbetsmaterial för handläggning.",
    facet: "audience",
  },
];

function catalogResources(): BundleResourceManifest[] {
  return SOURCE_CATALOG.map((entry, position) => {
    const content = {
      kind: entry.kind,
      provider: entry.provider,
      label: entry.label,
      description: entry.description,
      sectors: [...entry.sectors],
      authority: entry.authority ?? null,
      feedUrl: entry.kind === "feed" ? entry.feedUrl : null,
      seedUrl: entry.kind === "crawl" ? entry.seedUrl : null,
      crawlType: entry.kind === "crawl" ? entry.crawlType : null,
      depth: entry.kind === "crawl" ? entry.depth : null,
      crawlScope: entry.kind === "crawl" ? entry.crawlScope : null,
      providerId: entry.kind === "dataset" ? entry.providerId : null,
    };
    return {
      kind: "source-entry",
      // The catalog id IS the resource key, which is what makes installing this
      // bundle a CLAIM of the builtin row rather than a duplicate of it.
      key: entry.id,
      group: "kallkatalog",
      title: entry.label,
      sha256: fingerprintResource("source-entry", content),
      data: { id: entry.id, position, ...content },
    };
  });
}

function recipeResources(): BundleResourceManifest[] {
  // Swedish: the bundle is the municipal vertical, and recipe bodies are
  // end-user content rather than operator chrome.
  return RECIPE_DEFAULTS.map((recipe, position) => {
    const projected = projectRecipe(recipe, "sv");
    const content = {
      command: projected.command,
      title: projected.title,
      body: projected.body,
      requiresTools: projected.requiresTools,
    };
    return {
      kind: "recipe",
      key: recipe.id,
      group: "recept",
      title: projected.title,
      sha256: fingerprintResource("recipe", content),
      data: { id: recipe.id, position, ...content },
    };
  });
}

function tagResources(): BundleResourceManifest[] {
  return TAG_SEED.map((tag) => ({
    kind: "tag-vocab",
    key: `tag:${tag.key}`,
    group: "taggar",
    title: tag.label,
    sha256: fingerprintResource("tag-vocab", tag),
    data: tag,
  }));
}

/** The manifest for `se.oddlyeven.kommun` at `version`. */
export function buildKommunManifest(input: {
  version: string;
  publisherKeyFingerprint: string;
  requiresLadan?: string;
}): BundleManifest {
  return {
    manifestVersion: BUNDLE_MANIFEST_VERSION,
    id: KOMMUN_BUNDLE_ID,
    version: input.version,
    name: "Svensk kommun",
    description:
      "Grundpaket för svenska kommuner: verifierade öppna datakällor, kuraterade promptrecept och en taggordlista att börja från.",
    publisher: { name: "Oddly Even AB", keyFingerprint: input.publisherKeyFingerprint },
    ...(input.requiresLadan ? { requires: { ladan: input.requiresLadan } } : {}),
    groups: GROUPS.map((g) => ({ ...g })),
    resources: [...catalogResources(), ...recipeResources(), ...tagResources()],
  };
}

/**
 * Build the archive. With a private key the manifest is signed; without one the
 * archive is unsigned and can only be installed through the acknowledged
 * air-gap path — which is the right default for a local build.
 */
export async function buildKommunBundle(input: {
  version: string;
  /** Raw Ed25519 private key, base64 (PKCS#8 DER also accepted). */
  signingKeyBase64?: string;
  publicKeyBase64?: string;
  requiresLadan?: string;
}): Promise<{ bytes: Uint8Array; manifest: BundleManifest; signed: boolean }> {
  const publicKey = input.publicKeyBase64;
  const manifest = buildKommunManifest({
    version: input.version,
    // With no key we still need a well-formed fingerprint field. A zero
    // fingerprint matches no trusted key, so an unsigned local build reads as
    // `unknown_publisher` rather than pretending to be from anyone.
    publisherKeyFingerprint: publicKey ? keyFingerprint(publicKey) : "0".repeat(64),
    requiresLadan: input.requiresLadan,
  });

  if (!input.signingKeyBase64) {
    return { bytes: await writeBundleArchive({ manifest }), manifest, signed: false };
  }
  const key = createPrivateKey({
    key: Buffer.from(input.signingKeyBase64, "base64"),
    format: "der",
    type: "pkcs8",
  });
  const signature = signBytes(null, manifestDigest(manifest), key);
  return { bytes: await writeBundleArchive({ manifest, signature }), manifest, signed: true };
}
