"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updateSourceAction } from "@/app/actions/sources";
import type { CrawlSourceRow } from "@/lib/providers/types";

type SourcePublic = Omit<CrawlSourceRow, "httpAuthPassEncrypted">;

type Props = {
  collectionSlug: string;
  source: SourcePublic;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function EditSourceDialog({ collectionSlug, source, open, onOpenChange }: Props) {
  const router = useRouter();
  const [url, setUrl] = useState(source.url);
  const [crawlType, setCrawlType] = useState<"crawl" | "sitemap">(source.crawlType);
  const [depth, setDepth] = useState(source.depth);
  const [updateIntervalMinutes, setUpdateIntervalMinutes] = useState<number | null>(
    source.updateIntervalMinutes,
  );
  // Basic-auth: presence of the existing user means a password is stored. We
  // can't show or pre-fill the password (encrypted at rest); operator either
  // leaves it alone, clears it, or supplies a new value.
  const initialHasAuth = !!source.httpAuthUser;
  const [authMode, setAuthMode] = useState<"keep" | "clear" | "replace">("keep");
  const [authUser, setAuthUser] = useState(source.httpAuthUser ?? "");
  const [authPassword, setAuthPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    onOpenChange(false);
    // Defer reset so the closing animation doesn't show stale state.
    setTimeout(() => {
      setUrl(source.url);
      setCrawlType(source.crawlType);
      setDepth(source.depth);
      setUpdateIntervalMinutes(source.updateIntervalMinutes);
      setAuthMode("keep");
      setAuthUser(source.httpAuthUser ?? "");
      setAuthPassword("");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const patch: Record<string, unknown> = {};
      if (url !== source.url) patch.url = url;
      if (crawlType !== source.crawlType) patch.crawlType = crawlType;
      if (depth !== source.depth) patch.depth = depth;
      if (updateIntervalMinutes !== source.updateIntervalMinutes) {
        patch.updateIntervalMinutes = updateIntervalMinutes;
      }
      if (authMode === "clear") patch.httpAuth = null;
      if (authMode === "replace") patch.httpAuth = { user: authUser, password: authPassword };

      if (Object.keys(patch).length === 0) {
        toast.info("Nothing changed");
        close();
        return;
      }

      await updateSourceAction(collectionSlug, source.id, patch);
      toast.success("Source updated");
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update source");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit source</DialogTitle>
          <DialogDescription>
            Changes take effect on the next crawl run. The interval change re-schedules the BullMQ
            recurring job immediately.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="url">Seed URL</Label>
            <Input
              id="url"
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="crawlType">Crawl type</Label>
              <Select
                value={crawlType}
                onValueChange={(v) => v && setCrawlType(v as "crawl" | "sitemap")}
              >
                <SelectTrigger id="crawlType">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="crawl">Follow links</SelectItem>
                  <SelectItem value="sitemap">Sitemap-driven</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="depth">Link depth</Label>
              <Input
                id="depth"
                type="number"
                min={0}
                max={10}
                value={depth}
                onChange={(e) => setDepth(Number.parseInt(e.target.value, 10))}
              />
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="interval">Auto-recrawl interval</Label>
            <Select
              value={updateIntervalMinutes === null ? "manual" : String(updateIntervalMinutes)}
              onValueChange={(v) => {
                if (v === null) return;
                setUpdateIntervalMinutes(v === "manual" ? null : Number.parseInt(v, 10));
              }}
            >
              <SelectTrigger id="interval">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="manual">Manual only</SelectItem>
                <SelectItem value="60">Every hour</SelectItem>
                <SelectItem value="360">Every 6 hours</SelectItem>
                <SelectItem value="1440">Daily</SelectItem>
                <SelectItem value="10080">Weekly</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="authMode">HTTP basic auth</Label>
            <Select
              value={authMode}
              onValueChange={(v) => v && setAuthMode(v as "keep" | "clear" | "replace")}
            >
              <SelectTrigger id="authMode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="keep">
                  {initialHasAuth
                    ? `Keep current (user: ${source.httpAuthUser ?? ""})`
                    : "No credentials (current)"}
                </SelectItem>
                {initialHasAuth ? <SelectItem value="clear">Clear credentials</SelectItem> : null}
                <SelectItem value="replace">
                  {initialHasAuth ? "Replace credentials" : "Add credentials"}
                </SelectItem>
              </SelectContent>
            </Select>
            {authMode === "replace" ? (
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="text"
                  placeholder="username"
                  required
                  value={authUser}
                  onChange={(e) => setAuthUser(e.target.value)}
                />
                <Input
                  type="password"
                  placeholder="password"
                  required
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                />
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting || !url}>
              {submitting ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
