"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { setupOpenWebUiConnectionAction } from "@/app/actions/openwebui";

/**
 * Re-run (or first-run) the reverse-direction setup for a connection: callback
 * key + file bridge + valves + forward-headers + default knowledge commands.
 * The setup wizard runs this best-effort at create time, so a connection whose
 * setup failed has no callback key and can't push the curated extras. This is
 * the retry affordance, shown on the card only while the connection is not yet
 * set up (`owui_config` absent).
 */
export function SetupConnectionButton({ connectionId }: { connectionId: string }) {
  const t = useTranslations("OpenWebUI.page");
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);

  async function onClick() {
    setSubmitting(true);
    try {
      await setupOpenWebUiConnectionAction(connectionId);
      toast.success(t("setupToastDone"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("setupToastFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Button size="sm" variant="outline" onClick={onClick} disabled={submitting}>
      {submitting ? t("setupRunning") : t("setupButton")}
    </Button>
  );
}
