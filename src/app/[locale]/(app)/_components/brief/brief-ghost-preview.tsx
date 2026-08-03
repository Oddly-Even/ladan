import { getTranslations } from "next-intl/server";
import { SectionShell } from "./brief-chain-section";

/**
 * Mode 03's ghost preview — what the question list WOULD look like with
 * tracking on. Deliberately unmistakable for real data: dimmed, dashed frame,
 * a mono "Förhandsvisning" tag, non-interactive, and hidden from assistive
 * tech (it is illustration, not content).
 */
export async function BriefGhostPreview() {
  const t = await getTranslations("Brief.untracked.ghost");
  const rows = [0, 1, 2, 3] as const;
  return (
    <SectionShell heading={t("heading")}>
      <div className="border-border-strong relative rounded-[13px] border border-dashed px-5 py-2">
        {/* `text-muted-foreground`, not `text-faint`: this tag is exposed to
         * assistive tech (it is what tells you the rows below are fake), so
         * it has to clear AA — `--faint` is for decorative glyphs. */}
        <span className="text-muted-foreground bg-background absolute -top-2 right-4 px-1.5 font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
          {t("label")}
        </span>
        <div
          aria-hidden
          className="divide-border-soft pointer-events-none divide-y opacity-45 select-none"
        >
          {rows.map((i) => (
            <div key={i} className="flex items-baseline justify-between gap-4 py-[11px]">
              <span className="text-foreground truncate text-[14px]">{t(`rows.${i}.q`)}</span>
              <span
                className={`shrink-0 font-mono text-[12px] ${i === 2 ? "text-warning" : "text-muted-foreground"}`}
              >
                {t(`rows.${i}.meta`)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </SectionShell>
  );
}
