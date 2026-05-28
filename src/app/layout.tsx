import "./globals.css";
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { getLocale } from "next-intl/server";
import { cn } from "@/lib/utils";
import { ThemeProvider } from "@/components/theme-provider";

const geist = Geist({ subsets: ["latin"], variable: "--font-sans" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono" });

// Per-page titles come from each route's `generateMetadata` (so they can be
// localized); the template here appends " · Ladan" so the tab reads e.g.
// "Källor · Ladan", and unset routes fall back to the bare "Ladan" default
// instead of a blank tab. "Ladan" is a product name and stays untranslated.
// `/api-docs` (the one non-locale UI route) sets its own title.
export const metadata: Metadata = {
  title: { default: "Ladan", template: "%s · Ladan" },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Routes under `[locale]` set the locale via middleware + setRequestLocale;
  // `/api-docs` (matcher-excluded) gets `routing.defaultLocale` from the
  // hasLocale fallback in `src/i18n/request.ts`.
  const locale = await getLocale();
  return (
    <html
      lang={locale}
      className={cn("font-sans", geist.variable, geistMono.variable)}
      suppressHydrationWarning
    >
      <body>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
