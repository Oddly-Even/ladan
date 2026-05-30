"use client";

import { useEffect, useState } from "react";

import { getModelAvailabilityAction } from "@/app/actions/providers";

export type ModelAvailability = {
  hasCompletionModel: boolean;
  hasRerankModel: boolean;
};

/**
 * Self-fetch whether a completion (judge) model and a rerank model are
 * registered. Used to gate the `deep_retrieve` toggle uniformly across every
 * template entry point (create picker, collection-attach, edit panel) without
 * threading model lists through each one. Returns `null` until loaded — treat
 * that as "unknown" (don't gate yet) to avoid a flash of disabled state.
 *
 * Pass `enabled = false` to skip the fetch entirely (the hook is called
 * unconditionally per React rules, but only the deep_retrieve field needs it).
 */
export function useModelAvailability(enabled: boolean): ModelAvailability | null {
  const [availability, setAvailability] = useState<ModelAvailability | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    getModelAvailabilityAction()
      .then((result) => {
        if (active) setAvailability(result);
      })
      .catch(() => {
        // Leave null — the toggle stays enabled and save-time validation
        // (materialize) remains the backstop.
      });
    return () => {
      active = false;
    };
  }, [enabled]);

  return availability;
}

/**
 * Decide whether the `deep_retrieve` toggle must be disabled: it needs both a
 * judge (completion) model and a rerank model. Returns a `reason` so the
 * caller can pick the matching i18n hint with a literal key. While
 * availability is still loading (`null`), don't gate.
 */
export type DeepRetrieveGate = {
  disabled: boolean;
  reason: "completion" | "rerank" | null;
};

export function deepRetrieveGate(
  isDeepRetrieve: boolean,
  availability: ModelAvailability | null,
): DeepRetrieveGate {
  if (!isDeepRetrieve || availability == null) return { disabled: false, reason: null };
  if (!availability.hasCompletionModel) return { disabled: true, reason: "completion" };
  if (!availability.hasRerankModel) return { disabled: true, reason: "rerank" };
  return { disabled: false, reason: null };
}
