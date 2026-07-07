"use client";

/**
 * Goal-funnel state, provided from the app layout so the outcome-first
 * "describe a goal → working in your chat tool" wizard can be opened from
 * anywhere (⌘K command, topbar launcher, dashboard CTA, collections dropdown)
 * at any deployment age — not gated on an empty dashboard. One wizard instance
 * is mounted here; every surface just calls `open()`.
 *
 * `canUse` is false when the deployment has no helper completion model or the
 * operator can't create collections — the launchers then don't render.
 */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { SpaceSetupWizard } from "../../collections/space-setup-wizard";
import type { GoalFunnelInputs } from "./inputs";

/**
 * Optional context the funnel is opened with. When set, the funnel's final step
 * preselects + locks this grant as the destination — used when launching from a
 * grant's detail page to build a space *for* that already-wired grant (the new
 * knowledge is attached to it instead of minting a new grant).
 */
export type GoalFunnelTarget = { grantId: string; grantName: string };

type GoalFunnelContextValue = { canUse: boolean; open: (target?: GoalFunnelTarget) => void };

const GoalFunnelContext = createContext<GoalFunnelContextValue | null>(null);

export function GoalFunnelProvider({
  inputs,
  children,
}: {
  inputs: GoalFunnelInputs;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<GoalFunnelTarget | null>(null);
  const openFunnel = useCallback(
    (next?: GoalFunnelTarget) => {
      if (!inputs.canUse) return;
      setTarget(next ?? null);
      setOpen(true);
    },
    [inputs.canUse],
  );
  // Clear the target whenever the dialog closes so a later plain open() doesn't
  // inherit a stale grant.
  const onOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    if (!next) setTarget(null);
  }, []);
  const value = useMemo(
    () => ({ canUse: inputs.canUse, open: openFunnel }),
    [inputs.canUse, openFunnel],
  );

  return (
    <GoalFunnelContext.Provider value={value}>
      {children}
      {inputs.canUse ? (
        <SpaceSetupWizard
          open={open}
          onOpenChange={onOpenChange}
          availableModels={inputs.availableModels}
          defaultEmbeddingModelId={inputs.defaultEmbeddingModelId}
          completionModels={inputs.completionModels}
          defaultCompletionModelId={inputs.defaultCompletionModelId}
          reachTargets={inputs.reachTargets}
          goalExamples={inputs.goalExamples}
          target={target}
        />
      ) : null}
    </GoalFunnelContext.Provider>
  );
}

/** Safe no-op default when no provider is in scope (canUse=false deployments). */
export function useGoalFunnel(): GoalFunnelContextValue {
  return useContext(GoalFunnelContext) ?? { canUse: false, open: () => {} };
}
