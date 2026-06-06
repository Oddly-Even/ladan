/**
 * The ordered adapter registry. Forward order is the create/update dependency
 * order (a resource appears after everything it references): provider
 * credentials → models → collections → crawl sources → mcp servers →
 * completion endpoints → api keys.
 * apply() walks this order for create/update and the reverse for delete.
 *
 * The registry is heterogeneous (each adapter has its own TSpec/TActual); the
 * plan/apply engine drives them generically, so the element type is loosened to
 * `any` here on purpose.
 */
import type { ResourceAdapter } from "./resource-adapter";
import { providerCredentialsAdapter } from "./adapters/provider-credentials";
import {
  embeddingModelsAdapter,
  completionModelsAdapter,
  rerankModelsAdapter,
  transcriptionModelsAdapter,
} from "./adapters/models";
import { collectionsAdapter } from "./adapters/collections";
import { crawlSourcesAdapter } from "./adapters/crawl-sources";
import { dataSourcesAdapter } from "./adapters/data-sources";
import { mcpServersAdapter } from "./adapters/mcp-servers";
import { completionEndpointsAdapter } from "./adapters/completion-endpoints";
import { apiKeysAdapter } from "./adapters/api-keys";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyResourceAdapter = ResourceAdapter<any, any>;

export const ENGINE_ADAPTERS: AnyResourceAdapter[] = [
  providerCredentialsAdapter,
  embeddingModelsAdapter,
  completionModelsAdapter,
  rerankModelsAdapter,
  transcriptionModelsAdapter,
  collectionsAdapter,
  crawlSourcesAdapter,
  dataSourcesAdapter,
  mcpServersAdapter,
  completionEndpointsAdapter,
  apiKeysAdapter,
];
