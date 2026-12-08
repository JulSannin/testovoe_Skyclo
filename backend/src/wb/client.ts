import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { SyncConfig } from "../sync/config.ts";
import type { createHttpJournal, WbAttempt } from "./journal.ts";
import type { createRequestPacing } from "./pacing.ts";
import { MAX_WB_STOCK_AMOUNT } from "./stockLimits.ts";

const CARDS_LIMIT = 100;
const REQUEST_TIMEOUT_MS = 15_000;

type Operation = "catalog" | "write" | "readback";
type Failure = "http" | "network" | "invalid-response";
type Cursor = { updatedAt: string; nmID: number };
export type WbStock = { chrtId: number; amount: number };
export type WbRequestOptions = { attempt: number; deadline?: number };
type RunRequest = <T>(send: (options: WbRequestOptions) => Promise<T>) => Promise<T>;
type HttpResponse = { status: number; text: string; journalId: number };
type ErrorDetails = { journalId: number; retryAt?: number; positionConflict?: number[]; temporary?: boolean };

export class WbDeadlineElapsed extends Error {}

export class WbRequestError extends Error {
  readonly operation: Operation;
  readonly reason: Failure;
  readonly status?: number;
  readonly details?: ErrorDetails;

  constructor(operation: Operation, reason: Failure, status?: number, details?: ErrorDetails) {
    super(`WB API ${operation}: ${status ?? reason}`);
    this.operation = operation;
    this.reason = reason;
    this.status = status;
    this.details = details;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}

const POSITION_ERROR_CODES = new Set([
  "CargoWarehouseRestrictionMGT", "CargoWarehouseRestrictionSGT", "CargoWarehouseRestrictionSGTKGTPlus",
  "CargoWarehouseRestrictionKGTPlus", "NotFound", "DeliveryTypeRestriction", "SubjectRestriction", "TnvedRequired",
]);

function parseErrorDetails(operation: Operation, status: number, headers: Headers, text: string, journalId: number) {
  const details: ErrorDetails = { journalId };
  if (status === 429) {
    const now = Date.now();
    const wbDelay = headers.get("X-Ratelimit-Retry")?.trim();
    const standardDelay = headers.get("Retry-After")?.trim();
    const seconds = (value: string | undefined) => value && /^\d+$/.test(value) ? Number(value) : undefined;
    const retryAt = Math.max(
      now + (seconds(wbDelay) ?? 0) * 1_000,
      standardDelay === undefined ? now :
        (/^\d+$/.test(standardDelay) ? now + Number(standardDelay) * 1_000 : Date.parse(standardDelay) || now),
    );
    details.retryAt = Number.isSafeInteger(retryAt) && retryAt <= 8.64e15 ? retryAt : 8.64e15;
  }

  if (operation === "write" && (status === 409 || status === 400 || status === 406)) {
    let payload: unknown;
    try { payload = JSON.parse(text); } catch { return details; }
    const problems: unknown[] = Array.isArray(payload) ? payload : [payload];
    const ids = new Set<number>();
    let positional = false;
    for (const problem of problems) {
      if (!isRecord(problem)) continue;
      if (problem.code === "StoreIsProcessing" || problem.code === "WarehouseStocksUpdateBlock") {
        details.temporary = true;
      }
      if (status === 406) continue;
      if (typeof problem.code === "string" && POSITION_ERROR_CODES.has(problem.code)) positional = true;
      if (!Array.isArray(problem.data)) continue;
      for (const item of problem.data as unknown[]) {
        if (isRecord(item) && isInteger(item.chrtId, 1)) ids.add(item.chrtId);
      }
    }
    if (positional || ids.size > 0) details.positionConflict = [...ids];
  }
  return details;
}

export function createWbClient(
  config: SyncConfig,
  journal: ReturnType<typeof createHttpJournal>,
  retryRead: RunRequest,
  pacing: ReturnType<typeof createRequestPacing>,
) {
  const cardsUrl = new URL("content/v2/get/cards/list", config.contentUrl);
  const stocksUrl = new URL(`api/v3/stocks/${config.warehouseId}`, config.marketplaceUrl);

  async function request(
    operation: Operation,
    url: URL,
    method: "POST" | "PUT",
    body: object | (() => Promise<object>),
    { attempt, deadline }: WbRequestOptions,
  ): Promise<HttpResponse> {
    const wait = pacing.waitMs();
    if (deadline !== undefined && performance.now() + wait >= deadline) {
      throw new WbDeadlineElapsed();
    }
    if (wait > 0) await delay(wait);
    const payload = JSON.stringify(typeof body === "function" ? await body() : body);
    const began = performance.now();
    const timeout = deadline === undefined ? REQUEST_TIMEOUT_MS : Math.min(REQUEST_TIMEOUT_MS, Math.floor(deadline - began));
    if (timeout <= 0) throw new WbDeadlineElapsed();

    const headers = new Headers({
      Authorization: config.token,
      "Content-Type": "application/json",
      Accept: "application/json",
    });
    const base = { operation, attempt, startedAt: new Date().toISOString(), method, url: url.href, headers, body: payload };
    const record = (fields: Omit<Partial<WbAttempt>, keyof typeof base | "durationMs">) =>
      journal.record({ ...base, ...fields, durationMs: Math.round(performance.now() - began) });

    let response: Response | undefined;
    let text: string;
    pacing.noteRequest();
    try {
      response = await fetch(url, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
        headers,
        body: payload,
      });
      text = await response.text();
    } catch (error) {
      const failure = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
        ? "timeout" : "network";
      const status = response?.status;
      const journalId = record({ status, responseHeaders: response?.headers, error: failure });
      const details = response && status === 429 ? parseErrorDetails(operation, status, response.headers, "", journalId) : { journalId };
      throw new WbRequestError(operation, "network", status, details);
    }

    const expectedStatus = method === "PUT" ? 204 : 200;
    const { status, headers: responseHeaders } = response;
    const journalId = record({ status, responseHeaders, responseBody: text, error: status === expectedStatus ? undefined : "http" });
    if (status !== expectedStatus) {
      throw new WbRequestError(operation, "http", status, parseErrorDetails(operation, status, responseHeaders, text, journalId));
    }
    return { status, text, journalId };
  }

