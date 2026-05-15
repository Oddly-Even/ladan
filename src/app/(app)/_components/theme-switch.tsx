"use client";

import { useSyncExternalStore } from "react";
import { useTheme } from "next-themes";
import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils";

type ThemeOption = { value: "light" | "dark" | "system"; icon: typeof Sun; label: string };

const OPTIONS: ThemeOption[] = [
  { value: "light", icon: Sun, label: "Light" },
  { value: "system", icon: Monitor, label: "System" },
  { value: "dark", icon: Moon, label: "Dark" },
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
  const mounted = useSyncExternalStore(
    NO_SUBSCRIBE,
    getMountedSnapshot,
    getMountedServerSnapshot,
  );
  const active = mounted ? (theme ?? "system") : null;

  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className="border-border-subtle bg-surface-1 flex items-center justify-between gap-0.5 rounded-md border p-0.5"
    >
      {OPTIONS.map((opt) => {
        const Icon = opt.icon;
        const isActive = active === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={isActive}
            aria-label={opt.label}
            title={opt.label}
            onClick={() => setTheme(opt.value)}
            className={cn(
              "ease-[var(--ease-out-quart)] flex flex-1 items-center justify-center rounded py-1 transition-colors duration-150",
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
