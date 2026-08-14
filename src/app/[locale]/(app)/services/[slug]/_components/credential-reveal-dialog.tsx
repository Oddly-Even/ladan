"use client";

/**
 * The one-time credential reveal, shown after a direct-MCP publish.
 *
 * This is the only irrecoverable moment in the service journey: the cleartext
 * key exists in this dialog and nowhere else. So it deliberately does not
 * behave like a normal dialog — Esc, backdrop clicks, and the corner close
 * button are all disabled, and the operator has to state that they saved the
 * key before the dialog will let go of it. The recovery path (rotate from the
 * service page) stays visible in the copy right up to that point.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyRow } from "@/components/ui/copy-row";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export type RevealedCredential = {
  /** Null for a public (anonymous) channel — there is no key to reveal, only the URL. */
  cleartext: string | null;
  endpoints: { slug: string; name: string; mcpUrl: string }[];
};

export function CredentialRevealDialog({
  credential,
  onDone,
  variant = "published",
}: {
  credential: RevealedCredential | null;
  /** Runs only on an explicit, acknowledged dismissal. */
  onDone: () => void;
  /** "published" after a publish; "rotated" after a key rotation. */
  variant?: "published" | "rotated";
}) {
  const t = useTranslations("Services.builder.review");
  const [saved, setSaved] = useState(false);

  function done() {
    setSaved(false);
    onDone();
  }

  return (
    // Fully controlled with no close handler: Esc and the close-watcher still
    // fire, but nothing lowers `open`, so the dialog stays put. Outside presses
    // are off via `disablePointerDismissal`. Done is the only exit.
    <Dialog open={credential !== null} disablePointerDismissal>
      <DialogContent className="sm:max-w-lg" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {variant === "rotated" ? t("credentialRotatedTitle") : t("credentialTitle")}
          </DialogTitle>
          <DialogDescription>
            {variant === "rotated" ? t("credentialRotatedLede") : t("credentialLede")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          {credential?.endpoints.map((endpoint) => (
            <CopyRow
              key={endpoint.slug}
              label={t("credentialEndpoint", { name: endpoint.name })}
              value={endpoint.mcpUrl}
              copyAria={t("credentialCopy")}
            />
          ))}
          {credential?.cleartext != null ? (
            <>
              <CopyRow
                label={t("credentialKey")}
                value={credential.cleartext}
                copyAria={t("credentialCopy")}
              />
              <p className="text-warning text-[12px] leading-relaxed">{t("credentialShownOnce")}</p>
              <label className="flex items-start gap-2.5 text-[12px] leading-relaxed">
                <Checkbox
                  checked={saved}
                  onCheckedChange={(checked) => setSaved(checked === true)}
                  className="mt-0.5"
                />
                {t("credentialAcknowledge")}
              </label>
            </>
          ) : null}
        </div>
        <DialogFooter>
          {/* A key-less reveal (public channel) has nothing irrecoverable to acknowledge. */}
          <Button onClick={done} disabled={credential?.cleartext != null && !saved}>
            {t("credentialDone")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
