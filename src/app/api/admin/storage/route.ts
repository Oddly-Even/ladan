/**
 * Machine-readable platform-storage snapshot for a central billing control
 * plane. Single-tenant per deployment, so this returns one instance's global
 * footprint; the control plane scrapes one row per customer instance with an
 * admin API key and rolls hosting cost up across them. See
 * `docs/storage-metering.md`.
 *
 * English-only machine route (no locale prefix), gated like the health
 * timeseries route. Mirrors the `/usage` page's `StorageStats` shape exactly.
 */
import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { loadStorageStats } from "@/lib/storage-metrics/aggregates";

export const dynamic = "force-dynamic";

export async function GET() {
  const { denied } = await requireCanApi("read", "Usage");
  if (denied) return denied;

  const stats = await loadStorageStats();
  return NextResponse.json(stats);
}
