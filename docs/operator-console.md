# Operator console — information architecture

The operator UI is organized along the domain pipeline instead of by resource
type. An operator gathers content, organizes it into knowledge spaces, and
grants AI tools access to it — the navigation mirrors exactly that.

Source: `src/app/[locale]/(app)/_components/nav.ts` (shared by the sidebar and
the ⌘K palette), `src/app/[locale]/(app)/_components/chain-strip.tsx`,
`src/lib/chain/`, `src/app/[locale]/(app)/pipeline/`,
`src/app/[locale]/(app)/api-keys/matrix/`.

## The three planes

| Plane     | Nav group           | Pages                                                | What lives here                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------- | ------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Content   | Innehåll / Content  | `/sources`                                           | One registry for every source kind (web, push, upload, dataset, curated), with kind-matched row actions (run, pull, pause, retry, delete) and a next-run column. A persistent view switcher (Alla · Webb · Push · Kurerade · Öppna data) links the per-kind consoles (`/crawls`, `/sources/push`, `/sources/curated`, `/open-data`) and renders on each of them, replacing their back links. `/health` stays a drill-down reached from the attention KPI. |
| Knowledge | Kunskap / Knowledge | `/collections`, `/tags`, `/insights`, `/evaluations` | Knowledge spaces and their quality loop. The collection detail is a workspace: Sources, Access, and Quality tabs scoped to the space.                                                                                                                                                                                                                                                                                                                     |
| Access    | Åtkomst / Access    | `/api-keys`, `/prompts`                              | The grant, labeled **Access** ("åtkomst"): the named unit that carries knowledge to one AI tool. See [Access model](access-model.md) for the underlying entities.                                                                                                                                                                                                                                                                                         |

Operations (Drift) and Administration are backstage. The endpoint registries
(`/mcp-servers`, `/completion-endpoints`) live under Operations: paired
knowledge endpoints are auto-provisioned plumbing and surface inside the
collection and grant pages that own them, not as top-level objects.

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
operator-facing label is Access ("åtkomst"). Same convention as
collection/kunskapsyta.

## The chain grammar

Every surface that draws the product's mental model uses the same four-link
chain: **Källa → Kunskapsyta → Åtkomst → Verktyg** (source → knowledge space →
access → tool). The node names live in one i18n namespace (`Chain` in
`src/messages/sv.json` / `en.json`) and the strip itself is one shared
primitive (`ChainStrip` in
`src/app/[locale]/(app)/_components/chain-strip.tsx`, variants full / compact /
bare) with two emphasis treatments: `warning` marks the first broken link
(warm box, carries the fix CTA), `current` marks "you are here" on strips
scoped to one object (brand ring). Consumers: the collection page's strip
(space cell = current, CTA on the first broken link), the /api-keys empty
state's illustrative strip, the goal-funnel wizard's compact mini-chain, the
open-data install completion step, and the morning brief's step list (same
node names, editorial layout). Code identifiers keep their historical names
(`deliveries` in `src/lib/chain/`) — only the operator-facing vocabulary is
unified.

## Overview lenses

- **Morgonbriefen** (Översikt, `/`) — a generated, text-first brief that
  answers "what do I need to do?" in four deterministic life-phase modes
  (empty, building, untracked, operating). The chain source → knowledge space
  → access → tool carries the onboarding modes as numbered steps or a live
  status list. Chain and grant states are derived in `src/lib/chain/`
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
