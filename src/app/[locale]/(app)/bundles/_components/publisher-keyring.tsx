"use client";

import { useState } from "react";
import { KeyRound, Plus } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InlineConfirm } from "@/components/ui/inline-confirm";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { trustBundlePublisherAction, untrustBundlePublisherAction } from "@/app/actions/bundles";
import type { TrustedPublisher } from "@/lib/bundles/trust";

/**
 * The trust keyring. The pinned key is shown but cannot be removed — it arrives
 * with the build, which is the whole point of pinning it. Adding a publisher
 * requires typing the fingerprint you confirmed out of band; the command
 * rejects the key unless it hashes to exactly that.
 */
export function PublisherKeyring({ publishers }: { publishers: TrustedPublisher[] }) {
  const t = useTranslations("Bundles");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [fingerprint, setFingerprint] = useState("");

  async function onTrust() {
    setBusy(true);
    try {
      await trustBundlePublisherAction({
        name: name.trim(),
        publicKey: publicKey.trim(),
        fingerprint: fingerprint.trim().toLowerCase(),
      });
      toast.success(t("keyring.added"));
      setOpen(false);
      setName("");
      setPublicKey("");
      setFingerprint("");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("keyring.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function onUntrust(fp: string) {
    try {
      await untrustBundlePublisherAction({ fingerprint: fp });
      toast.success(t("keyring.removed"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("keyring.failed"));
    }
  }

  return (
    <section className="grid gap-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-foreground text-[15px] font-semibold tracking-[-0.01em]">
            {t("keyring.title")}
          </h2>
          <p className="text-muted-foreground max-w-2xl text-[13px]">{t("keyring.subtitle")}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          <Plus className="size-4" aria-hidden />
          {t("keyring.add")}
        </Button>
      </div>

      <Card>
        <CardContent className="grid gap-2.5 pt-6">
          {publishers.map((p) => (
            <div key={p.fingerprint} className="flex items-center gap-3">
              <KeyRound className="text-muted-foreground size-4 shrink-0" aria-hidden />
              <span className="text-foreground shrink-0 text-sm font-medium">{p.name}</span>
              <code className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-[11px]">
                {p.fingerprint}
              </code>
              {p.origin === "builtin" ? (
                <Badge variant="outline" className="shrink-0">
                  {t("keyring.pinned")}
                </Badge>
              ) : (
                <InlineConfirm
                  label={t("keyring.remove")}
                  prompt={t("keyring.confirmRemove")}
                  confirmLabel={t("keyring.remove")}
                  cancelLabel={t("keyring.cancel")}
                  destructive
                  variant="ghost"
                  onConfirm={() => void onUntrust(p.fingerprint)}
                />
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("keyring.dialogTitle")}</DialogTitle>
            <DialogDescription>{t("keyring.dialogDescription")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="publisher-name">{t("keyring.nameLabel")}</Label>
              <Input
                id="publisher-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("keyring.namePlaceholder")}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="publisher-key">{t("keyring.keyLabel")}</Label>
              <Input
                id="publisher-key"
                value={publicKey}
                onChange={(e) => setPublicKey(e.target.value)}
                className="font-mono text-[13px]"
                placeholder="base64"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="publisher-fingerprint">{t("keyring.fingerprintLabel")}</Label>
              <Input
                id="publisher-fingerprint"
                value={fingerprint}
                onChange={(e) => setFingerprint(e.target.value)}
                className="font-mono text-[13px]"
                placeholder="sha256"
              />
              <p className="text-muted-foreground text-xs">{t("keyring.fingerprintHelp")}</p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              {t("keyring.cancel")}
            </Button>
            <Button
              onClick={onTrust}
              disabled={
                busy || !name.trim() || !publicKey.trim() || fingerprint.trim().length !== 64
              }
            >
              {t("keyring.add")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
