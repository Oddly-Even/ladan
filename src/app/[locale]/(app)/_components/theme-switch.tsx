"use client";

import { useSyncExternalStore } from "react";
import { useTheme } from "next-themes";
import { useTranslations } from "next-intl";
import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils";

type ThemeOption = {
  value: "light" | "dark" | "system";
  icon: typeof Sun;
  labelKey: "light" | "system" | "dark";
};

const OPTIONS: ThemeOption[] = [
  { value: "light", icon: Sun, labelKey: "light" },
  { value: "system", icon: Monitor, labelKey: "system" },
  { value: "dark", icon: Moon, labelKey: "dark" },
];

const NO_SUBSCRIBE = () => () => {};
const getMountedSnapshot = () => true;
const getMountedServerSnapshot = () => false;

/**
 * Three-icon segmented control. `next-themes` applies the resolved class via
 * an inline script before hydration, so page colors are correct from first
 * paint — but the React tree on the server can't know the persisted theme,
 * so we render `aria-checked` matching the server (everything unselected)
 * during the hydration render and only swap to the real active segment after
 * mount. `useSyncExternalStore` is the canonical way to gate this without
 * tripping the `react-hooks/set-state-in-effect` rule.
 */
export function ThemeSwitch() {
  const { theme, setTheme } = useTheme();
  const t = useTranslations("Theme");
  const mounted = useSyncExternalStore(NO_SUBSCRIBE, getMountedSnapshot, getMountedServerSnapshot);
  const active = mounted ? (theme ?? "system") : null;

  return (
    <div
      role="radiogroup"
      aria-label={t("ariaLabel")}
      className="border-border-subtle bg-surface-1 flex items-center justify-between gap-0.5 rounded-md border p-0.5"
    >
      {OPTIONS.map((opt) => {
        const Icon = opt.icon;
        const isActive = active === opt.value;
        const label = t(opt.labelKey);
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={isActive}
            aria-label={label}
            title={label}
            onClick={() => setTheme(opt.value)}
            className={cn(
              "flex flex-1 items-center justify-center rounded py-1 transition-colors duration-150 ease-[var(--ease-out-quart)]",
              isActive
                ? "bg-surface-2 text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" strokeWidth={1.75} />
          </button>
        );
      })}
    </div>
  );
}
