"use client";

import { useState, type ReactNode } from "react";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export type EvalTab = "questions" | "runs";

/**
 * URL-synced tabs for the set detail page. The active tab lives in the `?tab=`
 * search param so a browser refresh (or a shared link) lands on the same tab
 * instead of resetting to Questions. The server reads the param for the initial
 * value; switching tabs updates the URL via `history.replaceState` — no
 * navigation/refetch, so it stays snappy while still surviving a reload.
 */
export function EvalSetTabs({
  initialTab,
  questionsLabel,
  runsLabel,
  questions,
  runs,
}: {
  initialTab: EvalTab;
  questionsLabel: string;
  runsLabel: string;
  questions: ReactNode;
  runs: ReactNode;
}) {
  const [tab, setTab] = useState<EvalTab>(initialTab);

  function onChange(value: EvalTab) {
    setTab(value);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", value);
    window.history.replaceState(null, "", url.toString());
  }

  return (
    <Tabs value={tab} onValueChange={(v) => v && onChange(v as EvalTab)}>
      <TabsList>
        <TabsTrigger value="questions">{questionsLabel}</TabsTrigger>
        <TabsTrigger value="runs">{runsLabel}</TabsTrigger>
      </TabsList>
      <TabsContent value="questions" className="pt-4">
        {questions}
      </TabsContent>
      <TabsContent value="runs" className="pt-4">
        {runs}
      </TabsContent>
    </Tabs>
  );
}
