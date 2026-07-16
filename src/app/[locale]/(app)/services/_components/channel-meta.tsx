/**
 * Shared channel presentation for the service surfaces (/services list +
 * detail): the vendor/kind icon and the one-line "where this lives" copy.
 * One module so the two pages can never describe the same channel differently.
 */
import { Blocks, MessagesSquare, TerminalSquare } from "lucide-react";
import type { getTranslations } from "next-intl/server";

import { EneoIcon, OpenWebUiIcon } from "@/components/vendor-icons";
import type { CandidateChannel } from "@/lib/services/candidates";
import type { ServiceChannelMode } from "@/lib/schemas/service";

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
  if (channel?.type === "chat")
    return (
      <MessagesSquare className="text-muted-foreground size-4" strokeWidth={1.75} aria-hidden />
    );
  if (mode === "managed_integration")
    return <Blocks className="text-muted-foreground size-4" strokeWidth={1.75} aria-hidden />;
  if (mode === "completion_chat")
    return (
      <MessagesSquare className="text-muted-foreground size-4" strokeWidth={1.75} aria-hidden />
    );
  return <TerminalSquare className="text-muted-foreground size-4" strokeWidth={1.75} aria-hidden />;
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
  if (channel?.type === "chat") return t("channel.chat", { name: channel.name });
  if (mode === "managed_integration") return t("channel.managedPending");
  if (mode === "completion_chat") return t("channel.chatPending");
  return t("channel.mcp");
}
