"use client";

/**
 * The brief's action row — ≤3 buttons, at most one primary (near-black; Falu
 * is never a button fill). Maps each composed `BriefAction.behavior` onto its
 * real mechanism: the goal-funnel wizard, the source-type picker, the queue
 * retry action, the tracking toggle, the persondata dialog, or a plain link.
 */
import { useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Link, useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { setQueryTrackingAction } from "@/app/actions/instance-settings";
import type { BriefAction } from "@/lib/brief/types";
import type { EmbeddingModelOption } from "@/lib/providers/embedding-models";
import { useGoalFunnel } from "../goal-funnel/goal-funnel-context";
import { AddSourceTypePicker, type AddSourceHandle } from "../add-source-type-picker";
import type { AvailableCollection } from "../../collections/[slug]/new-source-dialog";
import { BriefTrackingDialog } from "./brief-tracking-dialog";
import { BriefRetryDialog } from "./brief-retry-dialog";

export type BriefAddSourceProps = {
  availableCollections: AvailableCollection[];
  embeddingModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
};

export function BriefActions({
  actions,
  addSource,
}: {
  actions: BriefAction[];
  addSource: BriefAddSourceProps | null;
}) {
  const t = useTranslations("Brief");
  const router = useRouter();
  const { canUse: canUseFunnel, open: openFunnel } = useGoalFunnel();
  const pickerRef = useRef<AddSourceHandle>(null);
  const [piiOpen, setPiiOpen] = useState(false);
  const [retryOpen, setRetryOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  // The wizard needs a helper model + create rights — without them the launcher
  // vanishes and the next action inherits the primary slot.
  const visible = actions.filter((a) => a.behavior.type !== "goalFunnel" || canUseFunnel);
  const primaryId = visible.find((a) => a.primary)?.id ?? visible[0]?.id ?? null;
  const needsPicker = visible.some((a) => a.behavior.type === "addSource") && addSource !== null;

  async function runEnableTracking(id: string) {
    setBusy(id);
    try {
      await setQueryTrackingAction({ enabled: true });
      toast.success(t("untracked.enabled"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("untracked.enableFailed"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      {visible.map((action) => {
        const variant = action.id === primaryId ? "default" : "outline";
        switch (action.behavior.type) {
          case "href":
            return (
              <Button
                key={action.id}
                variant={variant}
                nativeButton={false}
                render={<Link href={action.behavior.href} />}
              >
                {action.label}
              </Button>
            );
          case "goalFunnel":
            return (
              <Button key={action.id} variant={variant} onClick={() => openFunnel()}>
                <Sparkles data-icon="inline-start" />
                {action.label}
              </Button>
            );
          case "addSource":
            return (
              <Button
                key={action.id}
                variant={variant}
                disabled={!needsPicker}
                onClick={() => pickerRef.current?.openPicker()}
              >
                {action.label}
              </Button>
            );
          case "retryJobs":
            // Confirm-first: the dialog shows exactly which jobs the batch
            // touches before anything runs.
            return (
              <Button key={action.id} variant={variant} onClick={() => setRetryOpen(true)}>
                {action.label}
              </Button>
            );
          case "enableTracking":
            return (
              <Button
                key={action.id}
                variant={variant}
                disabled={busy === action.id}
                onClick={() => runEnableTracking(action.id)}
              >
                {action.label}
              </Button>
            );
          case "piiDialog":
            return (
              <Button key={action.id} variant={variant} onClick={() => setPiiOpen(true)}>
                {action.label}
              </Button>
            );
        }
      })}
      {needsPicker && addSource ? (
        <AddSourceTypePicker
          ref={pickerRef}
          hideTrigger
          availableCollections={addSource.availableCollections}
          embeddingModels={addSource.embeddingModels}
          defaultEmbeddingModelId={addSource.defaultEmbeddingModelId}
        />
      ) : null}
      <BriefTrackingDialog open={piiOpen} onOpenChange={setPiiOpen} />
      <BriefRetryDialog open={retryOpen} onOpenChange={setRetryOpen} />
    </div>
  );
}
