import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { CollectionCreateSchema } from "@/lib/schemas/collection";
import { createCollectionWithPairedMcp, listCollections } from "@/lib/providers/collections";
import { addResourceTags } from "@/lib/resource-tags";
import { deriveDomainLabel, normalizeDomainKey } from "@/lib/auth/domain-scope";

export const dynamic = "force-dynamic";

/**
 * `POST /api/collections` (operator REST, session cookie) — creates a
 * fully-specified `{ slug, name }` collection together with its paired knowledge
 * MCP endpoint, returning `{ collection, mcpServer }`.
 */
export async function POST(request: Request) {
  const { scope, denied } = await requireCanApi("update", "Collection");
  if (denied) return denied;

  const parsed = CollectionCreateSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  // A scoped operator must file the collection under one of their own domains;
  // an admin may optionally tag it into any domain (normalised to `dept:*`).
  const { domainKey: rawDomainKey, ...createInput } = parsed.data;
  const domainKey = normalizeDomainKey(rawDomainKey);
  if (!scope.unscoped && (!domainKey || !scope.ownedDomainKeys.includes(domainKey))) {
    return NextResponse.json(
      { error: "a scoped operator must create the collection in one of their own domains" },
      { status: 403 },
    );
  }

  try {
    const created = await createCollectionWithPairedMcp({
      ...createInput,
      externallyManaged: true,
    });
    if (domainKey) {
      await addResourceTags([
        {
          resourceType: "collection",
          resourceId: created.collection.id,
          key: domainKey,
          label: deriveDomainLabel(domainKey),
        },
      ]);
    }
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
  const { scope, denied } = await requireCanApi("read", "Collection");
  if (denied) return denied;

  const items = await listCollections(scope);
  return NextResponse.json({ items });
}
