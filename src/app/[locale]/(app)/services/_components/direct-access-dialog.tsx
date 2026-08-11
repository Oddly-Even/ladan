"use client";

/**
 * The expert shortcut next to the builder CTA: name + existing knowledge
 * spaces + activity groups → one `create_direct_service` call → the show-once
 * credential reveal. The resulting object is a full service (resumable,
 * auditable, revocable) — this skips the builder's steps, never its gates, so
 * a corpus-reading choice with zero documents still fails with the builder's
 * own error copy.
 */
import { useState } from "react";
import { KeyRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  SERVICE_CAPABILITY_GROUPS,
  SERVICE_CAPABILITY_GROUP_ORDER,
  type ServiceCapabilityGroup,
} from "@/lib/services/capability-groups";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import { createDirectServiceAction } from "@/app/actions/services";
import {
  CredentialRevealDialog,
  type RevealedCredential,
} from "../[slug]/_components/credential-reveal-dialog";

export function DirectAccessDialog({
  collections,
}: {
  /** Every knowledge space on the deployment (the dialog attaches, never creates). */
  collections: { id: string; name: string }[];
}) {
  const t = useTranslations("Services.directAccess");
  const tg = useTranslations("Services.detail.behavior.group");
  const router = useRouter();

  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [groups, setGroups] = useState<Set<ServiceCapabilityGroup>>(
    new Set(["answerFromKnowledge"]),
  );
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [credential, setCredential] = useState<RevealedCredential | null>(null);
  const [createdSlug, setCreatedSlug] = useState<string | null>(null);

  function reset() {
    setName("");
    setSelected(new Set());
    setGroups(new Set(["answerFromKnowledge"]));
    setAcknowledged(false);
    setSubmitting(false);
  }

  function toggle<T>(set: Set<T>, value: T, on: boolean): Set<T> {
    const next = new Set(set);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  }

  const valid = name.trim().length > 0 && groups.size > 0 && acknowledged;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || submitting) return;
    setSubmitting(true);
    try {
      const capabilities = [...groups].flatMap(
        (group) => SERVICE_CAPABILITY_GROUPS[group],
      ) as Capability[];
      const result = await createDirectServiceAction({
        name: name.trim(),
        collectionIds: [...selected],
        capabilities,
        acknowledgeAccess: true,
      });
      setCreatedSlug(result.detail.slug);
      setCredential(result.credential);
      setOpen(false);
      reset();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <KeyRound className="size-4" aria-hidden />
        {t("button")}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) reset();
        }}
        title={t("title")}
        description={t("lede")}
        submitLabel={t("submit")}
        submitting={submitting}
        submitDisabled={!valid}
        onSubmit={onSubmit}
      >
        <div className="grid gap-2">
          <Label htmlFor="direct-name">{t("nameLabel")}</Label>
          <Input
            id="direct-name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={200}
          />
        </div>
        <div className="grid gap-2">
          <Label>{t("collectionsLabel")}</Label>
          {collections.length === 0 ? (
            <p className="text-muted-foreground text-[12px]">{t("noCollections")}</p>
          ) : (
            <div className="border-border-subtle grid max-h-48 gap-1.5 overflow-y-auto rounded-lg border p-3">
              {collections.map((c) => (
                <label key={c.id} className="flex items-center gap-2.5 text-[13px]">
                  <Checkbox
                    checked={selected.has(c.id)}
                    onCheckedChange={(checked) =>
                      setSelected(toggle(selected, c.id, checked === true))
                    }
                  />
                  {c.name}
                </label>
              ))}
            </div>
          )}
        </div>
        <div className="grid gap-2">
          <Label>{t("groupsLabel")}</Label>
          <div className="grid gap-1.5">
            {SERVICE_CAPABILITY_GROUP_ORDER.map((group) => (
              <label key={group} className="flex items-center gap-2.5 text-[13px]">
                <Checkbox
                  checked={groups.has(group)}
                  onCheckedChange={(checked) => setGroups(toggle(groups, group, checked === true))}
                />
                {tg(group)}
              </label>
            ))}
          </div>
        </div>
        <label className="flex items-start gap-2.5 text-[12px] leading-relaxed">
          <Checkbox
            checked={acknowledged}
            onCheckedChange={(checked) => setAcknowledged(checked === true)}
            className="mt-0.5"
          />
          {t("acknowledge")}
        </label>
      </FormDialog>
      <CredentialRevealDialog
        credential={credential}
        onDone={() => {
          setCredential(null);
          if (createdSlug) router.push(`/services/${createdSlug}`);
          else router.refresh();
        }}
      />
    </>
  );
}