  function invalidResponse(operation: Operation, { status, journalId }: HttpResponse) {
    journal.markInvalid(journalId);
    return new WbRequestError(operation, "invalid-response", status, { journalId });
  }

  function readJson(operation: Operation, response: HttpResponse): unknown {
    try {
      return JSON.parse(response.text);
    } catch {
      throw invalidResponse(operation, response);
    }
  }

  return {
    async readBarcodeMapping() {
      const mapping = new Map<string, number | null>();
      const cardVersions = new Map<number, string>();
      const seenCursors = new Set<string>();
      let cursor: Cursor | undefined;

      while (true) {
        const response = await retryRead((options) => request("catalog", cardsUrl, "POST", {
          settings: {
            sort: { ascending: true },
            cursor: { limit: CARDS_LIMIT, ...cursor },
            filter: { withPhoto: -1 },
          },
        }, options));
        const page = readJson("catalog", response);
        const invalid = () => invalidResponse("catalog", response);
        if (
          !isRecord(page) || !Array.isArray(page.cards) ||
          !isRecord(page.cursor) || !isInteger(page.cursor.total, 0)
        ) {
          throw invalid();
        }

        for (const card of page.cards as unknown[]) {
          if (!isRecord(card) || !Array.isArray(card.sizes)) throw invalid();
          const version = typeof card.updatedAt === "string" && card.updatedAt
            ? JSON.stringify([card.nmID, card.updatedAt])
            : createHash("sha256").update(JSON.stringify(card)).digest("hex");
          for (const size of card.sizes as unknown[]) {
            if (!isRecord(size) || !isInteger(size.chrtID, 1) || !Array.isArray(size.skus)) throw invalid();
            cardVersions.set(size.chrtID, version);
            for (const sku of size.skus as unknown[]) {
              if (typeof sku !== "string") throw invalid();
              if (!sku) continue;
              const previous = mapping.get(sku);
              mapping.set(sku, previous === undefined || previous === size.chrtID ? size.chrtID : null);
            }
          }
        }

        if (page.cursor.total < CARDS_LIMIT) return { mapping, cardVersions };
        const { updatedAt, nmID } = page.cursor;
        if (typeof updatedAt !== "string" || !updatedAt || !isInteger(nmID, 1)) throw invalid();
        cursor = { updatedAt, nmID };
        const key = JSON.stringify(cursor);
        if (seenCursors.has(key)) throw invalid();
        seenCursors.add(key);
      }
    },

    async writeStocks(prepareStocks: () => Promise<readonly WbStock[]>, options: WbRequestOptions) {
      return request("write", stocksUrl, "PUT", async () => ({ stocks: await prepareStocks() }), options);
    },

    async readStocks(chrtIds: number[]) {
      const response = await retryRead((options) => request("readback", stocksUrl, "POST", { chrtIds }, options));
      const data = readJson("readback", response);
      const invalid = () => invalidResponse("readback", response);
      if (!isRecord(data) || !Array.isArray(data.stocks)) throw invalid();

      const amounts = new Map<number, number>();
      for (const stock of data.stocks as unknown[]) {
        if (
          !isRecord(stock) || !isInteger(stock.chrtId, 1) ||
          !isInteger(stock.amount, 0) || stock.amount > MAX_WB_STOCK_AMOUNT
        ) {
          throw invalid();
        }
        if (amounts.has(stock.chrtId)) throw invalid();
        amounts.set(stock.chrtId, stock.amount);
      }
      return amounts;
    },
  };
}
