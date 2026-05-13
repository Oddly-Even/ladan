import { NextResponse } from "next/server";

const bootTime = Date.now();

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({
    status: "ok",
    service: "eneo-knowledge",
    uptimeMs: Date.now() - bootTime,
  });
}
