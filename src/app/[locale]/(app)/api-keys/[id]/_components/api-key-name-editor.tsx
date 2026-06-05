"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Check, Pencil, X } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { updateApiKeyAction } from "@/app/actions/api-keys";

/**
 * Inline-editable api-key name, rendered as the page-header title. Display mode
 * shows the name with a hover-revealed pencil; edit mode swaps to an input sized
 * to match the heading, saved on Enter / the check, cancelled on Esc / the X.
 * Lives in the header (not a dedicated card) so the name reads as the page's
 * identity rather than a form field.
 */
export function ApiKeyNameEditor({ apiKeyId, name }: { apiKeyId: string; name: string }) {
  const t = useTranslations("ApiKeys.detail");
  const tToast = useTranslations("ApiKeys.toast");
  const tErr = useTranslations("ApiKeys.errors");
  const tCommon = useTranslations("Common");
  const router = useRouter();

  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [saving, setSaving] = useState(false);

  function startEditing() {
    setValue(name);
    setEditing(true);
  }

  async function save() {
    const next = value.trim();
    if (!next || next === name) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await updateApiKeyAction(apiKeyId, { name: next });
      toast.success(tToast("renamed"));
      setEditing(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("updateFailed"));
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <span className="group/name inline-flex items-center gap-2">
        <span className="min-w-0 truncate">{name}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={startEditing}
          aria-label={t("editNameAria")}
          className="text-muted-foreground hover:text-foreground shrink-0 opacity-0 transition-opacity group-hover/name:opacity-100 focus-visible:opacity-100"
        >
          <Pencil className="size-4" />
        </Button>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2">
      {/* Auto-sizing input: a hidden sizer span (same font + padding) measures
          the text so the field is exactly as wide as its content — no fixed box,
          no char-count over-allocation, cross-browser. The ring is a box-shadow,
          so highlighting edit mode adds no layout footprint and the title doesn't
          shift between view and edit. */}
      <span className="-mx-1 inline-grid items-center">
        <span
          aria-hidden
          className="font-heading invisible col-start-1 row-start-1 px-1 text-[22px] leading-7 font-semibold tracking-[-0.015em] whitespace-pre"
        >
          {value || " "}
        </span>
        <input
          autoFocus
          value={value}
          disabled={saving}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void save();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setEditing(false);
            }
          }}
          className="font-heading text-foreground ring-border focus-visible:ring-brand-ring col-start-1 row-start-1 w-full min-w-0 rounded-sm bg-transparent px-1 text-[22px] leading-7 font-semibold tracking-[-0.015em] ring-1 outline-none focus-visible:ring-[3px]"
        />
      </span>
      <Button
        type="button"
        size="icon-sm"
        onClick={() => void save()}
        disabled={saving || value.trim() === "" || value.trim() === name}
        aria-label={t("saveNameButton")}
        className="shrink-0"
      >
        <Check className="size-4" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={() => setEditing(false)}
        disabled={saving}
        aria-label={tCommon("cancel")}
        className="text-muted-foreground shrink-0"
      >
        <X className="size-4" />
      </Button>
    </span>
  );
}
