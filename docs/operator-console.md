# Operator console — information architecture

The operator UI is organized around **Services**, the unit an administrator
creates, publishes, tests, monitors, and repairs. The underlying source →
knowledge → grant → endpoint chain remains available for technical inspection,
but ordinary delivery work never requires navigating through those registries.

Groups are named after what the operator is doing, not after the subsystem the
page talks to — the same rule `src/lib/services/capability-groups.ts` applies to
capability names.

Source: `src/app/[locale]/(app)/_components/nav.ts` (shared by the sidebar and
the ⌘K palette), `src/app/[locale]/(app)/_components/chain-strip.tsx`,
`src/lib/chain/`, `src/app/[locale]/(app)/pipeline/`,
`src/app/[locale]/(app)/api-keys/matrix/`.

## Navigation hierarchy

| Level                  | Pages                                                                                   | Operator meaning                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Services               | `/services`                                                                             | Create, publish, test, update, and repair complete knowledge services. This is the default starting point. |
| Activity and attention | `/`, `/insights`, `/evaluations`, `/observability`                                      | What needs attention and how live services are performing.                                          |
| Advanced configuration | `/sources`, `/collections`, `/tags`, `/api-keys`, `/prompts`, endpoint registries, flow | Reusable knowledge packages and low-level control-plane troubleshooting.                            |
| System settings        | integrations, providers, users, status, costs, audit, privacy, settings                 | Deployment-wide configuration and governance.                                                       |

The command palette follows the same hierarchy. Its primary creation action is
**Create knowledge service** and routes to `/services/new`. The former goal funnel and
its alternate grant/endpoint provisioning path have been removed. The
collection registry remains an explicitly advanced knowledge-package builder
and stops after knowledge creation.

## The grant object

`/api-keys` is a master–detail console. Each grant row shows its
destination (the integration target it is provisioned to, its quickstart-chat
endpoint, or headless). The detail pane is the grant's mission control:

- **Översikt** — connect config, steering prompt, launch kit, provisioning
  (with drift detection and one-click re-sync).
- **Räckvidd** — collection ceiling, capability scope, end-user (ABAC)
  bindings.
- **Kvalitet** — open gap clusters inside the grant's reach and the eval
  runs that exercised it as an arm.
- **Ekonomi** — trailing-30-day spend attributed to the grant, folded into
  the same feature buckets as `/costs`.

The domain term in code, docs, and the API stays `grant`/`api_key`; only the
operator-facing label is Access ("åtkomst"). A service owns a dedicated,
exact-scope grant for each published channel, but grant creation is not a
normal service decision.

## The chain grammar

Every surface that draws the product's mental model uses the same four-link
chain: **Källa → Kunskapsyta → Åtkomst → Verktyg** (source → knowledge space →
access → tool). The node names live in one i18n namespace (`Chain` in
`src/messages/sv.json` / `en.json`) and the strip itself is one shared
primitive (`ChainStrip` in
`src/app/[locale]/(app)/_components/chain-strip.tsx`, variants full / compact /
bare) with two emphasis treatments: `warning` marks the first broken link
(warm box, carries the fix CTA), `current` marks "you are here" on strips
scoped to one object (brand ring). Consumers include the collection page's
strip, the access empty state, open-data installation, and the morning brief.
Code identifiers keep their historical names (`deliveries` in
`src/lib/chain/`) — only the operator-facing vocabulary is unified.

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
  Access until the first active grant exists, and Sources while any source
  needs attention (same classifier as Källhälsa, behind a short TTL cache —
  `countSourcesNeedingAttention` in `src/lib/health/source-overview.ts`). Each
  dot has its own screen-reader text. See [Morning brief](morning-brief.md).
- **Flöde** (`/pipeline`) — four fixed lanes (sources, spaces, grants,
  tools). Selecting a card floats everything transitively connected to the top
  of each lane and dims the rest, which turns "why does this assistant answer
  wrong" into a visible path. When the selection is about reach (a space,
  grant, or tool), the sources lane switches to the **topic altitude**: the
  connected spaces' mined topics with document counts, so the lane stays
  bounded no matter the corpus size. Lanes cap at 40 cards and link onward to
  their plane pages. Flöde doubles as the in-app **system map**: it is open to
  every role (gate `read Health` — the projection in
  `src/lib/chain/flow-data.ts` ships names and connectivity, never bearers or
  config), each lane header carries a one-line hint explaining what belongs
  there, and empty lanes explain themselves with a create-CTA for roles that
  can act. Operators with grant rights also get a "Matrisvy" header action to
  `/api-keys/matrix` (also reachable via ⌘K).
- **Topic map** (collection page → Ämnen tab) — each space's mined
  `space_topic` aggregate as a drillable tree: topic → sub-topics → most
  central documents, with per-topic document counts and freshness. Built by
  the background topic-mine job; see [Insights](insights.md#space-topic-mining)
  for how mining, labeling, and its cost controls work.
- **Access matrix** (`/api-keys/matrix`) — knowledge spaces × grants in
  one grid: explicit-ceiling cells, unrestricted-reach cells, ABAC row badges,
  and a sensitivity-gate warning per space column. The audit answer to "who
  can reach what"; cells link to the grant's Räckvidd tab.
