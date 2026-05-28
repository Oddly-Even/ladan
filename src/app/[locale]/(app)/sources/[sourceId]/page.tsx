import { redirect } from "@/i18n/navigation";
import type { AppLocale } from "@/i18n/routing";

export default async function SourceRedirectPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: AppLocale; sourceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale, sourceId } = await params;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (Array.isArray(value)) {
      for (const item of value) query.append(key, item);
    } else if (value !== undefined) {
      query.set(key, value);
    }
  }
  const suffix = query.toString();
  redirect({ href: suffix ? `/crawls/${sourceId}?${suffix}` : `/crawls/${sourceId}`, locale });
}
