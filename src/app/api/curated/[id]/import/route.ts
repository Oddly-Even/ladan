/**
 * Import an OKF bundle zip into a curated source (operator-session auth). The
 * request body is the raw zip bytes. Two-pass upsert + sweep happens in the
 * command; the response reports how many docs were upserted/deleted.
 */
import { authzFromSession, requireCanApi } from "@/lib/auth/authz";
import { importCuratedBundleCommand } from "@/lib/commands/curated";

export const dynamic = "force-dynamic";

const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;

type Params = Promise<{ id: string }>;

export async function POST(request: Request, ctx: { params: Params }) {
  const { denied } = await requireCanApi("update", "Source");
  if (denied) return denied;
  const { id } = await ctx.params;

  const buf = await request.arrayBuffer();
  if (buf.byteLength === 0) {
    return Response.json({ error: "empty request body" }, { status: 400 });
  }
  if (buf.byteLength > MAX_BUNDLE_BYTES) {
    return Response.json({ error: "bundle too large" }, { status: 413 });
  }

  try {
    const result = await importCuratedBundleCommand(
      await authzFromSession(),
      id,
      new Uint8Array(buf),
    );
    return Response.json(result);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "import failed" },
      { status: 400 },
    );
  }
}
