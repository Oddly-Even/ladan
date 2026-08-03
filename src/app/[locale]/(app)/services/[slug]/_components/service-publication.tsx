"use client";

/**
 * Day-two publication controls on the service page: publish the service, retry
 * a failed publication, and unpublish (teardown + revoke, confirmed). All of
 * them call the service-owned orchestration commands — the operator never
 * assembles grants or bindings by hand.
 *
 * The destination decision itself is NOT re-implemented here: it renders the
 * same `DestinationChooser` the setup builder uses, so an operator who learned
 * the choice during setup meets exactly the same control on day two. Because
 * that chooser is a stack of choice cards with dependent vendor fields, this
 * opens as a sheet rather than a dialog — five dependent decisions do not fit
 * a 512px modal. A direct-MCP publish hands off to the one-time credential
 * reveal before closing.
 */
import { useState } from "react";
import { Loader2, RefreshCw, Send } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { publishServiceChannelAction, retryServiceChannelAction } from "@/app/actions/services";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  buildDestination,
  DestinationChooser,
  destinationReady,
  emptyDestinationState,
  type DestinationIntegrationOption,
  type DestinationState,
} from "./destination-chooser";
import { CredentialRevealDialog, type RevealedCredential } from "./credential-reveal-dialog";

export type PublishIntegrationOption = DestinationIntegrationOption;

export function RetryPublicationButton({ slug, apiKeyId }: { slug: string; apiKeyId: string }) {
  const t = useTranslations("Services.detail.publication");
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  function retry() {
    if (busy) return;
    setBusy(true);
    void (async () => {
      try {
        const detail = await retryServiceChannelAction(slug, apiKeyId);
        const channel = detail.channels.find((c) => c.apiKeyId === apiKeyId);
        if (channel?.lastOperationError) {
          toast.error(t("retryFailed"), { description: channel.lastOperationError });
        } else {
          toast.success(t("retrySucceeded"));
        }
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(false);
      }
    })();
  }

  return (
    <Button size="sm" variant="outline" onClick={retry} disabled={busy}>
      {busy ? (
        <Loader2 className="size-3 animate-spin" aria-hidden />
      ) : (
        <RefreshCw className="size-3" aria-hidden />
      )}
      {t("retryCta")}
    </Button>
  );
}

export function PublishChannelDialog({
  slug,
  serviceName,
  integrations,
  variant = "default",
}: {
  slug: string;
  serviceName: string;
  integrations: PublishIntegrationOption[];
  variant?: "default" | "link";
}) {
  const tPub = useTranslations("Services.detail.publication");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [dest, setDest] = useState<DestinationState>(() =>
    emptyDestinationState(integrations, serviceName),
  );
  const [publishing, setPublishing] = useState(false);
  const [credential, setCredential] = useState<RevealedCredential | null>(null);

  const destination = buildDestination(dest, slug);
  const ready = destinationReady(destination, dest.acknowledged);

  /** Any change to the destination invalidates the access acknowledgment. */
  function updateDest(patch: Partial<DestinationState>, opts: { keepAck?: boolean } = {}) {
    setDest((current) => ({
      ...current,
      ...patch,
      acknowledged: opts.keepAck ? (patch.acknowledged ?? current.acknowledged) : false,
    }));
  }

  function publish() {
    if (!destination || !ready || publishing) return;
    setPublishing(true);
    void (async () => {
      try {
        const result = await publishServiceChannelAction(slug, {
          destination,
          acknowledgeAccess: true,
        });
        if (result.credential) {
          // Show-once reveal takes over; the sheet closes behind it.
          setCredential({
            cleartext: result.credential.cleartext,
            endpoints: result.credential.endpoints,
          });
          setOpen(false);
          router.refresh();
          return;
        }
        const failed = result.detail.channels.find(
          (c) => c.mode === "managed_integration" && c.lastOperationError,
        );
        if (failed) {
          toast.error(tPub("publishFailed"), { description: failed.lastOperationError });
        } else {
          toast.success(tPub("publishSucceeded"));
        }
        setOpen(false);
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      } finally {
        setPublishing(false);
      }
    })();
  }

  const trigger =
    variant === "link" ? (
      <button
        type="button"
        className="text-brand focus-visible:ring-ring/50 inline-flex items-center gap-1 rounded-sm text-[12px] font-medium underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:outline-none"
      >
        <Send className="size-3.5" aria-hidden />
        {tPub("publishCta")}
      </button>
    ) : (
      <Button type="button" size="sm">
        <Send className="size-3.5" aria-hidden />
        {tPub("publishCta")}
      </Button>
    );

  return (
    <>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger render={trigger} />
        <SheetContent className="data-[side=right]:sm:max-w-xl">
          <SheetHeader className="border-border-subtle border-b">
            <SheetTitle>{tPub("publishTitle")}</SheetTitle>
            <SheetDescription>{tPub("publishLede")}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <DestinationChooser
              serviceSlug={slug}
              integrations={integrations}
              value={dest}
              onChange={updateDest}
              returnHref={`/services/${slug}`}
            />
          </div>
          <SheetFooter className="border-border-subtle border-t sm:flex-row sm:justify-end">
            <Button onClick={publish} disabled={!ready || publishing}>
              {publishing ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <Send className="size-3.5" aria-hidden />
              )}
              {publishing ? tPub("publishing") : tPub("publishConfirm")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
      <CredentialRevealDialog
        credential={credential}
        onDone={() => {
          setCredential(null);
          setDest(emptyDestinationState(integrations, serviceName));
          router.refresh();
        }}
      />
    </>
  );
}
