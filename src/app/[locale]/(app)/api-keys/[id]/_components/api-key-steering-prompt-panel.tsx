"use client";

import { Check, ChevronDown, Copy, Sparkles } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

/**
 * The grant's assistant steering prompt: a copy-paste system prompt that steers a
 * host LLM to USE this grant's tools, with the add-ons (files, ask_user, …)
 * selected from the grant's effective tool kinds. The same text the wire emits as
 * the MCP `instructions` field — surfaced here for hosts (like Eneo) whose API
 * can't be configured programmatically, so the operator pastes it into the
 * assistant's prompt. Prompt content is English (machine/LLM instruction); only
 * the chrome is localized.
 *
 * Collapsed by default: the prompt is a wall of text, so the header + Copy stay
 * visible (copy works without expanding) and the body opens on demand.
 */
export function ApiKeySteeringPromptPanel({ prompt }: { prompt: string }) {
  const t = useTranslations("ApiKeys.steeringPrompt");
  const [copied, setCopied] = useState(false);

  function copy() {
    void navigator.clipboard.writeText(prompt);
    setCopied(true);
    toast.success(t("toastCopied"));
    window.setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Collapsible className="mt-5">
      <Card className="grid gap-3 px-[22px] py-5">
        <div className="flex items-start justify-between gap-3">
          <div className="grid min-w-0 gap-1.5">
            <span className="text-muted-foreground flex items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
              <Sparkles aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
              {t("title")}
            </span>
            <p className="text-muted-foreground max-w-[72ch] text-[13px] leading-[1.5]">
              {t("subtitle")}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button type="button" variant="outline" size="sm" onClick={copy}>
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              {copied ? t("copied") : t("copy")}
            </Button>
            <CollapsibleTrigger
              className="text-muted-foreground hover:text-foreground inline-flex size-8 items-center justify-center rounded-md transition-colors [&[data-panel-open]>svg]:rotate-180"
              aria-label={t("show")}
            >
              <ChevronDown className="size-4 transition-transform" />
            </CollapsibleTrigger>
          </div>
        </div>
        <CollapsibleContent>
          <pre className="bg-muted/50 text-foreground max-h-72 overflow-auto rounded-md px-3 py-2.5 text-[12px] leading-relaxed whitespace-pre-wrap">
            {prompt}
          </pre>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
