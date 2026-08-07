# Ladan Product Charter

**Status:** Proposed for product approval  
**Date:** 2026-08-06  
**Scope:** Product boundary, portfolio role, investment decisions, and deliberate cuts  
**Companion products:** Eneo, OpenWebUI, MCP-compatible coding clients and agents

## Executive decision

Ladan will be a self-hosted, client-agnostic **knowledge and data service for AI**.

It will not become a second assistant platform. Eneo owns the mainstream experience for creating,
governing, and using assistants. OpenWebUI and coding clients are equally valid consumers of Ladan's
open tool surface. Ladan exists when knowledge or data needs an independent lifecycle: shared use,
managed acquisition, advanced retrieval or computation, evaluation, provenance, or policy.

Ladan is optional by design. Most Eneo assistants should work well without it. An organization should
add Ladan because a knowledge or data service has outgrown an assistant-local knowledge base, not
because the integration path makes Ladan mandatory.

Client agnosticism is a required architectural property, but not a sufficient product thesis. Eneo may
eventually expose its own native knowledge to other clients over MCP. Ladan must still earn its place
through operational depth, reuse, and advanced capabilities.

## Mission

> Acquire, govern, evaluate, and serve important organizational knowledge and data once, then make it
> safely usable from any authorized AI client.

## Positioning

**Eneo** is the democratic AI platform where organizations create, govern, and use assistants.

**Ladan** is the power-user knowledge and data layer behind assistants and agents. It operates durable
sources, retrieval, structured-data tools, quality, access, and publication independently of any one
client.

**OpenWebUI, coding clients, and other agents** are first-class consumers. Eneo receives the richest
native integration, but Ladan's core semantics and authorization must never depend on Eneo.

## The portfolio boundary

| Responsibility                                           | Eneo                            | Ladan                     |
| -------------------------------------------------------- | ------------------------------- | ------------------------- |
| Assistant creation, persona, chat, memory                | Owns                            | Does not own              |
| Spaces, users, collaboration, Skills, workflows          | Owns                            | Does not own              |
| Simple documents or a simple website for one assistant   | Default owner                   | Optional                  |
| Shared organizational knowledge                          | Consumes                        | Owns                      |
| Production crawling, feeds, open data, curated knowledge | Consumes                        | Owns                      |
| Retrieval, reranking, cited synthesis, evaluation        | Calls tools                     | Owns                      |
| Durable tabular datasets and controlled SQL              | Calls tools                     | Owns                      |
| Source authority, sensitivity, lineage, freshness        | Uses enforced results           | Owns                      |
| Cross-client publication and access                      | One client and integration host | Owns service contract     |
| Model-facing orchestration during a chat turn            | Owns                            | Supplies bounded tools    |
| Knowledge operations                                     | Shows relevant service state    | Owns power-user workspace |

OpenWebUI and coding clients do not sit below Eneo in this model. They attach to the same Ladan service
through the best standards-based surface they support: native MCP first, with an OpenAPI projection or
small adapter only where the host requires it.

## Placement rule: Eneo-native or Ladan?

Assistant-local knowledge is the default. A service belongs in Ladan when at least two of the following
are true:

- More than one assistant or client consumes it.
- Acquisition must run on a schedule or meet a freshness objective.
- Retrieval needs hybrid search, reranking, multi-step retrieval, or measured quality.
- The content includes structured data that needs SQL or another controlled compute runtime.
- Authority, sensitivity, lineage, or audience policy materially affects what can be returned.
- A long-term knowledge steward owns it independently of an assistant.
- The service must survive replacing or adding an AI client.
- Its cost, usage, or answer quality must be observable as a separate operational unit.

Examples:

| Need                                                         | Default home | Reason                                  |
| ------------------------------------------------------------ | ------------ | --------------------------------------- |
| Five PDFs for one Eneo assistant                             | Eneo         | Low lifecycle and reuse burden          |
| One small website for one assistant                          | Eneo         | The simple path should remain simple    |
| Municipal policy corpus used by Eneo and Claude Code         | Ladan        | Shared, governed, client-independent    |
| Scheduled crawl with change detection and failed-page review | Ladan        | Production source lifecycle             |
| One-off spreadsheet attached in chat                         | Client host  | Ephemeral user task                     |
| Recurring Kolada dataset queried from several clients        | Ladan        | Durable data service and controlled SQL |
| Assistant persona and internal approval workflow             | Eneo         | Assistant and workflow responsibility   |
| General-purpose prompt library                               | Client host  | Not a knowledge-service responsibility  |

