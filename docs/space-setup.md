# Advanced knowledge-package setup

The standard operator journey starts at `/services/new`. A service creates or
reuses knowledge, accepts documents, defines behaviour, selects a destination,
and publishes through one service-owned flow.

The collection and source registries remain an advanced way to build reusable
knowledge packages. They deliberately stop after knowledge creation: they do
not create or widen grants, provision endpoints, or connect an external tool.
To deliver a package, attach it to a service and publish from the service page.

The proposal commands in `src/lib/commands/space-setup.ts` may still help a
technical operator or management MCP client suggest a collection and source
set. Applying a proposal creates only the knowledge package. Delivery intent,
least-privilege grants, access acknowledgment, synchronization, testing, and
repair belong to the Service aggregate.

The former goal-funnel UI, split-button launchers, and its grant/endpoint phases
were removed so Ladan has one normal delivery workflow.
