"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Autocomplete, TagCombobox } from "@/components/ui/creatable-combobox";
import { cn } from "@/lib/utils";
import { setApiKeyGroupingAction, setApiKeyTagsAction } from "@/app/actions/api-keys";

/**
 * Grouping + tags editor for a grant. Lives beside the Connect panel (grant
 * metadata, not scope), so it sits near the top rather than at the bottom of
 * the detail page. Group + tags both autocomplete from the existing values.
 */
export function ApiKeyGroupingCard({
  apiKeyId,
  origin,
  groupLabel: initialGroupLabel,
  tags: initialTags,
  tagSuggestions,
  groupSuggestions,
  className,
}: {
  apiKeyId: string;
  origin: string;
  groupLabel: string | null;
  tags: string[];
  tagSuggestions: string[];
  groupSuggestions: string[];
  className?: string;
}) {
  const t = useTranslations("ApiKeys.detail");
  const tToast = useTranslations("ApiKeys.toast");
  const tErr = useTranslations("ApiKeys.errors");
  const router = useRouter();

  const [groupLabel, setGroupLabel] = useState(initialGroupLabel ?? "");
  const [tags, setTags] = useState<string[]>(initialTags);
  const [saving, setSaving] = useState(false);

  async function onSave() {
    setSaving(true);
    const trimmed = groupLabel.trim();
    try {
      await setApiKeyGroupingAction(apiKeyId, { groupLabel: trimmed === "" ? null : trimmed });
      await setApiKeyTagsAction(apiKeyId, { tags });
      toast.success(tToast("groupingSaved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("updateFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className={cn(className)}>
      <CardHeader>
        <CardTitle>{t("groupingSectionTitle")}</CardTitle>
        <CardDescription>{t("groupingSectionSubtitle")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t("originLabel")}</span>
          <Badge variant="soft" className="font-mono text-[11px]">
            {origin}
          </Badge>
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="api-key-group" className="text-sm font-medium">
            {t("groupLabel")}
          </label>
          <Autocomplete
            id="api-key-group"
            value={groupLabel}
            onChange={setGroupLabel}
            items={groupSuggestions}
            placeholder={t("groupPlaceholder")}
            ariaLabel={t("groupLabel")}
            emptyText={t("groupEmpty")}
          />
          <span className="text-muted-foreground text-[11px]">{t("groupHelp")}</span>
        </div>
        <div className="grid gap-1.5">
          <span className="text-sm font-medium">{t("tagsLabel")}</span>
          <TagCombobox
            value={tags}
            onChange={setTags}
            suggestions={tagSuggestions}
            placeholder={t("tagsPlaceholder")}
            createLabel={(q) => t("tagsCreate", { query: q })}
            emptyText={t("tagsEmpty")}
          />
        </div>
      </CardContent>
      <CardFooter className="justify-end">
        <Button onClick={onSave} disabled={saving}>
          {saving ? t("savingGrouping") : t("saveGroupingButton")}
        </Button>
      </CardFooter>
    </Card>
  );
}
