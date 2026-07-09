# Operator console — information architecture

The operator UI is organized along the domain pipeline instead of by resource
type. An operator gathers content, organizes it into knowledge spaces, and
delivers it to AI tools — the navigation mirrors exactly that.

Source: `src/app/[locale]/(app)/_components/nav.ts` (shared by the sidebar and
the ⌘K palette), `src/app/[locale]/(app)/_components/chain-strip.tsx`,
`src/lib/chain/`, `src/app/[locale]/(app)/pipeline/`,
`src/app/[locale]/(app)/api-keys/matrix/`.

## The three planes

| Plane     | Nav group           | Pages                                                | What lives here                                                                                                                                                                                                                                                                                             |
| --------- | ------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Content   | Innehåll / Content  | `/sources`                                           | One registry for every source kind (web, push, upload, dataset, curated). Kind and health are filters and columns, not separate pages. The per-kind pages (`/crawls`, `/sources/push`, `/sources/curated`, `/open-data`) and `/health` stay routable as creation and drill-down surfaces reached from here. |
| Knowledge | Kunskap / Knowledge | `/collections`, `/tags`, `/insights`, `/evaluations` | Knowledge spaces and their quality loop. The collection detail is a workspace: Sources, Delivery, and Quality tabs scoped to the space.                                                                                                                                                                     |
| Delivery  | Leverans / Delivery | `/api-keys`, `/prompts`                              | The grant presented as a **delivery**: the named unit that carries knowledge to one AI tool. See [Access model](access-model.md) for the underlying entities.                                                                                                                                               |

Operations (Drift) and Administration are backstage. The endpoint registries
(`/mcp-servers`, `/completion-endpoints`) live under Operations: paired
knowledge endpoints are auto-provisioned plumbing and surface inside the
collection and delivery pages that own them, not as top-level objects.

## The delivery object

`/api-keys` is a master–detail console. Each delivery row shows its
destination (the integration target it is provisioned to, its quickstart-chat
endpoint, or headless). The detail pane is the delivery's mission control:

- **Översikt** — connect config, steering prompt, launch kit, provisioning
  (with drift detection and one-click re-sync).
- **Räckvidd** — collection ceiling, capability scope, end-user (ABAC)
  bindings.
- **Kvalitet** — open gap clusters inside the delivery's reach and the eval
  runs that exercised it as an arm.
- **Ekonomi** — trailing-30-day spend attributed to the delivery, folded into
  the same feature buckets as `/costs`.

The domain term in code, docs, and the API stays `grant`/`api_key`; only the
operator-facing label is delivery ("leverans"). Same convention as
collection/kunskapsyta.

## Overview lenses

- **Chain strip** (dashboard) — the chain source → knowledge space → delivery
  → tool as four stateful cells. The first broken link is highlighted with its
  next action inline (deliver a space, connect a chat), so a new operator
  always sees the next step. Once the chain is complete the strip stays as a
  per-link health overview: needs-attention counts, running fetches, and
  out-of-sync deliveries. Delivery states are derived in `src/lib/chain/`
  (waiting for a tool, active, out of sync — drift via the provision
  fingerprint). The sidebar's Delivery item carries a warning dot until the
  first active delivery exists, computed per request in the app layout.
- **Flöde** (`/pipeline`) — four fixed lanes (sources, spaces, deliveries,
  tools). Selecting a card floats everything transitively connected to the top
  of each lane and dims the rest, which turns "why does this assistant answer
  wrong" into a visible path. When the selection is about reach (a space,
  delivery, or tool), the sources lane switches to the **topic altitude**: the
  connected spaces' mined topics with document counts, so the lane stays
  bounded no matter the corpus size. Lanes cap at 40 cards and link onward to
  their plane pages.
- **Topic map** (collection page → Ämnen tab) — each space's mined
  `space_topic` aggregate as a drillable tree: topic → sub-topics → most
  central documents, with per-topic document counts and freshness. Built by
  the background topic-mine job; see [Insights](insights.md#space-topic-mining)
  for how mining, labeling, and its cost controls work.
- **Access matrix** (`/api-keys/matrix`) — knowledge spaces × deliveries in
  one grid: explicit-ceiling cells, unrestricted-reach cells, ABAC row badges,
  and a sensitivity-gate warning per space column. The audit answer to "who
  can reach what"; cells link to the delivery's Räckvidd tab.
