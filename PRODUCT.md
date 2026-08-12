# Product

## Register

product

## Platform

web

## Users

The primary user is a municipal knowledge operator — a Swedish public-sector employee responsible for what their organization's AI assistants know. They work in the console during office hours, are domain-expert but not necessarily technical, and read the UI in Swedish (formal but plain, _du_ not _ni_). Their job: point Ladan at sources (websites, documents, open data), curate knowledge spaces (kunskapsytor), and publish services their organization's AI clients consume — then trust it keeps itself fresh.

The secondary audience is IT administrators and integrators who wire MCP clients (Eneo, OpenWebUI, Claude, custom agents) to Ladan, manage deployment and credentials, and read the English docs and API surfaces. They touch the console for service channels, integrations, and system status rather than daily curation.

## Product Purpose

Ladan is a self-hosted knowledge service that turns websites, documents, and open data into AI-ready knowledge bases, served to any MCP-compatible client with citation-backed answers. It exists so organizations that cannot ship their content to a SaaS — municipalities foremost — still get first-class retrieval for their AI assistants. Success is an operator going from a URL to grounded, cited answers inside their AI tools in minutes, and the whole chain (källa → kunskapsyta → tjänst → kanal → användare) staying healthy without babysitting.

## Positioning

Your knowledge under your full control, served to any AI agent over the open MCP protocol. Every screen reinforces sovereignty and openness: the operator owns the data, the deployment, and the access — no vendor lock-in on either end.

## Brand Personality

Calm, competent, sovereign. The console is a warm-neutral, Linear-grade operator UI: paper-and-ink surfaces with a Falu-oxide-red wayfinding accent — Swedish craft heritage, not tech-vendor gloss. Tone is precise and reassuring; the interface projects "this system is under control" even when queues are deep and crawls are running. Swedish-first copy in sentence case; empty and zero states are written intentionally, never left as bare dashes.

## Anti-references

- **Generic SaaS dashboard** — no cream/gradient hero-metric templates, identical card grids, or marketing chrome inside the app.
- **Cold enterprise admin** — no grey Bootstrap/enterprise-Java density; surfaces are warm paper/ink, never careless cold grey.
- **AI-vendor chrome** — Ladan never looks like a skin of a model vendor's product; no sparkle-gradient "AI magic" styling. Integrations adapt to what the operator configured, never advertise a vendor.

## Design Principles

1. **The chain is the mental model.** Every surface orients the operator inside källa → kunskapsyta → åtkomst → verktyg. Wayfinding (the Falu-oxide accent, chain strips, scope chips) exists to answer "where am I and what feeds what".
2. **Design serves the work.** Density, tables, and forms are tuned for repeated operator sessions, not first impressions. No decoration that costs scan speed.
3. **Trust through visibility.** State is never hidden: source health, queue depth, costs, and access reach are always inspectable, and zero states explain what absence means.
4. **Sovereignty made tangible.** Screens show where data lives, who can reach it, and over which open protocol — control is a visible property, not a claim.
5. **Vendor-neutral to the bone.** Downstream tools appear only when configured; no hardcoded vendor assumptions in flows, copy, or iconography.

## Accessibility & Inclusion

WCAG 2.2 AA is a hard requirement — Swedish public-sector deployments fall under EN 301 549 / DOS-lagen, and a11y regressions on operator-facing surfaces are a review blocker. Body text ≥4.5:1 contrast in both themes, full keyboard operability, visible focus rings, and `prefers-reduced-motion` alternatives for all animation. Light and dark themes are both first-class.
