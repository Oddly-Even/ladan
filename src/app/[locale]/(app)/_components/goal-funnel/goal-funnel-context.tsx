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

type GoalFunnelContextValue = { canUse: boolean; open: () => void };

const GoalFunnelContext = createContext<GoalFunnelContextValue | null>(null);

export function GoalFunnelProvider({
  inputs,
  children,
}: {
  inputs: GoalFunnelInputs;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const openFunnel = useCallback(() => {
    if (inputs.canUse) setOpen(true);
  }, [inputs.canUse]);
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
          onOpenChange={setOpen}
          availableModels={inputs.availableModels}
          defaultEmbeddingModelId={inputs.defaultEmbeddingModelId}
          reachTargets={inputs.reachTargets}
          completionModels={inputs.completionModels}
        />
      ) : null}
    </GoalFunnelContext.Provider>
  );
}

/** Safe no-op default when no provider is in scope (canUse=false deployments). */
export function useGoalFunnel(): GoalFunnelContextValue {
  return useContext(GoalFunnelContext) ?? { canUse: false, open: () => {} };
}
