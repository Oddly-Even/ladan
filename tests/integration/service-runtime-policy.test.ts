/**
 * Per-service runtime policy — the domain half (Phase 3 covers the live wire).
 *
 *   1. No row means the deployment defaults, exactly as before the table
 *      existed, and an all-inherit save stores no row.
 *   2. The three modes are distinct: `inherit` follows the default (including
 *      when it changes), `disabled` resolves to null even though a default
 *      exists, `pinned` resolves to the pinned model.
 *   3. Two services on one deployment resolve differently.
 *   4. A pinned model must exist, be of the right kind, and be cleared for the
 *      service's most sensitive knowledge.
 *   5. A model a service pins cannot be deleted out from under it.
 *   6. The authority floor attenuates in the OPPOSITE direction from reach: a
 *      delegated caller may raise it, never lower it.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, sourceDocument } from "@/lib/db/schema";
import { makeAuthzContext, authzFromActor, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createApiKey } from "@/lib/auth/api-keys";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createCollection } from "@/lib/providers/collections";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import type { SensitivityLevel } from "@/lib/confidentiality/levels";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import {
  createCompletionModel,
  setCompletionModelDefault,
  setCompletionModelHelperDefault,
} from "@/lib/providers/completion-models";
import { createRerankModel } from "@/lib/providers/rerank-models";
import {
  createTranscriptionModel,
  setTranscriptionModelDefault,
} from "@/lib/providers/transcription-models";
import { deleteCompletionModelCommand, deleteRerankModelCommand } from "@/lib/commands/providers";
import {
  attachServiceChannelCommand,
  attachServiceCollectionCommand,
  clearServiceRuntimePolicyCommand,
  createServiceCommand,
  diagnoseServiceChannelCommand,
  getServiceRuntimePolicyCommand,
  setServiceRuntimePolicyCommand,
} from "@/lib/commands/services";
import { loadServiceBySlug } from "@/lib/services/store";
import {
  createEvalSetCommand,
  promoteEvalArmCommand,
  startEvalRunCommand,
} from "@/lib/commands/evaluations";
import { resolveServiceRuntimePolicy } from "@/lib/services/runtime-policy";
import { resolveDeploymentRuntimeModels } from "@/lib/runtime/policy";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

const admin = (): AuthzContext =>
  makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-admin",
    ability: abilityForRole("admin"),
  });

let deploymentCompletionId: string;
let deploymentHelperId: string;
let deploymentTranscriptionId: string;
let deploymentRerankId: string;
let altCompletionId: string;
let altRerankId: string;
let collectionId: string;
let embeddingModelId: string;
let localCredentialId: string;

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE service, service_collection, service_channel, service_runtime_policy, eval_run, eval_set, data_source, source_document, api_key, api_key_collection, collection, embedding_model, completion_model, rerank_model, transcription_model, provider_credential, audit_log RESTART IDENTITY CASCADE`,
  );

  // A self-hosted credential clears every sensitivity level; the hosted one is
  // what the clearance gate refuses over sensitive content.
  const local = await createProviderCredential({
    kind: "openai-compatible",
    label: "local-vllm",
    apiKey: "sk-local-XXXX",
    baseUrl: "http://vllm.internal/v1",
    dataLocality: "self_hosted",
  });
  localCredentialId = local.id;

  const embedding = await createEmbeddingModel({
    name: "emb",
    providerCredentialId: local.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  embeddingModelId = embedding.id;
  const c = await createCollection({
    slug: "handbok",
    name: "Handbok",
    embeddingModelId: embedding.id,
  });
  collectionId = c.id;

  const completion = await createCompletionModel({
    name: "deployment-default",
    providerCredentialId: local.id,
    modelName: "llama-3",
  });
  deploymentCompletionId = completion.id;
  await setCompletionModelDefault(completion.id);

  const helper = await createCompletionModel({
    name: "deployment-helper",
    providerCredentialId: local.id,
    modelName: "llama-3-small",
  });
  deploymentHelperId = helper.id;
  await setCompletionModelHelperDefault(helper.id);

  const alt = await createCompletionModel({
    name: "alternative",
    providerCredentialId: local.id,
    modelName: "mistral",
  });
  altCompletionId = alt.id;

  const transcription = await createTranscriptionModel({
    name: "whisper",
    providerCredentialId: local.id,
    modelName: "whisper-1",
  });
  deploymentTranscriptionId = transcription.id;
  await setTranscriptionModelDefault(transcription.id);

  const rerank = await createRerankModel({
    name: "bge-default",
    providerCredentialId: local.id,
    modelName: "bge-reranker-base",
  });
  deploymentRerankId = rerank.id;

  const rerankAlt = await createRerankModel({
    name: "bge-large",
    providerCredentialId: local.id,
    modelName: "bge-reranker-large",
  });
  altRerankId = rerankAlt.id;
});

/**
 * Put one document at a given sensitivity into the shared knowledge space, so
 * `collectionMaxSensitivity` has something to report. The clearance gate reads
 * the high-water mark across a collection's DOCUMENTS, so an empty collection
 * sits at the column default and clears everything.
 */
