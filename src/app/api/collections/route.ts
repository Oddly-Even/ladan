import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { CollectionCreateSchema } from "@/lib/schemas/collection";
import { createCollection, listCollections } from "@/lib/providers/collections";

export const dynamic = "force-dynamic";

/**
 * `POST /api/collections` (operator REST, session cookie) — creates a
 * fully-specified `{ slug, name }` collection, returning `{ collection }`. No
 * MCP endpoint is minted: a service channel's endpoint is derived from the
 * channel, and configured endpoints are a hand-made specialist surface.
 */
export async function POST(request: Request) {
  const { denied } = await requireCanApi("update", "Collection");
  if (denied) return denied;

  const parsed = CollectionCreateSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const collection = await createCollection({ ...parsed.data, externallyManaged: true });
    return NextResponse.json({ collection }, { status: 201 });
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
