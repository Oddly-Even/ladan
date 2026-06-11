import type { LucideIcon, LucideProps } from "lucide-react";
import { ArrowDownWideNarrow, AudioLines, MessageSquare, Wallet, Waypoints } from "lucide-react";

import type { CapScope } from "@/lib/usage/cost-caps-core";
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

/** Cap-scope variant: the deployment-wide "total" scope gets a wallet. */
export function CapScopeIcon({ scope, ...props }: { scope: CapScope } & LucideProps) {
  const Icon = scope === "total" ? Wallet : MODEL_KIND_ICONS[scope];
  return <Icon {...props} />;
}