async function seedSensitiveDocument(level: SensitivityLevel): Promise<void> {
  const source = await createPushDataSourceForCollection("handbok", { name: "Känslig källa" });
  await db.insert(sourceDocument).values({
    collectionId,
    dataSourceId: source.id,
    kind: "file",
    externalId: "kanslig-1",
    title: "Känsligt underlag",
    uri: "push://kanslig-1",
    mimeType: "text/plain",
    rawText: "Innehåll.",
    contentHash: Buffer.from("kanslig-1"),
    status: "ready",
    embeddingModelId: embeddingModelId,
    sensitivity: level,
    effectiveDate: new Date(),
  });
}

async function seedService(slug: string, withCollection = true): Promise<string> {
  await createServiceCommand(admin(), {
    slug,
    name: slug,
    purpose: "Svarar på frågor.",
    audience: "Handläggare",
  });
  if (withCollection) {
    await attachServiceCollectionCommand(admin(), slug, { collectionId });
  }
  return (await loadServiceBySlug(slug))!.id;
}

describe("no row means the deployment defaults", () => {
  it("resolves exactly what the deployment resolves, and reports zero overrides", async () => {
    const serviceId = await seedService("standard");

    const deployment = await resolveDeploymentRuntimeModels();
    const resolved = await resolveServiceRuntimePolicy(serviceId);
    expect(resolved).toEqual(deployment);

    const view = await getServiceRuntimePolicyCommand(admin(), "standard");
    expect(view.overrides).toBe(0);
    expect(view.declared.completion.mode).toBe("inherit");
    expect(view.resolved.completionModelId).toBe(deploymentCompletionId);
    expect(view.resolved.groundednessModelId).toBe(deploymentHelperId);
    expect(view.resolved.transcriptionModelId).toBe(deploymentTranscriptionId);
    // A registered default reranker is now reachable — it had no caller at all
    // before this table existed.
    expect(view.resolved.rerankModelId).toBe(deploymentRerankId);
  });

  it("an all-inherit save stores no row", async () => {
    const serviceId = await seedService("tom");
    await setServiceRuntimePolicyCommand(admin(), "tom", {
      completion: { mode: "inherit" },
      noMix: false,
    });
    const rows = await db.execute(
      sql`SELECT count(*)::int AS n FROM service_runtime_policy WHERE service_id = ${serviceId}`,
    );
    expect((rows as unknown as { n: number }[])[0]!.n).toBe(0);
  });
});

describe("inherit / disabled / pinned are three distinct states", () => {
  it("disabled resolves to null even though a deployment default exists", async () => {
    const serviceId = await seedService("utan-ljud");
    await setServiceRuntimePolicyCommand(admin(), "utan-ljud", {
      transcription: { mode: "disabled" },
      groundedness: { mode: "disabled" },
    });
    const resolved = await resolveServiceRuntimePolicy(serviceId);
    expect(resolved.transcriptionModelId).toBeNull();
    expect(resolved.groundednessModelId).toBeNull();
    // Untouched axes still inherit.
    expect(resolved.completionModelId).toBe(deploymentCompletionId);
  });

  it("pinned resolves to the pinned model and survives a default change", async () => {
    const serviceId = await seedService("pinnad");
    await setServiceRuntimePolicyCommand(admin(), "pinnad", {
      completion: { mode: "pinned", modelId: altCompletionId },
      rerank: { mode: "pinned", modelId: altRerankId },
    });
    expect((await resolveServiceRuntimePolicy(serviceId)).completionModelId).toBe(altCompletionId);

    // Move the deployment default: the pin does not follow it, an inherited
    // axis does.
    await setCompletionModelDefault(altCompletionId);
    const after = await resolveServiceRuntimePolicy(serviceId);
    expect(after.completionModelId).toBe(altCompletionId);
    expect(after.rerankModelId).toBe(altRerankId);
  });

  it("a per-axis patch leaves the other axes as declared", async () => {
    await seedService("delvis");
    await setServiceRuntimePolicyCommand(admin(), "delvis", {
      rerank: { mode: "pinned", modelId: altRerankId },
      authorityFloor: "approved",
    });
    await setServiceRuntimePolicyCommand(admin(), "delvis", { noMix: true });

    const view = await getServiceRuntimePolicyCommand(admin(), "delvis");
    expect(view.declared.rerank).toEqual({ mode: "pinned", modelId: altRerankId });
    expect(view.declared.authorityFloor).toBe("approved");
    expect(view.declared.noMix).toBe(true);
    expect(view.overrides).toBe(3);
  });

  it("clearing drops every override", async () => {
    const serviceId = await seedService("nollstalld");
    await setServiceRuntimePolicyCommand(admin(), "nollstalld", {
      completion: { mode: "disabled" },
      authorityFloor: "reviewed",
    });
    await clearServiceRuntimePolicyCommand(admin(), "nollstalld");

    const deployment = await resolveDeploymentRuntimeModels();
    expect(await resolveServiceRuntimePolicy(serviceId)).toEqual(deployment);
    const rows = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.service.clear_runtime_policy"));
    expect(rows).toHaveLength(1);
  });
});

