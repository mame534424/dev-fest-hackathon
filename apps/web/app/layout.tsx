import type { Metadata, Viewport } from "next";
import { Inter, Noto_Sans_Ethiopic } from "next/font/google";
import Script from "next/script";
import "./globals.css";

// Fonts are downloaded at build time and served from our own domain.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const ethiopic = Noto_Sans_Ethiopic({ subsets: ["ethiopic"], weight: ["400", "500", "600"], variable: "--font-ethiopic", display: "swap" });

export const metadata: Metadata = {
  title: "Nujum Electronics Assistant",
  description: "Find laptops, phones and TVs from real Ethiopian listings, in English or Amharic.",
  applicationName: "Nujum",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Keyboard resizes the visual viewport only; the app follows it (see useViewport).
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f2f4f5" },
    { media: "(prefers-color-scheme: dark)", color: "#0f0f12" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning className={`${inter.variable} ${ethiopic.variable}`}>
      <head>
        {/* Telegram's official Mini App script: provides window.Telegram.WebApp.initData. */}
        <Script src="https://telegram.org/js/telegram-web-app.js" strategy="beforeInteractive" />
        {/* Pick light or dark before the first paint, so the page does not flash. */}
        <Script id="theme" strategy="beforeInteractive">
          {`try{var s=window.Telegram&&Telegram.WebApp&&Telegram.WebApp.initData?Telegram.WebApp.colorScheme:null;document.documentElement.dataset.theme=s||(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light")}catch(e){}`}
        </Script>
      </head>
      <body className="bg-bg font-sans text-fg antialiased">{children}</body>
    </html>
  );
}