## Canonical product object

The primary object is a **knowledge service** (`kunskapstjänst`), not a generic AI service.

A knowledge service contains:

- A purpose and intended audience.
- One or more durable knowledge spaces.
- Sources, acquisition policy, classification, and stewardship.
- A small set of explicit capabilities, such as retrieval, tabular querying, or monitoring.
- Success questions and evaluation evidence.
- Access policy and client channels.
- Health, freshness, cost, usage, and last verified delivery state.

It does not contain an assistant persona, conversation memory, general Skills, or a host-specific user
experience. Those remain in Eneo, OpenWebUI, or another client.

## Product principles

1. **Assistant-local first; graduate when justified.** Ladan is the advanced path, not an onboarding tax.
2. **One source of truth.** The same corpus must not be independently maintained in Eneo and Ladan.
   Migration ends with an explicit authority choice; permanent two-way mirroring is out of scope.
3. **Open core, thin adapters.** MCP and standard authorization define the core. Eneo and OpenWebUI
   integrations translate destination concepts at the edge.
4. **Plan before mutation.** Automation produces a typed preview, names every system it will change,
   requests approval, executes deterministically, verifies the result, and can undo its own work.
5. **Quality is part of publication.** A connection or successful crawl is not enough. The service must
   demonstrate that its clients select the right tools and return the expected sources.
6. **Power without ambient authority.** Planning may be read-only. Execution uses narrowly scoped,
   server-to-server credentials rather than handing a model a root management credential.
7. **Operational depth over feature breadth.** Ladan should be excellent at fewer durable services, not
   a collection of unrelated MCP demonstrations.
8. **Cuts are complete.** Ladan is not in production. Removed concepts are hard-removed with their UI,
   API shapes, schemas, documentation, and downstream usage; no compatibility shells remain.

## Relationship to Eneo's assistant composer

The canonical natural-language assistant composer belongs in Eneo. It should select the simplest
sufficient architecture:

1. The administrator describes the assistant's purpose, audience, knowledge, actions, and constraints.
2. Eneo plans native assistant, space, model, Skill, and access changes.
3. Eneo uses native knowledge unless the placement rule indicates a durable Ladan service.
4. A connected Ladan instance advertises its capabilities through ordinary read-only API or MCP tools.
5. The preview states what Eneo will create, what Ladan will create, who gains access, estimated cost,
   and how the result will be verified.
6. After approval, Eneo executes its changes and calls narrowly scoped Ladan commands server-to-server.
7. Verification runs through the actual Eneo assistant, not only against Ladan's retrieval endpoint.

Ladan may expose the same planning and execution commands through its own operator console, management
API, and OpenWebUI-compatible surface. It does not own the universal assistant-building conversation.

## Capability disposition

### Core: keep and invest

These capabilities directly support the charter and should become simpler, deeper, and more visible at
the knowledge-service level.

| Capability                                           | Decision | Direction                                                                                                                                                 |
| ---------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web crawling and sitemaps                            | Keep     | Separate the production-source promise from Eneo's simple crawler: schedules, boundaries, conditional requests, change detection, failures, and freshness |
| Feeds, e-services, open data, push ingestion         | Keep     | Treat them as acquisition connectors for durable services                                                                                                 |
| Curated knowledge                                    | Keep     | Add stewardship, review, approval, and version evidence                                                                                                   |
| Durable files and source originals                   | Keep     | Preserve provenance and reproducibility; avoid duplicating a client host's generic attachment store                                                       |
| Hybrid search and reranking                          | Keep     | Make measured quality and graceful degradation the product, not a long list of knobs                                                                      |
| Browse, exact-document retrieval, citations, lineage | Keep     | These are the verification surface shared by every client                                                                                                 |
| Evaluation and knowledge-gap analysis                | Keep     | Move them into each knowledge service's quality journey and initial publication flow                                                                      |
| Durable tabular datasets with DuckDB                 | Keep     | Position as a controlled data-service capability, available to every authorized client                                                                    |
| Authority, sensitivity, and access policy            | Keep     | Add scoped stewardship and prove enforcement through channel tests                                                                                        |
| Grants, OAuth, per-user policy, audit                | Keep     | Hide credential mechanics from ordinary operators while preserving the security boundary                                                                  |
| Eneo, OpenWebUI, and direct MCP channels             | Keep     | Treat all as channels over the same service; verify actual behavior per channel                                                                           |
| Cost, usage, health, and freshness                   | Keep     | Consolidate around the service instead of requiring navigation across system pages                                                                        |

