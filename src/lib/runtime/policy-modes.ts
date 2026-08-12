/**
 * The three-state inheritance vocabulary a service runtime policy uses per
 * model axis. A pure-constants module so `src/lib/db/schema.ts` can use it in a
 * column enum without importing the resolver (which pulls in the DB client).
 *
 * The states are distinct operator intents, not a nullable value:
 *
 *   - `inherit`  — follow the deployment default, including when it changes.
 *   - `disabled` — off for this service; the tools needing the model are not
 *                  emitted, even though a deployment default exists.
 *   - `pinned`   — this exact model, regardless of the deployment default.
 *
 * `disabled` is the one that a nullable model id could not express: it has to
 * be distinguishable from "not configured", or turning a feature off would read
 * as "use the default".
 */
export const RUNTIME_POLICY_MODES = ["inherit", "disabled", "pinned"] as const;

export type RuntimePolicyMode = (typeof RUNTIME_POLICY_MODES)[number];
