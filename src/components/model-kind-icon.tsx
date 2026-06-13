import type { LucideIcon, LucideProps } from "lucide-react";
import {
  ArrowDownWideNarrow,
  AudioLines,
  FlaskConical,
  Lightbulb,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  Wallet,
  Waypoints,
} from "lucide-react";

import { featureKeyForScope, type CapScope } from "@/lib/usage/cost-caps-core";
import type { FeatureGroup, FeatureKey } from "@/lib/usage/features";
import type { ModelKind } from "@/lib/usage/types";

/**
 * One icon per model kind, shared by every surface that labels a kind
 * (providers sections, /usage cost table, cap dialog) so the visual
 * vocabulary can't drift. Waypoints = points in vector space,
 * ArrowDownWideNarrow = sort-by-relevance, AudioLines = waveform in.
 */
export const MODEL_KIND_ICONS: Record<ModelKind, LucideIcon> = {
  completion: MessageSquare,
  embedding: Waypoints,
  rerank: ArrowDownWideNarrow,
  transcription: AudioLines,
};

export function ModelKindIcon({ kind, ...props }: { kind: ModelKind } & LucideProps) {
  const Icon = MODEL_KIND_ICONS[kind];
  return <Icon {...props} />;
}

/**
 * One icon per feature group, shared by the /usage feature breakdown + the
 * feature toggle/cap controls so the vocabulary can't drift.
 */
export const FEATURE_ICONS: Record<FeatureGroup, LucideIcon> = {
  indexing: Waypoints,
  retrieval: MessageSquare,
  "operator-assist": Sparkles,
  insights: Lightbulb,
  evaluations: ArrowDownWideNarrow,
  playground: FlaskConical,
  groundedness: ShieldCheck,
};

export function FeatureIcon({ feature, ...props }: { feature: FeatureGroup } & LucideProps) {
  const Icon = FEATURE_ICONS[feature];
  return <Icon {...props} />;
}

const FEATURE_KEY_ICONS: Record<FeatureKey, LucideIcon> = {
  "operator-assist": Sparkles,
  insights: Lightbulb,
  groundedness: ShieldCheck,
  playground: FlaskConical,
};

/**
 * Cap-scope variant: the deployment-wide "total" scope gets a wallet, model-kind
 * scopes reuse the model-kind icon, and `feature:*` scopes get the feature icon.
 */
export function CapScopeIcon({ scope, ...props }: { scope: CapScope } & LucideProps) {
  const featureKey = featureKeyForScope(scope);
  const Icon = featureKey
    ? FEATURE_KEY_ICONS[featureKey]
    : scope === "total"
      ? Wallet
      : MODEL_KIND_ICONS[scope as ModelKind];
  return <Icon {...props} />;
}
