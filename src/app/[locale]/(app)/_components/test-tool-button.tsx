"use client";

import { useState } from "react";
import { Play } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { ToolPlaygroundDialog } from "./tool-playground-dialog";

/**
 * Shared "Test" affordance for an MCP tool. Hosts the dialog's open state
 * locally so the parent server component (template-path tools, legacy
 * tools panel) just renders the trigger and passes the tool identity.
 *
 * The dialog now dispatches via the in-memory MCP transport and renders
 * per-kind input forms — so every registered tool kind is testable from
 * the same affordance. Sessions for file-workbench tools are synthesized
 * (and operator-overridable) inside the dialog.
 *
 * Renders as a subtle icon-only ghost button by default (a play icon, with the
 * label as a tooltip); pass `variant`/`size` to adapt to the surrounding
 * affordances.
 */
export function TestToolButton({
  serverSlug,
  toolName,
  toolKind,
  description,
  apiKeyId,
  variant = "ghost",
  size = "icon-sm",
}: {
  serverSlug: string;
  toolName: string;
  toolKind: string;
  description?: string | null;
  /** When set, the test runs under this Access grant's effective scope. */
  apiKeyId?: string;
  variant?: React.ComponentProps<typeof Button>["variant"];
  size?: React.ComponentProps<typeof Button>["size"];
}) {
  const t = useTranslations("McpServers.playground");
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        onClick={() => setOpen(true)}
        aria-label={t("testButton")}
        title={t("testButton")}
      >
        <Play />
      </Button>
      <ToolPlaygroundDialog
        mode={{ kind: "tool", serverSlug, toolName, toolKind, description, apiKeyId }}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}
