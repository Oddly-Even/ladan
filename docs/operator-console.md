# Operator console — information architecture

The operator UI is organized around **Services**, the unit an administrator
creates, publishes, tests, monitors, and repairs. The underlying source →
knowledge → service channel chain remains available for technical inspection,
but ordinary delivery work never requires navigating through registries.

Groups are named after what the operator is doing, not after the subsystem the
page talks to — the same rule `src/lib/services/capability-groups.ts` applies to
capability names.

Source: `src/app/[locale]/(app)/_components/nav.ts` (shared by the sidebar and
the ⌘K palette), `src/app/[locale]/(app)/_components/chain-strip.tsx`,
`src/lib/chain/`, `src/app/[locale]/(app)/pipeline/`,
`src/app/[locale]/(app)/services/matrix/`.

## Navigation hierarchy

| Level                  | Pages                                                                                                                    | Operator meaning                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Services               | `/services`                                                                                                              | Create, publish, test, update, and repair complete knowledge services. This is the default starting point. |
| Activity and attention | `/`, `/insights`, `/evaluations`, `/pipeline`, `/observability`                                                          | What needs attention and how live services are performing.                                                 |
| Knowledge              | `/sources`, `/collections`, `/tags`                                                                                      | The material a service is made of: sources, knowledge spaces, taxonomy.                                    |
| System settings        | `/prompts`, `/systemstatus`, `/costs`, `/usage`, `/audit`, `/users`, `/providers`, compliance, integrations, `/settings` | Deployment-wide configuration and governance.                                                              |

There is no grant page and no endpoint registry in the sidebar: credential
mechanics are backstage. A service mints and owns its channel grants, and the
generic mutation paths reject service-owned rows
(`src/lib/services/ownership.ts`). The access matrix at `/services/matrix` is
reachable via ⌘K and in-page links, not the sidebar.

The command palette follows the same hierarchy. Its primary creation action is
**Create knowledge service** and routes to `/services/new`. The collection
registry remains an explicitly advanced knowledge-package builder and stops
after knowledge creation.

## Where access is inspected

Access is a **service** concern, inspected in two places:

- The service page's **Technical details** panel consolidates the generated
  channel grants and each channel's runtime endpoint URL
  (`/mcp/runtime/{channelRef}`), with links to the underlying surfaces for
  troubleshooting.
- The **access matrix** at `/services/matrix` shows knowledge spaces × channel
  grants in one grid (standalone grants included).

Grants themselves are **hidden enforcement**: one dedicated, exact-scope grant
per published channel, minted and re-synced by the service. Operators never
edit a channel grant directly — service policy (knowledge, capabilities, tag
slice) is edited on the service and propagates to every live channel. The
domain term in code, docs, and the API stays `grant`/`api_key`. See
[Access model](access-model.md) and [services.md](services.md).

## The chain grammar

Every surface that draws the product's mental model uses the same chain:
**Källa → Kunskapsyta → Åtkomst → Verktyg** (source → knowledge space →
access → tool). The node names live in one i18n namespace (`Chain` in
`src/messages/sv.json` / `en.json`) and the strip itself is one shared
primitive (`ChainStrip` in
`src/app/[locale]/(app)/_components/chain-strip.tsx`, variants full / compact /
bare) with two emphasis treatments: `warning` marks the first broken link
(warm box, carries the fix CTA), `current` marks "you are here" on strips
scoped to one object (brand ring). Consumers include the collection page's
strip and open-data installation. Code identifiers keep their historical names
(`deliveries` in `src/lib/chain/`) — only the operator-facing vocabulary is
unified.

## Overview lenses

- **Översikt** (`/`) — the operator command view. Leads with the service
  ledger: a plain-language summary over the lifecycle counts, every
  `attention` service (never capped), then ongoing and live services (capped
  at four, ready ordered by 7-day usage) with exactly one action per row.
  `/` and `/services` share the read model in
  `src/lib/services/command-view.ts`. Below the ledger, **Morgonbriefen**
  renders as the compact "Sedan sist" section — a generated, text-first brief
  in four deterministic life-phase modes (empty, building, untracked,
  operating). Chain and grant states are derived in `src/lib/chain/`
  (waiting for a tool, active, out of sync via the provision fingerprint).
  The sidebar carries exactly two attention dots, computed in the app layout:
  **Tjänster** while any service needs attention, and **Källor** while any
  source needs attention (same classifier as Källhälsa, behind a short TTL
  cache — `countSourcesNeedingAttention` in
  `src/lib/health/source-overview.ts`). Each dot has its own screen-reader
  text. See [Morning brief](morning-brief.md).
- **Flöde** (`/pipeline`) — the deployment seen as its knowledge services. One
  card per service renders that service's own anatomy in the vocabulary its
  detail page uses: **Inmatning → Beteende → Kanal → Destination**. The
  lifecycle, behavior-group, and channel-mode labels are read from the
  `Services` message namespace rather than restated, so the two surfaces share
  strings instead of merely agreeing.

  This replaced a four-lane board (sources → spaces → grants → tools). That
  model predated the service aggregate and could not express a collection-less
  service: a `file_workbench` or `dataportal` service has no source and no
  space, so the lanes drew a complete, publishable service as a severed chain.
  Under the service spine those services fill the Inmatning column with their
  real input path (`resolveInputPaths` in `src/lib/services/input-paths.ts`).

  The second half is the page's unique job: **Utan tjänst** lists what belongs
  to no service — knowledge spaces no service declares, active grants that are
  not a channel, and configured integration connections nothing is bound to.
  Every other surface shows objects that are IN a service; only this one shows
  the remainder, which is where forgotten configuration accumulates.

  Open to every role (gate `read Health`). The projection in
  `src/lib/chain/flow-data.ts` ships names and connectivity only, never bearers
  or provider config; the per-channel runtime endpoint URL renders only for
  operators who can manage grants. Operators with grant rights also get a
  "Matrisvy" header action to `/services/matrix` (also reachable via ⌘K).

- **Topic map** (collection page → Ämnen tab) — each space's mined
  `space_topic` aggregate as a drillable tree: topic → sub-topics → most
  central documents, with per-topic document counts and freshness. Built by
  the background topic-mine job; see [Insights](insights.md#space-topic-mining)
  for how mining, labeling, and its cost controls work.
- **Access matrix** (`/services/matrix`) — knowledge spaces × channel grants in
  one grid: explicit-ceiling cells, unrestricted-reach cells, ABAC row badges,
  and a sensitivity-gate warning per space column. Rows are the live grants,
  labeled by their owning service when one exists (cells then link to the
  service's knowledge section); standalone grants keep their own label. The
  audit answer to "who can reach what".
