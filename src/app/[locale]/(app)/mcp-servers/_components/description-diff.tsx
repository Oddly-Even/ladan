"use client";

import { useMemo } from "react";

/**
 * Word-level diff between a saved description and an edited/generated draft.
 * Shared by the tool-description and server-description editors so both render
 * an identical "changes from saved" panel. Labels are passed in so the
 * component stays namespace-agnostic. Renders nothing when there is no change.
 */
export function DescriptionDiff({
  from,
  to,
  title,
  addedLabel,
  removedLabel,
}: {
  from: string;
  to: string;
  title: string;
  addedLabel: string;
  removedLabel: string;
}) {
  const segments = useMemo(() => buildDescriptionDiff(from, to), [from, to]);
  if (from.trim() === to.trim()) return null;

  return (
    <div className="border-border bg-muted/30 grid gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-medium">{title}</h3>
        <div className="text-muted-foreground flex items-center gap-3 text-[11px]">
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full bg-emerald-500/20 ring-1 ring-emerald-500/25" />
            {addedLabel}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="bg-destructive/20 ring-destructive/25 size-2 rounded-full ring-1" />
            {removedLabel}
          </span>
        </div>
      </div>
      <p className="text-foreground max-h-44 overflow-y-auto text-sm leading-6 whitespace-pre-wrap">
        {segments.map((segment, index) => {
          if (segment.kind === "added") {
            return (
              <ins
                key={index}
                className="rounded bg-emerald-500/15 px-0.5 text-emerald-900 no-underline dark:text-emerald-200"
              >
                {segment.text}
              </ins>
            );
          }
          if (segment.kind === "removed") {
            return (
              <del key={index} className="bg-destructive/15 text-destructive rounded px-0.5">
                {segment.text}
              </del>
            );
          }
          return <span key={index}>{segment.text}</span>;
        })}
      </p>
    </div>
  );
}

type DescriptionDiffSegment = {
  kind: "same" | "added" | "removed";
  text: string;
};

function buildDescriptionDiff(from: string, to: string): DescriptionDiffSegment[] {
  const oldTokens = tokenizeDescription(from);
  const newTokens = tokenizeDescription(to);
  const lcs: number[][] = Array.from({ length: oldTokens.length + 1 }, () =>
    Array(newTokens.length + 1).fill(0),
  );

  for (let i = oldTokens.length - 1; i >= 0; i -= 1) {
    for (let j = newTokens.length - 1; j >= 0; j -= 1) {
      const oldToken = oldTokens[i]!;
      const newToken = newTokens[j]!;
      lcs[i]![j] =
        oldToken === newToken
          ? lcsValue(lcs, i + 1, j + 1) + 1
          : Math.max(lcsValue(lcs, i + 1, j), lcsValue(lcs, i, j + 1));
    }
  }

  const segments: DescriptionDiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < oldTokens.length && j < newTokens.length) {
    const oldToken = oldTokens[i]!;
    const newToken = newTokens[j]!;
    if (oldToken === newToken) {
      pushDiffSegment(segments, "same", oldToken);
      i += 1;
      j += 1;
    } else if (lcsValue(lcs, i + 1, j) >= lcsValue(lcs, i, j + 1)) {
      pushDiffSegment(segments, "removed", oldToken);
      i += 1;
    } else {
      pushDiffSegment(segments, "added", newToken);
      j += 1;
    }
  }
  while (i < oldTokens.length) {
    pushDiffSegment(segments, "removed", oldTokens[i]!);
    i += 1;
  }
  while (j < newTokens.length) {
    pushDiffSegment(segments, "added", newTokens[j]!);
    j += 1;
  }
  return segments;
}

function lcsValue(matrix: number[][], i: number, j: number): number {
  return matrix[i]?.[j] ?? 0;
}

function tokenizeDescription(value: string): string[] {
  return value.match(/\s+|[^\s]+/g) ?? [];
}

function pushDiffSegment(
  segments: DescriptionDiffSegment[],
  kind: DescriptionDiffSegment["kind"],
  text: string,
) {
  const last = segments.at(-1);
  if (last?.kind === kind) {
    last.text += text;
  } else {
    segments.push({ kind, text });
  }
}
