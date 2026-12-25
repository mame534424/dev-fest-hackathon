"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { getInitData, getWebApp } from "@/lib/telegram";

type State =
  | { status: "loading" }
  | { status: "ready"; firstName: string }
  | { status: "outside-telegram" }
  | { status: "expired" }
  | { status: "denied" }
  | { status: "unreachable" };

// Task 2 demo: proves the login works by asking the API who we are.
export function Greeting() {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    const webApp = getWebApp();
    webApp?.ready();
    webApp?.expand();

    const controller = new AbortController();
    (async () => {
      try {
        const res = await apiFetch("/me", { signal: controller.signal });
        if (res.ok) {
          const body = (await res.json()) as { firstName: string };
          setState({ status: "ready", firstName: body.firstName });
          return;
        }
        const body = (await res.json().catch(() => ({}))) as { reason?: string };
        if (!getInitData()) setState({ status: "outside-telegram" });
        else if (body.reason === "expired") setState({ status: "expired" });
        else setState({ status: "denied" });
      } catch (err) {
        if ((err as Error).name !== "AbortError") setState({ status: "unreachable" });
      }
    })();
    return () => controller.abort();
  }, []);

  switch (state.status) {
    case "loading":
      return <p className="text-sm text-neutral-500">Loading…</p>;
    case "ready":
      return <p className="text-lg">Hi, {state.firstName}</p>;
    case "outside-telegram":
      return <p className="text-sm text-neutral-600">Open this app from Telegram.</p>;
    case "expired":
      return <p className="text-sm text-neutral-600">Your session expired. Close the app and open it again.</p>;
    case "denied":
      return <p className="text-sm text-neutral-600">We could not verify your Telegram login.</p>;
    case "unreachable":
      return <p className="text-sm text-neutral-600">Cannot reach the server. Try again in a moment.</p>;
  }
}
