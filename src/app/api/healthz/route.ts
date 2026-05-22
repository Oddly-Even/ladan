import { NextResponse } from "next/server";

const bootTime = Date.now();

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({
    status: "ok",
    service: "ladan",
    uptimeMs: Date.now() - bootTime,
  });
}
