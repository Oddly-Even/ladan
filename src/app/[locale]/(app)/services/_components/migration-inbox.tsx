"use client";

/**
 * The migration inbox on /services: one button imports every safe legacy
 * delivery as a migrated service (idempotent); blocked grants are listed with
 * the exact reason so the operator can narrow them and adopt. Existing
 * deliveries keep working untouched either way.
 */
import { useState } from "react";
import { ArrowRight, Import, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Link, useRouter } from "@/i18n/navigation";
import { migrateEligibleServicesAction } from "@/app/actions/services";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import type { MigrationBlockReason } from "@/lib/services/migration";
import type { CandidateChannel } from "@/lib/services/candidates";

export function MigrateEligibleButton({ count }: { count: number }) {
  const t = useTranslations("Services.migrationInbox");
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  function run() {
    if (busy) return;
    setBusy(true);
    void (async () => {
      try {
        const result = await migrateEligibleServicesAction();
        toast.success(t("migrated", { count: result.migrated.length }));
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(false);
      }
    })();
  }

  return (
    <Button size="sm" variant="outline" onClick={run} disabled={busy}>
      {busy ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
      ) : (
        <Import className="size-3.5" aria-hidden />
      )}
      {t("migrateCta", { count })}
    </Button>
  );
}

export function BlockedGrantRow({
  apiKeyId,
  name,
  reasons,
  channels,
}: {
  apiKeyId: string;
  name: string;
  reasons: MigrationBlockReason[];
  channels: CandidateChannel[];
}) {
  const t = useTranslations("Services.migrationInbox");
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
      <div className="grid min-w-0 gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-[13.5px] font-medium">{name}</span>
          {reasons.map((reason) => (
            <StatusBadge key={reason} tone="warning" indicator="none">
              {t(`reason.${reason}`)}
            </StatusBadge>
          ))}
        </div>
        {channels.length > 1 ? (
          <p className="text-muted-foreground text-[12px]">
            {t("detectedDeliveries", {
              deliveries: channels
                .map((channel) =>
                  channel.type === "integration"
                    ? channel.vendorLabel
                    : channel.type === "chat"
                      ? channel.name
                      : t("directMcp"),
                )
                .join(", "),
            })}
          </p>
        ) : null}
      </div>
      <Link
        href={`/api-keys/${apiKeyId}?tab=access`}
        className="text-brand inline-flex shrink-0 items-center gap-1 text-[12.5px] font-medium underline-offset-4 hover:underline"
      >
        {t("narrowGrant")}
        <ArrowRight className="size-3.5" aria-hidden />
      </Link>
    </li>
  );
}