### Simplify and consolidate

| Current surface                                                                | Decision    | Proposed simplification                                                                                                                                                                  |
| ------------------------------------------------------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI-tjänster` and generic `Beteende`                                           | Narrow      | Rename around knowledge services and capabilities. Ladan does not own assistant behavior                                                                                                 |
| Collections, grants, endpoints, sources as peer navigation                     | Demote      | Keep as advanced technical views. The service is the normal entry point                                                                                                                  |
| Insights, evaluations, costs, sessions, and source health as separate journeys | Consolidate | Present the actionable subset on the service's Quality and Operations sections                                                                                                           |
| Large default knowledge tool surfaces                                          | Reduce      | Default to a stable, compact retrieval contract; enable specialized packs explicitly                                                                                                     |
| Management MCP with roughly 180 CRUD tools                                     | Narrow      | Stop treating raw administration as a primary product. Prefer high-level plan, apply, verify, migrate, and repair operations; retain low-level commands only for explicit administration |
| Gateway composition                                                            | Simplify    | Keep simple aggregation only where clients need one endpoint; remove executable orchestration from the gateway                                                                           |
| Prompt recipes                                                                 | Narrow      | Keep generated tool steering and recipes inseparable from a Ladan capability. General prompt libraries belong to Eneo Skills or the client host                                          |
| Integration hubs                                                               | Fold inward | Connection administration remains technical; normal publishing happens from a knowledge service channel                                                                                  |

### Optional capability packs: keep out of the core journey

These may be valuable, but they must not expand the default mental model or tool surface.

| Capability                                    | Decision                | Admission rule                                                                                     |
| --------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------- |
| `deep_retrieve`, `overview`, `research`       | Advanced retrieval pack | Retain only with measured quality or client-simplicity benefit over compact retrieval              |
| Public-sector DCAT publication and harvesting | Public-data pack        | Strong municipal differentiation; optional for deployments that do not publish data                |
| E-service and feed-specific search tools      | Source packs            | Enable only when the service contains those source types                                           |
| Durable audio transcription into knowledge    | Media-ingest pack       | Keep when the output becomes a governed source; do not compete as a generic chat transcription app |
| Temporary tabular file analysis               | Data-tools pack         | Keep a narrow `inspect` and read-only `query` surface where client hosts cannot provide it safely  |
| File bridge adapters                          | Host adapter            | Retain only while a supported host cannot pass signed file references directly                     |

### Remove or stop expanding

These capabilities dilute the product boundary or duplicate the client host. Removal is the default;
retention requires concrete usage evidence and a new charter-level justification.

| Capability                                                           | Decision         | Reason                                                                                                                           |
| -------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Public completion/chat endpoints                                     | Remove           | Eneo, OpenWebUI, and coding clients own chat. Replace quickstart chat with a service verification console                        |
| Generic assistant creation in Ladan                                  | Do not build     | Assistant composition belongs in Eneo or the chosen client host                                                                  |
| Persona, memory, general Skills, workflow automation                 | Do not build     | Direct overlap with Eneo's core mission                                                                                          |
| General prompt marketplace/catalog                                   | Remove           | Keep only capability-bound steering; general prompts belong to hosts                                                             |
| OpenWebUI model administration from Ladan chat                       | Remove           | Ladan should publish knowledge services, not operate another product's model catalogue                                           |
| QuickJS `run_code` as a general orchestration product                | Remove           | Clients and coding agents already orchestrate tools; the sandbox adds security and product weight unrelated to durable knowledge |
| Code-mode MCP gateways                                               | Remove           | Preserve standards-based tools and simple discovery; do not embed a second agent runtime in the knowledge layer                  |
| Generic file Q&A and summarization                                   | Remove from core | Hosts can reason over attachments; retain only specialized tabular or durable-ingest capabilities                                |
| Session-scoped audio workbench                                       | Remove from core | Durable transcript ingestion may remain optional; generic transcription is a separate product                                    |
| `ask_user` and demonstration MCP Apps in production product language | Remove           | Elicitation and presentation belong to the client host; retain protocol fixtures only in development                             |
| Permanent Eneo-Ladan two-way corpus sync                             | Do not build     | It creates two authorities, conflict resolution, and invisible drift                                                             |
| New client-specific behavior in core MCP or auth paths               | Do not build     | Adapters may translate; the core remains vendor-neutral                                                                          |

## Required journeys

### 1. Create a knowledge service directly

The operator states the purpose and success questions, connects or imports sources, confirms
classification, reviews expected cost, runs an initial evaluation, and publishes to one or more clients.
The journey uses outcomes and source responsibilities, not collections, grants, and endpoints.

### 2. Graduate an Eneo assistant's knowledge

Eneo or Ladan inventories native Eneo knowledge, previews what can be imported with original bytes and
provenance, detects duplicates, creates a Ladan knowledge service, runs the assistant's success
questions, then explicitly switches knowledge authority. Existing Eneo knowledge is detached only after
successful verification and approval.

### 3. Add another client

An operator opens a service, selects OpenWebUI or direct MCP, sees the exact reachable capabilities and
audience, approves the new channel, and receives a verified launch result. No recrawl or re-embedding is
required.

### 4. Operate and improve

The service page answers: Is the source current? Are important questions answered? Which clients use it?
Did those clients call the intended tools? What changed? Who must act? How much did it cost?

## Release gates and success measures

The roadmap is succeeding when:

- A new knowledge service reaches a verified client channel in a median of less than 15 minutes after
  its required sources are available.
- Every published service begins with at least five success questions or an explicit recorded waiver.
- At least 90% of active channels have a successful end-to-end verification within the previous seven
  days.
- Every core capability works through direct MCP and is covered by at least one non-Eneo consumer test.
- OpenWebUI remains a release-gated integration for applicable service capabilities.
- At least half of active Ladan services are either consumed by multiple clients or use two qualifying
  advanced characteristics from the placement rule. If not, Ladan is not earning its operational cost.
- Ordinary operators can create and operate services without directly handling collections, grants,
  endpoints, tool approval, or bearer rotation.
- No feature is added solely because Eneo lacks it at the time of planning.

## Near-term roadmap

1. **Approve the charter and inventory actual usage.** Instrument or inspect which current templates,
   tools, prompts, and chat/file surfaces are used. Usage evidence can rescue a proposed cut, but sunk
   implementation cost cannot.
2. **Rename and narrow the primary object.** Move from generic AI services and behavior to knowledge
   services and explicit capabilities. Make technical resources subordinate.
3. **Build channel conformance.** Verify tool selection, expected sources, citations, identity, and file
   handoff through real Eneo, OpenWebUI, and direct MCP clients.
4. **Add runtime capability negotiation.** Connected hosts advertise what they can actually support;
   experimental SSO and file paths are gated rather than assumed.
5. **Build Eneo graduation.** Import, evaluate, switch authority, and roll back without manual corpus
   reconstruction.
6. **Move success questions into creation.** Turn evaluation from an expert destination into the proof
   that a service is ready.
7. **Add knowledge stewardship.** Introduce scoped owners, reviewers, approval evidence, and freshness
   responsibility without adding multi-tenancy to Ladan.
8. **Execute complete removals.** Delete out-of-charter UI, routes, schemas, templates, docs, and tests in
   coherent slices. Do not preserve hollow compatibility shapes.

## Decision checklist for every proposed feature

Before work starts, answer:

1. Does this operate durable knowledge or data independently of one assistant?
2. Does it improve acquisition, governance, quality, computation, access, or cross-client delivery?
3. Would it still belong in Ladan if Eneo implemented a basic version tomorrow?
4. Can it be expressed through a vendor-neutral core with host behavior confined to an adapter?
5. Is the operational and security cost proportionate to demonstrated user value?
6. What existing surface becomes simpler or removable when this lands?

If the answer to questions 1 through 4 is mostly no, build it in Eneo, OpenWebUI, a separate MCP server,
or not at all.

## Explicit non-goals

- Becoming the primary place where ordinary users create or chat with assistants.
- Matching Eneo or OpenWebUI feature for feature.
- Owning user collaboration, conversation history, persona, memory, or general workflows.
- Becoming a generic MCP tool marketplace or execution host.
- Requiring Ladan for standard Eneo deployments.
- Treating previously built functionality as a reason to keep it.

## Charter review

Review this charter when one of these occurs:

- Eneo exposes native knowledge externally over MCP.
- A major client adds or removes native support for MCP, file references, or per-user authorization.
- Usage shows that a proposed optional pack is becoming a primary reason organizations deploy Ladan.
- More than half of roadmap work falls outside the placement rule.
- Operating Ladan costs more than the measurable reuse, quality, or governance benefit it provides.

Changes to the charter should describe both the new responsibility and what Ladan will stop doing in
exchange. Product scope may move, but it must not only expand.
