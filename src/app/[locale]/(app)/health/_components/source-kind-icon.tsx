import { FileText, Globe, Landmark, NotebookPen, Webhook } from "lucide-react";

import type { SourceKind } from "@/lib/sources/source-catalog-types";

/** Per-kind glyph — mirrors the collection catalog panel's `KIND_ICON`. */
export const KIND_ICON: Record<SourceKind, typeof Globe> = {
  web: Globe,
  file: FileText,
  curated: NotebookPen,
  dataset: Landmark,
  push: Webhook,
};
