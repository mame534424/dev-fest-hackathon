// Typed access to Telegram's Mini App script (https://telegram.org/js/telegram-web-app.js),
// which the root layout loads. Only the parts this app uses are declared.

interface BackButton {
  show(): void;
  hide(): void;
  onClick(callback: () => void): void;
  offClick(callback: () => void): void;
}

interface TelegramWebApp {
  /** Signed login data. Empty when the page is opened outside Telegram. */
  initData: string;
  /** NOT verified. Use only for harmless choices such as the UI language. */
  initDataUnsafe?: { user?: { first_name?: string; language_code?: string } };
  colorScheme?: "light" | "dark";
  ready(): void;
  expand(): void;
  openLink(url: string): void;
  openTelegramLink?(url: string): void;
  BackButton?: BackButton;
  HapticFeedback?: { impactOccurred(style: "light" | "medium" | "heavy" | "rigid" | "soft"): void };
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

export function isInsideTelegram(): boolean {
  return getInitData() !== "";
}

/** Telegram's own language setting, for the UI language only. */
export function telegramLanguage(): string | undefined {
  return getWebApp()?.initDataUnsafe?.user?.language_code;
}

/**
 * Opens the original post. t.me links open inside Telegram; other sites in the browser.
 * Only http(s) links are ever opened.
 */
export function openExternal(url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  const webApp = getWebApp();
  const isTelegramLink = /^https:\/\/t\.me\//i.test(url);
  if (webApp && isTelegramLink && webApp.openTelegramLink) webApp.openTelegramLink(url);
  else if (webApp) webApp.openLink(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

/** Shows Telegram's back button while `active`; calls `onBack` when it is pressed. */
export function bindBackButton(onBack: () => void): () => void {
  const button = getWebApp()?.BackButton;
  if (!button) return () => {};
  button.show();
  button.onClick(onBack);
  return () => {
    button.offClick(onBack);
    button.hide();
  };
}

export function tapFeedback(): void {
  try {
    getWebApp()?.HapticFeedback?.impactOccurred("light");
  } catch {
    // Older Telegram versions: no haptics.
  }
}
