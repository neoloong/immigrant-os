import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Immigrant OS",
  description: "Your saved immigration dates, documents, receipts and review tasks in one place.",
  applicationName: "Immigrant OS",
  other: { "codex-preview": "development", viewport: "width=device-width, initial-scale=1, viewport-fit=cover" },
  icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
};
// vinext 0.0.50's ViewportHead omits viewportFit. Emit the complete value via
// MetadataHead above and unset its default width/scale so it emits no second tag.
// Keep theme color here. The rendered-head and built Worker tests guard this
// compatibility path; remove it when vinext supports viewportFit natively.
export const viewport: Viewport = { width: undefined, initialScale: undefined, themeColor: "#ffffff", viewportFit: "cover" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body className={`${geistSans.variable} ${geistMono.variable}`}>{children}</body></html>;
}
