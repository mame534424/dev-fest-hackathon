import type { Metadata, Viewport } from "next";
import Script from "next/script";
import "./globals.css";

export const metadata: Metadata = {
  title: "Electronics Assistant",
  description: "Find laptops, phones and TVs from real Ethiopian listings, in English or Amharic.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Telegram's official Mini App script: provides window.Telegram.WebApp.initData. */}
        <Script src="https://telegram.org/js/telegram-web-app.js" strategy="beforeInteractive" />
      </head>
      <body className="bg-bg text-fg antialiased">{children}</body>
    </html>
  );
}