describe("two services on one deployment", () => {
  it("resolve different models and floors", async () => {
    const aId = await seedService("tjanst-a");
    const bId = await seedService("tjanst-b");

    await setServiceRuntimePolicyCommand(admin(), "tjanst-a", {
      completion: { mode: "pinned", modelId: altCompletionId },
      rerank: { mode: "pinned", modelId: altRerankId },
      authorityFloor: "approved",
    });

    const a = await resolveServiceRuntimePolicy(aId);
    const b = await resolveServiceRuntimePolicy(bId);
    expect(a.completionModelId).toBe(altCompletionId);
    expect(b.completionModelId).toBe(deploymentCompletionId);
    expect(a.rerankModelId).toBe(altRerankId);
    expect(b.rerankModelId).toBe(deploymentRerankId);
    expect(a.authorityFloor).toBe("approved");
    expect(b.authorityFloor).toBeNull();
  });
});

describe("validation of a pinned model", () => {
  it("refuses a model id that does not exist", async () => {
    await seedService("trasig");
    await expect(
      setServiceRuntimePolicyCommand(admin(), "trasig", {
        completion: { mode: "pinned", modelId: "00000000-0000-4000-8000-0000000000ff" },
      }),
    ).rejects.toMatchObject({ code: "RUNTIME_POLICY_MODEL_MISSING" });
  });

  it("refuses a model of the wrong kind (a rerank id on the completion axis)", async () => {
    await seedService("felaktig");
    await expect(
      setServiceRuntimePolicyCommand(admin(), "felaktig", {
        completion: { mode: "pinned", modelId: deploymentRerankId },
      }),
    ).rejects.toMatchObject({ code: "RUNTIME_POLICY_MODEL_MISSING" });
  });

  it("refuses a model whose credential may not process the service's content", async () => {
    await seedService("kanslig");
    await seedSensitiveDocument("confidential");

    const hosted = await createProviderCredential({
      kind: "openai",
      label: "hosted",
      apiKey: "sk-hosted-XXXX",
      dataLocality: "external",
    });
    const hostedModel = await createCompletionModel({
      name: "hosted-gpt",
      providerCredentialId: hosted.id,
      modelName: "gpt-4o",
    });

    await expect(
      setServiceRuntimePolicyCommand(admin(), "kanslig", {
        completion: { mode: "pinned", modelId: hostedModel.id },
      }),
    ).rejects.toMatchObject({ code: "RUNTIME_POLICY_MODEL_CLEARANCE" });

    // The self-hosted model over the same content is fine — the refusal is
    // about data residency, not about pinning as such.
    await expect(
      setServiceRuntimePolicyCommand(admin(), "kanslig", {
        completion: { mode: "pinned", modelId: altCompletionId },
      }),
    ).resolves.toMatchObject({ completion: { mode: "pinned", modelId: altCompletionId } });
    expect(localCredentialId).toBeTruthy();
  });
});

describe("a pinned model cannot be deleted out from under a service", () => {
  it("refuses deletion of a pinned rerank model and names the service count", async () => {
    await seedService("beroende");
    await setServiceRuntimePolicyCommand(admin(), "beroende", {
      rerank: { mode: "pinned", modelId: altRerankId },
    });
    await expect(deleteRerankModelCommand(admin(), altRerankId)).rejects.toThrow(
      /pinned by 1 service/i,
    );
  });

  it("refuses deletion of a completion model pinned on the groundedness axis", async () => {
    await seedService("grundad");
    await setServiceRuntimePolicyCommand(admin(), "grundad", {
      groundedness: { mode: "pinned", modelId: altCompletionId },
    });
    await expect(deleteCompletionModelCommand(admin(), altCompletionId)).rejects.toThrow(
      /pinned by 1 service/i,
    );
  });

  it("allows deletion once the pin is gone", async () => {
    await seedService("frigjord");
    await setServiceRuntimePolicyCommand(admin(), "frigjord", {
      rerank: { mode: "pinned", modelId: altRerankId },
    });
    await clearServiceRuntimePolicyCommand(admin(), "frigjord");
    await expect(deleteRerankModelCommand(admin(), altRerankId)).resolves.toMatchObject({
      deleted: true,
    });
  });
});

