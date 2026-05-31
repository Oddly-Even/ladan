/**
 * Re-exported row types so callers don't have to import drizzle's
 * `InferSelectModel` everywhere.
 */
import type { InferSelectModel } from "drizzle-orm";
import {
  collection,
  completionModel,
  crawlRun,
  crawlSource,
  embeddingModel,
  providerCredential,
  rerankModel,
  resourceTag,
  sourceDocument,
  transcriptionModel,
} from "@/lib/db/schema";

export type ProviderCredentialRow = InferSelectModel<typeof providerCredential>;
export type EmbeddingModelRow = InferSelectModel<typeof embeddingModel>;
export type CompletionModelRow = InferSelectModel<typeof completionModel>;
export type RerankModelRow = InferSelectModel<typeof rerankModel>;
export type TranscriptionModelRow = InferSelectModel<typeof transcriptionModel>;
export type CollectionRow = InferSelectModel<typeof collection>;
export type CrawlSourceRow = InferSelectModel<typeof crawlSource>;
export type CrawlRunRow = InferSelectModel<typeof crawlRun>;
export type PageRow = InferSelectModel<typeof sourceDocument> & {
  url: string;
  fetchedAt: Date;
};
export type ResourceTagRow = InferSelectModel<typeof resourceTag>;

export type ProviderKind = ProviderCredentialRow["kind"];
