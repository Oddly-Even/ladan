import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { resolveProvisioningBearer } from "@/lib/auth/provisioning";
import {
  CollectionCreateSchema,
  ExternalKnowledgeCollectionCreateSchema,
} from "@/lib/schemas/collection";
import { createCollectionWithPairedMcp, listCollections } from "@/lib/providers/collections";
import { provisionExternalKnowledgeCollection } from "@/lib/providers/external-knowledge";
import { recordAudit } from "@/lib/audit/recorder";

export const dynamic = "force-dynamic";

/**
 * `POST /api/collections` is dual-mode:
 *   - **Provisioning bearer** (an `api_key` with the `provisioning` authority) —
 *     the external-knowledge-provider path. The caller sends just `{ name }`;
 *     Ladan creates the collection + a live per-collection MCP endpoint and
 *     returns the MCP block (endpoint + per-collection token). Used by Eneo.
 *   - **Session cookie** (operator REST) — the existing path: a fully-specified
 *     `{ slug, name }` body, returns `{ collection, mcpServer }`.
 *
 * The bearer header decides which path runs, so the operator surface is
 * unchanged and Eneo's static-bearer calls stop 401-ing.
 */
export async function POST(request: Request) {
  if ((request.headers.get("authorization") ?? "").startsWith("Bearer ")) {
    return provisioningCreate(request);
  }
  return sessionCreate(request);
}

async function provisioningCreate(request: Request) {
  const auth = await resolveProvisioningBearer(request);
  if (auth.denied) return auth.denied;

  const parsed = ExternalKnowledgeCollectionCreateSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  const startedAt = Date.now();
  try {
    const provision = await provisionExternalKnowledgeCollection(parsed.data);
    await recordAudit({
      action: "collection.provision",
      actorKind: "api-key",
      actorRef: auth.apiKeyId,
      targetType: "collection",
      targetId: provision.id,
      params: { slug: provision.slug, name: provision.name },
      result: "ok",
      latencyMs: Date.now() - startedAt,
    });
    return NextResponse.json(provision, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordAudit({
      action: "collection.provision",
      actorKind: "api-key",
      actorRef: auth.apiKeyId,
      targetType: "collection",
      params: { name: parsed.data.name },
      result: "error",
      errorMessage: message.slice(0, 1000),
      latencyMs: Date.now() - startedAt,
    });
    if (
      typeof err === "object" &&
      err &&
      "code" in err &&
      (err as { code: string }).code === "23505"
    ) {
      return NextResponse.json({ error: "slug already taken" }, { status: 409 });
    }
    if (message.includes("no default embedding model configured")) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    if (message.includes("not found")) {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    throw err;
  }
}

async function sessionCreate(request: Request) {
  const { denied } = await requireCanApi("update", "Collection");
  if (denied) return denied;

  const parsed = CollectionCreateSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const created = await createCollectionWithPairedMcp({
      ...parsed.data,
      externallyManaged: true,
    });
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Postgres unique violation surfaces as code 23505 in postgres.js.
    if (
      typeof err === "object" &&
      err &&
      "code" in err &&
      (err as { code: string }).code === "23505"
    ) {
      return NextResponse.json({ error: "slug already taken" }, { status: 409 });
    }
    if (message.includes("no default embedding model configured")) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    if (message.includes("not found")) {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    throw err;
  }
}

export async function GET(_request: Request) {
  const { denied } = await requireCanApi("read", "Collection");
  if (denied) return denied;

  const items = await listCollections();
  return NextResponse.json({ items });
}
