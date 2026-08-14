# Bundles (Paket)

A bundle is a versioned, signed, distributable package that configures an agnostic Ladan instance for a vertical: "Svensk kommun", "Svensk myndighet". It carries the configuration and content an operator would otherwise assemble by hand — source-catalog entries, prompt recipes, knowledge spaces, curated documents, tag vocabulary, eval packs.

Bundles are applied by **replication, never proxying**, the same doctrine as every other source in Ladan. Everything a bundle carries lands as ordinary rows in the ordinary tables. Nothing about a bundle-installed recipe or knowledge space behaves differently from one the operator typed in.

A bundle produces **raw material only**. Installing one never creates an access grant, publishes a service channel, or connects an integration. The chain strip leads the operator onward from there.

`Source: src/lib/bundles/**, src/lib/commands/bundles.ts, src/app/[locale]/(app)/bundles/**, src/lib/db/schema.ts (bundle, bundle_resource, bundle_publisher).`

## The format

`.ladanbundle` is a zip:

```
bundle.json      the manifest
bundle.sig       detached Ed25519 signature over the manifest digest
payloads/**      verbatim files (OKF .md documents and the like)
```

The manifest is a **new format that wraps OKF**, not an OKF extension. OKF describes a curated document set; a bundle describes a whole vertical configuration of which curated documents are one resource kind.

```jsonc
{
  "manifestVersion": 1,
  "id": "se.oddlyeven.kommun", // reverse-DNS
  "version": "1.2.0", // semver
  "name": "Svensk kommun",
  "description": "…",
  "publisher": { "name": "Oddly Even AB", "keyFingerprint": "<sha256 of the raw key>" },
  "requires": { "ladan": ">=1.4.0" },
  "groups": [{ "key": "katalog", "name": "Källkatalog" }],
  "resources": [
    {
      "kind": "recipe",
      "key": "recipe:overview",
      "group": "recept",
      "title": "Lägesbild",
      "sha256": "<digest of the canonical content>",
      "data": {
        /* inline content */
      },
    },
  ],
}
```

Two compatibility rules, both deliberate:

- an unknown **`manifestVersion`** is a hard reject — a manifest we cannot read is not one we may guess at;
- an unknown resource **`kind`** is skipped with a "needs a newer Ladan" note, so a bundle may carry resources for a later release and still install today.

### Resource kinds

| Kind              | Lands on                                                  | Class                      |
| ----------------- | --------------------------------------------------------- | -------------------------- |
| `source-entry`    | a `catalog_entry` row                                     | offering (nothing crawled) |
| `curated-set`     | a curated `data_source`                                   | container                  |
| `curated-doc`     | one `source_document` inside that set, via the OKF import | materialized               |
| `space-blueprint` | a `collection`, minted with the default embedding model   | materialized + offering    |
| `eval-pack`       | an `eval_set` plus its questions                          | materialized               |
| `recipe`          | a `recipe` overlay row                                    | materialized               |
| `tag-vocab`       | a `tag_vocabulary` entry                                  | materialized               |

`service-blueprint` and `steering-fragment` are deferred. A service blueprint would propose drafts, never published channels.

Provider **code** is never bundle content. A `dataset` catalog entry names a code-registered `DatasetProvider` by id; it cannot ship one.

Provenance is recorded twice: invisibly in `bundle_resource`, and visibly as a `bundle:<id>` tag through the existing `resource_tag`.

## Trust

Bundles are signed with Ed25519 over the manifest digest, and the **Oddly Even root key is pinned in code**, distro-keyring style. A trust root that arrives over the same channel as the artifact it signs is not a trust root. Additional publishers are added by confirming a key fingerprint out of band; the command rejects a key that does not hash to exactly the fingerprint the operator entered.

Signature verification ships even though the first bundle is free and public. It is the trust model, not the paywall: a free bundle rewrites what a municipality's assistant answers, so "who published this" matters regardless of price.

**Air-gapped file import** of an unverified bundle is allowed, behind an explicit, audited acknowledgment. The bundle is then marked `unverified_acknowledged` for good, and updates to it are refused until the publisher's key is trusted.

> **The pinned root key in this build is a placeholder** whose private half was never kept, so nothing verifies under it. Before publishing the first bundle, generate the real root keypair, keep the private half in the release secret store, and replace `ODDLY_EVEN_ROOT_KEY_B64` in `src/lib/bundles/trust.ts`.

## Distribution

