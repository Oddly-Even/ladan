import { ENGINE_ADAPTERS, type AnyResourceAdapter } from "./registry";
import { type LadanConfigSpec, type ManagedResourceType } from "./spec";
import { stableStringify } from "./resource-adapter";

export type SpecActionKind = "create" | "update" | "delete" | "no-op";

export type SpecAction = {
  type: ManagedResourceType;
  label: string;
  key: string;
  action: SpecActionKind;
  changedFields?: string[];
};

export type SpecIssue = {
  message: string;
  kind: "reference" | "duplicate" | "default" | "other";
};

export function specEntries(spec: LadanConfigSpec, type: ManagedResourceType): unknown[] {
  return ((spec[type] as unknown[]) ?? []) as unknown[];
}

export function adapterForType(type: ManagedResourceType): AnyResourceAdapter {
  const adapter = ENGINE_ADAPTERS.find((a) => a.type === type);
  if (!adapter) throw new Error(`config adapter ${type} not registered`);
  return adapter;
}

export function specKeyFor(type: ManagedResourceType, entry: unknown): string {
  return adapterForType(type).specKey(entry);
}

export function indexSpecByType(
  spec: LadanConfigSpec,
  type: ManagedResourceType,
): Map<string, unknown> {
  const adapter = adapterForType(type);
  const out = new Map<string, unknown>();
  for (const entry of specEntries(spec, type)) out.set(adapter.specKey(entry), entry);
  return out;
}

export function compareSpecDocuments(
  candidate: LadanConfigSpec,
  active: LadanConfigSpec,
): SpecAction[] {
  const actions: SpecAction[] = [];

  for (const adapter of ENGINE_ADAPTERS) {
    const candidateByKey = indexSpecByType(candidate, adapter.type);
    const activeByKey = indexSpecByType(active, adapter.type);

    for (const [key, entry] of candidateByKey) {
      const previous = activeByKey.get(key);
      if (previous === undefined) {
        actions.push({ type: adapter.type, label: adapter.label, key, action: "create" });
        continue;
      }
      const changed = changedTopLevelFields(previous, entry);
      actions.push({
        type: adapter.type,
        label: adapter.label,
        key,
        action: changed.length > 0 ? "update" : "no-op",
        changedFields: changed.length > 0 ? changed : undefined,
      });
    }

    for (const key of activeByKey.keys()) {
      if (!candidateByKey.has(key)) {
        actions.push({ type: adapter.type, label: adapter.label, key, action: "delete" });
      }
    }
  }

  return actions;
}

export function validateSpecSemantics(spec: LadanConfigSpec): SpecIssue[] {
  const issues: SpecIssue[] = [];
  const willExist = new Map<ManagedResourceType, Set<string>>();
  const labelByType = new Map<ManagedResourceType, string>();

  for (const adapter of ENGINE_ADAPTERS) {
    labelByType.set(adapter.type, adapter.label);
    const seen = new Set<string>();
    const keys = new Set<string>();
    for (const entry of specEntries(spec, adapter.type)) {
      const key = adapter.specKey(entry);
      if (seen.has(key)) {
        issues.push({
          kind: "duplicate",
          message: `${adapter.label} "${key}": duplicate entry in spec`,
        });
      }
      seen.add(key);
      keys.add(key);
    }
    willExist.set(adapter.type, keys);
  }

  for (const adapter of ENGINE_ADAPTERS) {
    if (!adapter.refs) continue;
    for (const entry of specEntries(spec, adapter.type)) {
      for (const ref of adapter.refs(entry)) {
        if (!willExist.get(ref.type)?.has(ref.key)) {
          const refLabel = labelByType.get(ref.type) ?? ref.type;
          issues.push({
            kind: "reference",
            message: `${adapter.label} "${adapter.specKey(entry)}": references missing ${refLabel} "${ref.key}"`,
          });
        }
      }
    }
  }

  checkSingleFlag(spec.embeddingModels, "default", "embedding model", issues);
  checkSingleFlag(spec.completionModels, "default", "completion model", issues);
  checkSingleFlag(spec.completionModels, "helperDefault", "completion model helper", issues);
  checkSingleFlag(spec.rerankModels, "default", "rerank model", issues);
  checkSingleFlag(spec.transcriptionModels, "default", "transcription model", issues);

  return issues;
}

function changedTopLevelFields(previous: unknown, next: unknown): string[] {
  const before = previous as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed: string[] = [];
  for (const key of [...keys].sort()) {
    if (stableStringify(before[key]) !== stableStringify(after[key])) changed.push(key);
  }
  return changed;
}

function checkSingleFlag(
  models: Array<Record<string, unknown>>,
  flag: string,
  label: string,
  issues: SpecIssue[],
): void {
  if (models.filter((m) => m[flag] === true).length > 1) {
    issues.push({
      kind: "default",
      message: `${label}: more than one ${flag} in spec (at most one allowed)`,
    });
  }
}
