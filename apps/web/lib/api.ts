import { getInitData } from "./telegram";

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/+$/, "");

/**
 * Calls the API. Sends the Telegram login data as `Authorization: tma <initData>`;
 * the server verifies it. We never send a user id ourselves.
 */
export function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const initData = getInitData();
  if (initData) headers.set("Authorization", `tma ${initData}`);
  return fetch(`${API_URL}${path}`, { ...init, headers });
}
