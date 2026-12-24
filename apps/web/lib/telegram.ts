// Typed access to Telegram's Mini App script (https://telegram.org/js/telegram-web-app.js),
// which the root layout loads. Only the parts this app uses are declared.

interface TelegramWebApp {
  /** Signed login data. Empty when the page is opened outside Telegram. */
  initData: string;
  ready(): void;
  expand(): void;
  openLink(url: string): void;
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

export function getWebApp(): TelegramWebApp | undefined {
  return typeof window === "undefined" ? undefined : window.Telegram?.WebApp;
}

/** The signed initData string, or "" outside Telegram. */
export function getInitData(): string {
  return getWebApp()?.initData ?? "";
}
