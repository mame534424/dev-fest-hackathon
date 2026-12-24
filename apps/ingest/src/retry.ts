// Waiting and trying again, shared by the Telegram, Gemini and database code.

export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait before try number `failures + 1`: the first wait, then double each time, never above `maxMs`. */
export function growingWait(failures: number, firstMs: number, maxMs: number): number {
  return Math.min(firstMs * 2 ** (failures - 1), maxMs);
}

/** An error's message plus the reason Node hides in `cause` ("fetch failed" alone says nothing). */
export function describeError(err: unknown): string {
  const { message, cause } = err as Error & { cause?: { code?: string } };
  return cause?.code ? `${message} (${cause.code})` : message;
}

export const seconds = (ms: number) => `${Math.ceil(ms / 1000)} s`;
