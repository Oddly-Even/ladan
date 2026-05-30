/**
 * Option lists threaded into the template parameter fields (create + edit).
 * Kept in a leaf module so both `template-picker-dialog` (create) and
 * `template-config-panel` (edit) can depend on the shared `param-fields/`
 * components without a circular import back through the picker.
 */
export type CollectionOption = {
  id: string;
  slug: string;
  name: string;
  embeddingModelId: string;
  modelName: string;
  dim: number;
  sourceCrawlTypes?: string[];
};

export type CompletionModelOption = {
  id: string;
  name: string;
  modelName: string;
  providerCredentialId: string;
};

export type EmbeddingModelOption = {
  id: string;
  name: string;
  modelName: string;
  dim: number;
  providerCredentialId: string;
};
