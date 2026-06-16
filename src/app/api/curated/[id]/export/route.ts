/**
 * Download a curated source as an OKF bundle zip (operator-session auth). The
 * import counterpart is POST `/api/curated/{id}/import`.
 */
import { authzFromSession, requireCanApi } from "@/lib/auth/authz";
import { exportCuratedBundleCommand } from "@/lib/commands/curated";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

export async function GET(_request: Request, ctx: { params: Params }) {
  const { denied } = await requireCanApi("read", "Source");
  if (denied) return denied;
  const { id } = await ctx.params;
  try {
    const { filename, bytes } = await exportCuratedBundleCommand(await authzFromSession(), id);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "export failed" },
      { status: 404 },
    );
  }
}
