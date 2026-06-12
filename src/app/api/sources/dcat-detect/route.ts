import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { probeDcat } from "@/lib/dcat/consumer/probe";

export const dynamic = "force-dynamic";

/**
 * Probe a URL as a DCAT source for the add-source dialog: stream kind
 * (catalog snapshot / DCAT-AP Feed / foreign LDES), catalog title, and
 * dataset/distribution counts. `{ found: false }` when nothing parses.
 */
export async function GET(request: Request) {
  const { denied } = await requireCanApi("read", "Source");
  if (denied) return denied;

  const { searchParams } = new URL(request.url);
  const url = searchParams.get("url")?.trim();
  if (!url) {
    return NextResponse.json({ error: "missing ?url parameter" }, { status: 400 });
  }

  const result = await probeDcat(url);
  if (!result) return NextResponse.json({ found: false });
  return NextResponse.json({ found: true, ...result });
}
