import { NextResponse, type NextRequest } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import type { HealthWindow } from "@/lib/health/aggregates";
import { loadTimeseriesBundle } from "@/lib/health/timeseries";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { denied } = await requireCanApi("read", "Health");
  if (denied) return denied;

  const window = (req.nextUrl.searchParams.get("window") ?? "24h") as HealthWindow;
  if (window !== "24h" && window !== "7d") {
    return NextResponse.json({ error: "window must be 24h or 7d" }, { status: 400 });
  }

  const data = await loadTimeseriesBundle(window);
  return NextResponse.json(data);
}
