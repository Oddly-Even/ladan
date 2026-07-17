"use client";

import { useState } from "react";
import { ExternalLink, Eye, MoreHorizontal } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Link } from "@/i18n/navigation";
import { ServiceChip } from "@/app/[locale]/(app)/_components/service-refs";
import type { AuditTableRow } from "./audit-table";

/**
 * Per-row "⋯" menu: opens the detail modal and (when the row has a plane-2
 * trace) deep-links into Langfuse. The dialog open-state lives here so each
 * row owns its own modal.
 */
export function AuditRowActions({ row }: { row: AuditTableRow }) {
  const t = useTranslations("Audit");
  const [open, setOpen] = useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="icon-sm" aria-label={t("rowActions")}>
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setOpen(true)}>
            <Eye />
            {t("showEvent")}
          </DropdownMenuItem>
          {row.traceUrl ? (
            <DropdownMenuItem
              // External Langfuse URL (plane 2) — a real anchor in a new tab,
              // not the in-app i18n Link.
              render={<a href={row.traceUrl} target="_blank" rel="noopener noreferrer" />}
            >
              <ExternalLink />
              {t("openTrace")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          {open ? <AuditEventDetail row={row} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function AuditEventDetail({ row }: { row: AuditTableRow }) {
  const t = useTranslations("Audit");
  const tCommon = useTranslations("Common");
  const format = useFormatter();

  // Only render fields that actually apply to this event — an admin action has
  // no session / source IP / tool; an MCP call has no target name unless we
  // resolved it. Everything optional is conditionally mounted.
  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-mono text-sm">{row.action}</DialogTitle>
        <DialogDescription>
          {format.dateTime(new Date(row.ts), { dateStyle: "full", timeStyle: "medium" })}
        </DialogDescription>
      </DialogHeader>

      <dl className="grid gap-0 text-[13px]">
        <Field label={t("dialog.result")}>
          <span className="grid gap-1">
            <Badge variant={row.result === "ok" ? "secondary" : "destructive"} className="w-fit">
              {t(`result.${row.result}`)}
            </Badge>
            {row.errorMessage ? (
              <span className="text-destructive font-mono text-[11px] break-words">
                {row.errorMessage}
              </span>
            ) : null}
          </span>
        </Field>

        <Field label={t("dialog.actor")}>
          <span className="grid gap-1">
            {row.actorName ? (
              <span className="flex items-center gap-1.5">
                <span className="text-foreground font-medium">{row.actorName}</span>
                {row.actorIsSelf ? (
                  <Badge variant="soft" className="h-4 px-1.5 text-[10px]">
                    {tCommon("you")}
                  </Badge>
                ) : null}
              </span>
            ) : null}
            <Badge variant="secondary" className="w-fit">
              {t(`actorKind.${row.actorKind}`)}
            </Badge>
            {row.actorRef ? (
              row.actorHref ? (
                <ResourceLink href={row.actorHref} mono>
                  {row.actorRef}
                </ResourceLink>
              ) : (
                <Mono>{row.actorRef}</Mono>
              )
            ) : null}
            {/* The api-key actor is a service channel — name the service, keep
                the raw grant ref above for technical traceability. */}
            {row.actorService ? (
              <ServiceChip service={row.actorService} anchor="channels" className="w-fit" />
            ) : null}
          </span>
        </Field>

        {row.targetType ? (
          <Field label={row.targetTypeLabel ?? row.targetType}>
            <span className="grid gap-1">
              {row.targetHref ? (
                <ResourceLink href={row.targetHref}>{row.targetName ?? row.targetId}</ResourceLink>
              ) : row.targetName ? (
                <span>{row.targetName}</span>
              ) : null}
              {row.targetId && (row.targetName || !row.targetHref) ? (
                <Mono>{row.targetId}</Mono>
              ) : null}
              {row.targetService ? (
                <ServiceChip service={row.targetService} anchor="channels" className="w-fit" />
              ) : null}
            </span>
          </Field>
        ) : null}

        {row.toolName ? (
          <Field label={t("dialog.tool")}>
            <Mono>{row.toolName}</Mono>
          </Field>
        ) : null}

        {row.sessionRef ? (
          <Field label={t("dialog.session")}>
            <Mono>{row.sessionRef}</Mono>
          </Field>
        ) : null}

        {row.sourceIp ? (
          <Field label={t("dialog.sourceIp")}>
            <Mono>{row.sourceIp}</Mono>
          </Field>
        ) : null}

        {row.latencyMs != null ? (
          <Field label={t("dialog.latency")}>{`${format.number(row.latencyMs)} ms`}</Field>
        ) : null}

        {row.traceUrl ? (
          <Field label={t("dialog.trace")}>
            <a
              href={row.traceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand inline-flex w-fit items-center gap-1 underline-offset-4 hover:underline"
            >
              {t("openTrace")}
              <ExternalLink className="size-3" strokeWidth={1.75} />
            </a>
          </Field>
        ) : null}

        <Field label={t("dialog.eventId")}>
          <Mono>{row.seq}</Mono>
        </Field>
      </dl>
    </>
  );
}

/** In-app, locale-aware resource link used inside the detail fields. */
function ResourceLink({
  href,
  children,
  mono,
}: {
  href: string;
  children: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <Link
      href={href}
      className={
        "text-brand w-fit underline-offset-4 hover:underline" +
        (mono ? " font-mono text-[11px] break-all" : "")
      }
    >
      {children}
    </Link>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="border-border/60 grid grid-cols-[7.5rem_1fr] gap-3 border-b py-2 last:border-0">
      <dt className="text-muted-foreground text-[12px]">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function Mono({ children }: { children: React.ReactNode }) {
  return <span className="font-mono text-[11px] break-all">{children}</span>;
}