describe("the authority floor attenuates upward only", () => {
  it("a delegated caller may raise the floor but not lower or clear it", async () => {
    // The calling grant is a channel of a service that fixes `approved`.
    await seedService("parent");
    await setServiceRuntimePolicyCommand(admin(), "parent", { authorityFloor: "approved" });
    const grant = await createApiKey({
      name: "parent-kanal",
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
    });
    await attachServiceChannelCommand(admin(), "parent", {
      apiKeyId: grant.id,
      mode: "direct_mcp",
    });
    const delegated = authzFromActor({
      kind: "api-key",
      apiKeyId: grant.id,
      capabilities: ["knowledge"],
    });

    await seedService("child");

    // Lowering is refused.
    await expect(
      setServiceRuntimePolicyCommand(delegated, "child", { authorityFloor: "draft" }),
    ).rejects.toMatchObject({ code: "RUNTIME_POLICY_FLOOR_LOWERED" });
    // Clearing is the lowest setting of all — also refused.
    await expect(
      setServiceRuntimePolicyCommand(delegated, "child", { authorityFloor: null }),
    ).rejects.toMatchObject({ code: "RUNTIME_POLICY_FLOOR_LOWERED" });
    // Raising is fine.
    await expect(
      setServiceRuntimePolicyCommand(delegated, "child", {
        authorityFloor: "contractual_or_legal",
      }),
    ).resolves.toMatchObject({ authorityFloor: "contractual_or_legal" });
  });

  it("an operator is unrestricted, exactly like the reach ceiling", async () => {
    await seedService("operator-styrd");
    await expect(
      setServiceRuntimePolicyCommand(admin(), "operator-styrd", { authorityFloor: "draft" }),
    ).resolves.toMatchObject({ authorityFloor: "draft" });
  });
});

describe("channel diagnosis reports what the channel runs on", () => {
  it("carries the resolved policy and the override count", async () => {
    await seedService("diagnos");
    await setServiceRuntimePolicyCommand(admin(), "diagnos", {
      transcription: { mode: "disabled" },
    });
    const grant = await createApiKey({
      name: "diagnos-kanal",
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
    });
    await attachServiceChannelCommand(admin(), "diagnos", {
      apiKeyId: grant.id,
      mode: "direct_mcp",
    });

    const diagnosis = await diagnoseServiceChannelCommand(admin(), "diagnos", {
      apiKeyId: grant.id,
    });
    expect(diagnosis.runtime.overrides).toBe(1);
    expect(diagnosis.runtime.transcriptionModelId).toBeNull();
    expect(diagnosis.runtime.completionModelId).toBe(deploymentCompletionId);
  });
});

describe("promoting an eval arm into the service", () => {
  it("writes the winning arm's reranker into the service's live policy", async () => {
    const serviceId = await seedService("utvarderad");
    const grant = await createApiKey({
      name: "utvarderad-kanal",
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
    });
    await attachServiceChannelCommand(admin(), "utvarderad", {
      apiKeyId: grant.id,
      mode: "direct_mcp",
    });

    const set = await createEvalSetCommand(admin(), {
      name: "Kvalitetsmätning",
      collectionIds: [collectionId],
      matchGrain: "document",
    });
    const run = await startEvalRunCommand(admin(), {
      evalSetId: set.id,
      armA: {
        label: "med omrangordning",
        tool: "search_knowledge",
        source: { kind: "grant", apiKeyId: grant.id },
        params: { rerankOverride: altRerankId },
      },
    });

    const promoted = await promoteEvalArmCommand(admin(), { runId: run.id, arm: "a" });
    expect(promoted).toMatchObject({ serviceSlug: "utvarderad", changed: ["rerank"] });
    expect((await resolveServiceRuntimePolicy(serviceId)).rerankModelId).toBe(altRerankId);
  });

  it("refuses an arm that runs on a standalone grant — there is no service to write into", async () => {
    const standalone = await createApiKey({
      name: "fristaende",
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
    });
    const set = await createEvalSetCommand(admin(), {
      name: "Fristående mätning",
      collectionIds: [collectionId],
      matchGrain: "document",
    });
    const run = await startEvalRunCommand(admin(), {
      evalSetId: set.id,
      armA: {
        label: "arm",
        tool: "search_knowledge",
        source: { kind: "grant", apiKeyId: standalone.id },
        params: { rerankOverride: altRerankId },
      },
    });

    await expect(promoteEvalArmCommand(admin(), { runId: run.id, arm: "a" })).rejects.toMatchObject(
      {
        code: "EVAL_ARM_NOT_SERVICE_OWNED",
      },
    );
  });
});
