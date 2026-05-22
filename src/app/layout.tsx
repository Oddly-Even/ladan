import "./globals.css";
import { Geist, Geist_Mono } from "next/font/google";
import { getLocale } from "next-intl/server";
import { cn } from "@/lib/utils";
import { ThemeProvider } from "@/components/theme-provider";

const geist = Geist({ subsets: ["latin"], variable: "--font-sans" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono" });

// The static `metadata` export is intentionally absent — page-level titles
// are produced by `generateMetadata` in each route so they can be localized.
// `/api-docs` (the one non-locale UI route) sets its own title.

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
