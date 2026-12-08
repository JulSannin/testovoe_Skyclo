export type RunStatus = "success" | "partial" | "error";

export type FileState = {
  state: "ready" | "missing" | "empty" | "changing" | "error";
  reason?: "no-content" | "header-only" | "read" | "encoding" | "syntax" | "header";
  line?: number;
};

export type RunInfo = { id: string; startedAt: string; status: RunStatus };

export type RunSummary = RunInfo & {
  finishedAt: string;
  file: FileState;
  rowsRead: number;
  updated: number;
  unchanged: number;
  unconfirmed: number;
  issueCount: number;
  pendingCount: number;
  retryAt?: string;
  requestError?: { operation: "catalog" | "write" | "readback"; reason: string; status?: number };
};

export type RetryEvent = { requestId: number; runId: string; verifiedAt: string };

export type SyncStatus = {
  mode: "wb";
  activeRun: Pick<RunInfo, "id" | "startedAt"> | null;
  lastRun: RunSummary | null;
  lastSuccessAt: string | null;
  lastAcceptedAt: string | null;
  configurationError: string | null;
  retryEvents: RetryEvent[];
};

export type CsvStatus = {
  mode: "csv";
  fileName: string;
  file: FileState;
  rowsRead: number;
  productCount: number;
  issueCount: number;
};

export type RunIssue = {
  barcode?: string;
  line?: number;
  code: string;
  chrtId?: number;
  requestId?: number;
  hasProduct: boolean;
  hasRequest: boolean;
};

export type ListResponse<T> = { items: T[]; total: number };

export type StockPosition = {
  barcode: string;
  chrtId: number | null;
  csvAmount: number | null;
  verifiedAmount: number | null;
  verifiedAt: string | null;
  uncertain: boolean;
  state: "ready" | "pending" | "error";
  issueCode: string | null;
  requestId: number | null;
};

export type ProductsResponse = ListResponse<StockPosition> & { mode: "csv" | "wb"; file: FileState | null };

export type HttpAttempt = {
  id: number;
  runId: string;
  startedAt: string;
  durationMs: number;
  operation: string;
  attempt: number;
  method: string;
  url: string;
  status: number | null;
  error: string | null;
};

export type HttpDetails = HttpAttempt & {
  requestHeaders: Record<string, string>;
  requestBody: string;
  responseHeaders: Record<string, string> | null;
  responseBody: string | null;
};