v1 distributes by **file import**. The operator uploads a `.ladanbundle` on `/bundles`; a newer file is how an update arrives. `bundle.channel_url` is recorded and never dialled — the signed channel index and the daily update check land with the channel slice.

## Install

Verify the signature and the `requires` range, then a checkbox tree of selection groups, then one audited `install_bundle`.

Partial application is **first-class**. A group the operator leaves unticked is not merely skipped, it is **recorded as declined**, so future members of that group are not quietly added by a later update.

Apply order is fixed: knowledge spaces before curated sets (a set needs its collection), sets before their documents, everything else after.

Curated documents go through exactly the same `importCuratedBundle` the operator's own OKF import uses, with the sweep **scoped to the concept ids the bundle owns**. Documents the operator added to the same set survive untouched.

Installing a `source-entry` **claims** a builtin catalog entry by id. That is a pure ownership transfer with no conflict to resolve, because the catalog was never operator-editable; from then on the builtin reconcile leaves the row alone.

## Updates: the three-way engine

Per resource the engine holds three legs:

- **base** — the snapshot recorded at the last apply (or adopt, or keep);
- **upstream** — the digest in the incoming manifest;
- **local** — recomputed from the database right now.

All three are produced by the **same per-kind canonicalizer** (`src/lib/bundles/fingerprint.ts`), used by apply, by the drift check, and by the publisher's own build. That is the load-bearing invariant: drift detection cannot disagree with itself.

Canonicals are deliberately narrow, so **membership is never divergence**: a space's canonical carries the collection's own fields and never its member sources; a curated set's carries the container and never its document list. Ownership sits at the finest editable grain — per curated document, per catalog entry.

| Situation                       | Outcome                                                |
| ------------------------------- | ------------------------------------------------------ |
| upstream changed, local == base | clean update — one-click batch apply                   |
| upstream changed, local != base | conflict — review queue                                |
| upstream dropped it             | obsolete; auto-removed only if pristine, else detached |
| locally deleted                 | respected, offered as restorable, never reinstalled    |
| new resource                    | auto-added unless its group was declined               |
| `detached`                      | invisible to the engine, forever                       |

Clean updates are **not applied silently**. Content changes answers, so v1 stages an update and asks. Per-bundle auto-update opt-in belongs with the paid SLA, not the free engine.

### The review queue

One card at a time, plain language, your version beside the publisher's. Exactly three resolutions:

1. **Använd utgivarens version** — adopt; the base advances.
2. **Behåll er version** — keep local, **and the base still advances**. This is the key move: the operator is re-prompted only if upstream changes _again_. It is what kills the dpkg-conffile nagging failure mode.
3. **Behåll permanent** — detach; the resource leaves bundle management forever.

There is no textual three-way merge in v1, and that is a considered choice: adopt-or-keep plus the base-advance mechanic removes most of the pain a merge would solve.

## Removal

Preview first, always. Removing a bundle:

- deletes **pristine** bundle-owned resources;
- **keeps** resources the operator edited, and detaches them;
- **keeps** knowledge spaces and curated sets — local content inside them was never the bundle's, and only bundle-owned members are removed;
- **keeps** sources the operator installed from the bundle's catalog entries unless they explicitly ask otherwise. Those are the operator's sources, not the bundle's.

## Operator surface

`/bundles` ("Paket"), a top-level page peer to `/sources`: installed bundles with version, publisher, and signature state; the import dialog; the staged-update panel with the review queue; per-resource state; preview-first removal; and the trust keyring.

`/open-data` is unchanged — it reads `catalog_entry`, which is where a bundle's catalog entries land.

## Management MCP

Twelve ops under the `bundles` resource: `list_bundles`, `get_bundle`, `preview_bundle`, `install_bundle`, `stage_bundle_update`, `apply_bundle_updates`, `resolve_bundle_review`, `preview_bundle_removal`, `remove_bundle`, `list_bundle_publishers`, `trust_bundle_publisher`, `untrust_bundle_publisher`.

The archive travels as base64, because the management MCP has no binary channel and the web upload encodes it the same way — both adapters hand the command identical input.

## Building a bundle

`bun run bundle:build` exports `se.oddlyeven.kommun` from the in-repo source-catalog arrays and recipe catalog via `src/lib/bundles/export.ts`. The repo stays the source of truth and the bundle is a build artifact, not a second copy to maintain. CI runs the same script on a tag and attaches the archive to the release. Signing needs `BUNDLE_SIGNING_KEY` (raw Ed25519 private key, base64); without it the script emits an unsigned archive, which can only be installed through the acknowledged air-gap path.
