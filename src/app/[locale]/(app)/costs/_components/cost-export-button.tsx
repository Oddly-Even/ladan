"use client";

import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * "Exportera CSV" button. The CSV is built on the server (consistent with the
 * rendered tables) and passed in as a string; this just triggers a client-side
 * blob download — no server roundtrip on click.
 */
export function CostExportButton({
  csv,
  filename,
  label,
}: {
  csv: string;
  filename: string;
  label: string;
}) {
  function download() {
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Button
      type="button"
      variant="outline"
      onClick={download}
      className="h-11 gap-2 rounded-2xl px-4 text-[14px] font-semibold"
    >
      <Download />
      {label}
    </Button>
  );
}
