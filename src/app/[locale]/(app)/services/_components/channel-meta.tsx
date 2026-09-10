/**
 * Shared channel presentation for the service surfaces (/services list +
 * detail): the vendor/kind icon and the one-line "where this lives" copy.
 * One module so the two pages can never describe the same channel differently.
 */
import { Blocks, ChevronRight, TerminalSquare } from "lucide-react";
import type { getTranslations } from "next-intl/server";

import { EneoIcon, OpenWebUiIcon } from "@/components/vendor-icons";
import { cn } from "@/lib/utils";
import type { CandidateChannel } from "@/lib/services/candidates";
import type { ServiceChannelMode, ServicePublicationPresentation } from "@/lib/schemas/service";

type ServicesT = Awaited<ReturnType<typeof getTranslations<"Services">>>;

export function ChannelIcon({
  channel,
  mode = "direct_mcp",
}: {
  channel: CandidateChannel | null;
  mode?: ServiceChannelMode;
}) {
  if (channel?.type === "integration") {
    if (channel.targetType === "eneo") return <EneoIcon className="size-4" />;
    if (channel.targetType === "openwebui")
      return <OpenWebUiIcon className="text-foreground size-4" />;
    return <Blocks className="text-muted-foreground size-4" strokeWidth={1.75} aria-hidden />;
  }
  if (mode === "managed_integration")
    return <Blocks className="text-muted-foreground size-4" strokeWidth={1.75} aria-hidden />;
  return <TerminalSquare className="text-muted-foreground size-4" strokeWidth={1.75} aria-hidden />;
}

/**
 * The channel's own default label is `{vendor} · {space}` — anything else was
 * deliberately named by the operator (MCP publish accepts a custom label) and
 * must stay visible. Returns that custom label, or null when the label is the
 * derived default and carries no information the destination path lacks.
 */
export function channelCustomLabel(
  label: string,
  presentation: ServicePublicationPresentation | null,
): string | null {
  if (!presentation) return null;
  return label === `${presentation.integrationLabel} · ${presentation.destinationLabel}`
    ? null
    : label;
}

/**
 * Compact one-string identity for chip contexts (/services card): the
 * destination path when published, the operator's own name when custom.
 */
export function channelDisplayName(
  label: string,
  presentation: ServicePublicationPresentation | null,
): string {
  const custom = channelCustomLabel(label, presentation);
  if (custom || !presentation) return custom ?? label;
  return presentation.surfaceLabel
    ? `${presentation.destinationLabel} › ${presentation.surfaceLabel}`
    : presentation.destinationLabel;
}

/**
 * The role nouns under a destination path's segments, from the publication
 * target's vendor arm. Spaces, assistants, and services all carry arbitrary
 * operator-given names, so the name alone never says WHAT it names — the row
 * repeats the same nouns the publish chooser used ("Yta", "Assistent",
 * "Modell") so the operator meets one vocabulary end to end.
 */
export function channelRoleLabels(
  targetType: "eneo" | "openwebui" | null | undefined,
  t: ServicesT,
  /** The Eneo surface kind: a personal-chat channel has one segment, role "personal assistant". */
  surfaceKind?: "space" | "personal_chat",
): { destination: string; surface?: string } {
  if (targetType === "eneo" && surfaceKind === "personal_chat")
    return { destination: t("detail.destinationRole.personalChat") };
  if (targetType === "eneo")
    return {
      destination: t("detail.destinationRole.space"),
      surface: t("detail.destinationRole.assistant"),
    };
  if (targetType === "openwebui") return { destination: t("detail.destinationRole.model") };
  return { destination: t("detail.destinationRole.generic") };
}

/**
 * Where a published channel lands, as a typed path: space › assistant, each
 * segment with its role noun as a mono eyebrow underneath. This is the
 * identity that tells two channels of one service apart, so the detail page
 * renders it at title level, wrapping instead of truncating — the tail of
 * the path is exactly the part the operator scans for.
 */
export function ChannelDestinationPath({
  presentation,
  roles,
  className,
}: {
  presentation: ServicePublicationPresentation;
  /** Translated role nouns per segment (from `channelRoleLabels`). */
  roles?: { destination: string; surface?: string };
  className?: string;
}) {
  return (
    <span className={cn("flex min-w-0 flex-wrap items-start gap-x-1.5 gap-y-1", className)}>
      <PathSegment name={presentation.destinationLabel} role={roles?.destination} />
      {presentation.surfaceLabel ? (
        <>
          <ChevronRight className="text-muted-foreground mt-[3px] size-3.5 shrink-0" aria-hidden />
          <PathSegment name={presentation.surfaceLabel} role={roles?.surface} />
        </>
      ) : null}
    </span>
  );
}

function PathSegment({ name, role }: { name: string; role?: string }) {
  return (
    <span className="grid min-w-0 gap-0.5">
      <span className="min-w-0 break-words">{name}</span>
      {role ? (
        <span className="text-muted-foreground font-mono text-[10.5px] leading-none tracking-[0.08em] uppercase">
          {role}
        </span>
      ) : null}
    </span>
  );
}

export function channelLine(
  channel: CandidateChannel | null,
  t: ServicesT,
  mode: ServiceChannelMode = "direct_mcp",
): string {
  if (channel?.type === "integration") {
    // "Tillgänglig i Eneo via Eneo" reads as a stutter when the operator named
    // the connection after the vendor — drop the connection part then.
    return channel.connectionLabel && channel.connectionLabel !== channel.vendorLabel
      ? t("channel.integration", {
          vendor: channel.vendorLabel,
          connection: channel.connectionLabel,
        })
      : t("channel.integrationBare", { vendor: channel.vendorLabel });
  }
  if (mode === "managed_integration") return t("channel.managedPending");
  return t("channel.mcp");
}
