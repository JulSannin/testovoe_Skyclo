import { setTimeout as delay } from "node:timers/promises";
import { WbDeadlineElapsed, WbRequestError } from "../wb/client.ts";
import type { WbRequestOptions } from "../wb/client.ts";

export const RETRY_BUDGET_MS = 60_000;

export class RetryDeferred extends Error {
  readonly failure?: WbRequestError;
  readonly retryAt?: number;

  constructor(failure?: WbRequestError, retryAt?: number) {
    super("Истёк лимит ожидания повторной попытки.");
    this.failure = failure;
    this.retryAt = retryAt;
  }
}

export function createRetries(budgetMs: number, cooldown: () => number, deferUntil: (retryAt: number) => void) {
  let spentMs = 0;

  return {
    async run<T>(send: (options: WbRequestOptions) => Promise<T>, diagnostic?: WbRequestError) {
      let lastFailure = diagnostic;
      let backoffMs = 0;
      for (let attempt = 1; ; attempt++) {
        const retryAt = cooldown();
        const pause = Math.max(backoffMs, retryAt - Date.now());
        const began = performance.now();
        const recovering = attempt > 1 || diagnostic !== undefined || pause > 0;
        const deadline = recovering ? began + budgetMs - spentMs : undefined;
        if (deadline !== undefined && began + pause >= deadline) {
          throw new RetryDeferred(lastFailure, retryAt > Date.now() ? retryAt : undefined);
        }
        if (pause > 0) await delay(pause);

        try {
          return await send({ attempt, deadline });
        } catch (error) {
          if (error instanceof WbDeadlineElapsed) throw new RetryDeferred(lastFailure);
          if (!(error instanceof WbRequestError)) throw error;
          const { status, reason } = error;
          const networkFailure = reason === "network" && (status === undefined || status < 400);
          const serverFailure = status !== undefined && status >= 500 && status <= 599;
          if (!error.details?.temporary && !networkFailure && !serverFailure && status !== 429) {
            throw error;
          }

          lastFailure = error;
          backoffMs = Math.min(1_000 * 2 ** (attempt - 1), 10_000);
          if (status === 429) deferUntil(Math.max(error.details?.retryAt ?? 0, Date.now() + backoffMs));
        } finally {
          if (recovering) spentMs += performance.now() - began;
        }
      }
    },
  };
}
