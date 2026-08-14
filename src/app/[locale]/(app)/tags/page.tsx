import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Tags } from "lucide-react";
import { authzFromSession, requireCan } from "@/lib/auth/authz";
import { listTagVocabularyCommand } from "@/lib/commands/tags";
import { documentMatchCountsByTag } from "@/lib/document-tags";
import { PageHeader } from "@/components/ui/page-header";
import { TagsManager } from "./tags-manager";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Tags");
  return { title: t("meta.title"), description: t("meta.description") };
}

export default async function TagsPage() {
  await requireCan("read", "Tag");
  const [{ vocabulary, usage }, docCountMap] = await Promise.all([
    listTagVocabularyCommand(await authzFromSession()),
    documentMatchCountsByTag(),
  ]);
  const t = await getTranslations("Tags");

  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-8">
      <PageHeader
        eyebrow={
          <>
            <Tags className="size-3.5" aria-hidden />
            {t("eyebrow")}
          </>
        }
        title={t("title")}
        subtitle={t("subtitle")}
      />
      <TagsManager
        vocabulary={vocabulary}
        usage={usage}
        docCounts={Object.fromEntries(docCountMap)}
      />
    </div>
  );
}
