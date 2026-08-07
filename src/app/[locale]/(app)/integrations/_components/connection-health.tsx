import { CircleCheck, CircleSlash, KeyRound, TriangleAlert } from "lucide-react";
import { getTranslations } from "next-intl/server";

import type { ConnectionProbe } from "@/lib/integrations/connection-probe";

/**
 * Live health of one stored integration connection, rendered under its card
 * header. The point is that "this connection exists" and "this connection
 * works" are different facts: a key revoked in the downstream instance leaves
 * the row looking healthy right up until a publish fails on it. Probing on
 * render makes the credential state visible where the operator can fix it, and
 * names the fix rather than the HTTP status.
 *
 * Copy comes from the shared `Integrations.health` namespace so both vendor
 * pages read identically. Server component — the probe is a server-side call.
 */
export async function ConnectionHealth({
  probe,
  vendorLabel,
}: {
  probe: ConnectionProbe;
  vendorLabel: string;
}) {
  const t = await getTranslations("Integrations.health");

  if (probe.ok) {
    return (
      <p className="text-muted-foreground flex items-center gap-1.5 text-[12px]">
        <CircleCheck className="text-success size-3.5 shrink-0" aria-hidden />
        <span>
          {probe.destinations === undefined
            ? t("okPlain", { vendor: vendorLabel })
            : t("ok", { vendor: vendorLabel, count: probe.destinations })}
        </span>
      </p>
    );
  }

  const Icon =
    probe.reason === "unauthorized"
      ? KeyRound
      : probe.reason === "unreachable"
        ? CircleSlash
        : TriangleAlert;

  return (
    <div className="border-destructive/30 bg-destructive/5 grid gap-1 rounded-md border px-3 py-2">
      <p className="text-destructive flex items-center gap-1.5 text-[12px] font-medium">
        <Icon className="size-3.5 shrink-0" aria-hidden />
        {t(`${probe.reason}.title`, { vendor: vendorLabel })}
      </p>
      <p className="text-muted-foreground pl-5 text-[12px] leading-relaxed">
        {t(`${probe.reason}.fix`, { vendor: vendorLabel })}
      </p>
    </div>
  );
}
