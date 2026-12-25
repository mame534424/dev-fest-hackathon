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
  HapticFeedback?: {
    impactOccurred(style: "light" | "medium" | "heavy" | "rigid" | "soft"): void;
    selectionChanged?(): void;
  };
  /** Bot API 7.7+. Stops a downward swipe in the app from closing it. */
  disableVerticalSwipes?(): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  setBottomBarColor?(color: string): void;
  onEvent?(event: "themeChanged" | "viewportChanged", callback: () => void): void;
  offEvent?(event: "themeChanged" | "viewportChanged", callback: () => void): void;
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

export function selectionFeedback(): void {
  try {
    getWebApp()?.HapticFeedback?.selectionChanged?.();
  } catch {
    // Older Telegram versions: no haptics.
  }
}

const CANVAS = { light: "#f2f4f5", dark: "#0f0f12" } as const;

/**
 * Applies our light or dark palette (following Telegram's colour scheme, or the system outside
 * Telegram) and paints Telegram's header and background to match. Returns a cleanup function.
 */
export function syncTheme(): () => void {
  const webApp = getWebApp();
  const apply = () => {
    const scheme = webApp?.initData ? (webApp.colorScheme ?? "light") : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    document.documentElement.dataset.theme = scheme;
    try {
      webApp?.setHeaderColor?.(CANVAS[scheme]);
      webApp?.setBackgroundColor?.(CANVAS[scheme]);
      webApp?.setBottomBarColor?.(CANVAS[scheme]);
    } catch {
      // Older Telegram versions: keep Telegram's own colours.
    }
  };
  apply();
  webApp?.onEvent?.("themeChanged", apply);
  return () => webApp?.offEvent?.("themeChanged", apply);
}

/** Scrolling down inside the chat must scroll, not close the Mini App. */
export function keepOpenOnSwipe(): void {
  try {
    getWebApp()?.disableVerticalSwipes?.();
  } catch {
    // Older Telegram versions do not have it.
  }
}
