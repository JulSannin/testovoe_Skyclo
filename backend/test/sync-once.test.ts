import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import express from "express";
import { createStateRoutes } from "../src/sync/stateRoutes.ts";

const execute = promisify(execFile);
const cardsPath = "/content/v2/get/cards/list";
const stocksPath = "/api/v3/stocks/42";
const cursor = { updatedAt: "2026-12-01T00:00:00Z", nmID: 100 };
type MockRequestBody = {
  settings?: { cursor: { limit: number; nmID?: number }; filter: { withPhoto: number } };
  stocks?: { chrtId: number; amount: number }[];
  chrtIds?: number[];
};

function sendJson(response: ServerResponse, payload: object) {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify(payload));
}

async function setup(test: TestContext, handle: (
  request: IncomingMessage,
  response: ServerResponse,
  body: MockRequestBody,
) => void | Promise<void>, acceptedTokens = ["mock-wb-token"]) {
  const directory = await mkdtemp(join(tmpdir(), "wb-stock-sync-test-"));
  const csvPath = join(directory, "stocks.csv");
  const databasePath = join(directory, "state.sqlite");
  const failures: unknown[] = [];
  const server = createServer(async (request, response) => {
    try {
      assert(request.headers.authorization && acceptedTokens.includes(request.headers.authorization));
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      await handle(request, response, JSON.parse(Buffer.concat(chunks).toString()));
    } catch (error) {
      failures.push(error);
      response.writeHead(500).end();
    }
  }).listen(0, "127.0.0.1");

  test.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
    assert.deepEqual(failures, []);
  });

  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const apiUrl = `http://127.0.0.1:${address.port}`;

  function runNode(args: string[], overrides: NodeJS.ProcessEnv = {}) {
    return execute(process.execPath, args, {
      timeout: 25_000,
      env: {
        ...process.env,
        TEMP: directory,
        TMP: directory,
        TMPDIR: directory,
        STOCKS_CSV_PATH: csvPath,
        SQLITE_PATH: databasePath,
        WB_CONTENT_API_URL: apiUrl,
        WB_MARKETPLACE_API_URL: apiUrl,
        WB_WAREHOUSE_ID: "42",
        WB_API_TOKEN: "mock-wb-token",
        ...overrides,
      },
    });
  }

  function run(overrides: NodeJS.ProcessEnv = {}) {
    return runNode(["--run", "sync:once"], overrides);
  }

  async function writeCsv(rows: string[], header = "баркод;остаток") {
    await writeFile(csvPath, [header, ...rows].join("\n"));
    const settledAt = new Date(Date.now() - 10_000);
    await utimes(csvPath, settledAt, settledAt);
  }

  return { run, runNode, csvPath, databasePath, writeCsv };
}

test("the server starts in CSV mode without a warehouse and follows file rewrites", { timeout: 12_000 }, async (test) => {
  const { runNode, csvPath, databasePath, writeCsv } = await setup(test, () => {
    assert.fail("CSV mode must not contact Wildberries");
  });
  await writeCsv(["001;0", "002;7", "003;н/д"]);
  const original = await readFile(csvPath, "utf8");

  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert(address && typeof address !== "string");
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));

  const server = runNode(["backend/src/main.ts", "--schedule"], { PORT: String(address.port), WB_WAREHOUSE_ID: "" });
  test.after(async () => {
    server.child.kill();
    await server.catch(() => {});
  });
  assert(server.child.stdout);
  await Promise.race([
    once(server.child.stdout, "data", { signal: AbortSignal.timeout(5_000) }),
    server.then(() => assert.fail("CSV server exited before listening")),
  ]);

  const api = `http://127.0.0.1:${address.port}/api`;
  async function get(path: string) {
    const response = await fetch(`${api}${path}`);
    assert.equal(response.status, 200);
    return response.json();
  }

  assert.deepEqual(await get("/status"), {
    mode: "csv", fileName: "stocks.csv", file: { state: "ready" }, rowsRead: 3, productCount: 2, issueCount: 1,
  });
  const firstPage = await get("/products?state=ready&pageSize=1");
  assert.equal(firstPage.total, 2);
  assert.equal(firstPage.items[0].barcode, "001");
  assert.equal(firstPage.items[0].csvAmount, 0);
  const invalid = await get("/products?barcode=003&state=error");
  assert.equal(invalid.items[0].csvAmount, null);
  assert.equal(invalid.items[0].issueCode, "invalid-amount");
  const issues = await get("/csv/issues");
  assert.equal(issues.items[0].line, 4);
  assert.equal((await fetch(`${api}/requests`)).status, 404);
  assert.equal(await readFile(csvPath, "utf8"), original);
  await assert.rejects(readFile(databasePath), { code: "ENOENT" });

  await writeCsv(["001;9"], "товар;количество");
  const invalidFile = await get("/products?barcode=001");
  assert.deepEqual(invalidFile.file, { state: "error", reason: "header", line: 1 });
  assert.equal(invalidFile.total, 0);

  const recent = new Date(Date.now() + 10_000);
  await utimes(csvPath, recent, recent);
  assert.deepEqual((await get("/products?barcode=001")).file, { state: "changing" });

  await writeCsv(["001;9"]);
  const changed = await get("/products");
  assert.deepEqual(changed.file, { state: "ready" });
  assert.equal(changed.total, 1);
  assert.equal(changed.items[0].csvAmount, 9);
  assert.equal((await get("/status")).issueCount, 0);

  await writeCsv([]);
  assert.deepEqual((await get("/status")).file, { state: "empty", reason: "header-only" });
  const empty = await get("/products");
  assert.deepEqual(empty.file, { state: "empty", reason: "header-only" });
  assert.equal(empty.total, 0);
});

test("the products API retains verified stock through unreadable CSV and catalogue failure", { timeout: 15_000 }, async (test) => {
  let catalogue: "mapped" | "failure" | "unmapped" = "mapped";
  const writes: number[] = [];
  const { run, csvPath, databasePath, writeCsv } = await setup(test, (request, response, body) => {
    if (request.url === cardsPath) {
      if (catalogue === "failure") {
        response.writeHead(401).end();
      } else {
        const cards = catalogue === "mapped" ? [{ sizes: [{ chrtID: 73, skus: ["0007"] }] }] : [];
        sendJson(response, { cards, cursor: { total: cards.length } });
      }
    } else if (request.method === "PUT") {
      assert(body.stocks);
      writes.push(body.stocks[0].amount);
      response.writeHead(204).end();
    } else {
      sendJson(response, { stocks: [{ chrtId: 73, amount: 5 }] });
    }
  });

  await writeCsv(["0007;5"]);
  await run();
  const database = new DatabaseSync(databasePath);
  const app = express();
  app.use("/api", createStateRoutes(database));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    async function readProduct() {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/products?barcode=0007`);
      assert.equal(response.status, 200);
      const { file, items } = await response.json();
      assert.equal(items.length, 1);
      return { file, position: items[0] };
    }

    const { position: confirmed } = await readProduct();
    assert.equal(confirmed.verifiedAmount, 5);
    assert(confirmed.verifiedAt);

    await writeCsv(["0007;4"], "товар;количество");
    await assert.rejects(run());
    const invalid = await readProduct();
    assert.deepEqual(invalid.file, { state: "error", reason: "header", line: 1 });
    assert.equal(invalid.position.csvAmount, null);
    assert.equal(invalid.position.verifiedAmount, 5);

    const recent = new Date(Date.now() + 10_000);
    await utimes(csvPath, recent, recent);
    await assert.rejects(run());
    const changing = await readProduct();
    assert.deepEqual(changing.file, { state: "changing" });
    assert.equal(changing.position.csvAmount, null);
    assert.equal(changing.position.verifiedAmount, 5);

    await writeCsv(["0007;4"]);
    catalogue = "failure";
    await assert.rejects(run());
    const unavailable = await readProduct();
    assert.deepEqual(unavailable.file, { state: "ready" });
    assert.equal(unavailable.position.chrtId, 73);
    assert.equal(unavailable.position.csvAmount, 4);
    assert.equal(unavailable.position.verifiedAmount, 5);
    assert.equal(unavailable.position.verifiedAt, confirmed.verifiedAt);
    assert.equal(unavailable.position.issueCode, "wb-request-error");

    catalogue = "unmapped";
    await assert.rejects(run());
    const unmapped = await readProduct();
    assert.equal(unmapped.position.chrtId, null);
    assert.equal(unmapped.position.verifiedAmount, null);
    assert.equal(unmapped.position.issueCode, "unmapped-barcode");
    assert.deepEqual(writes, [5]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    database.close();
  }
});

test("the CLI verifies two batches, rejects a competing run, and skips unchanged stock after restart", { timeout: 30_000 }, async (test) => {
  const catalogReached = Promise.withResolvers<void>();
  const resumeCatalog = Promise.withResolvers<void>();
  const products = Array.from({ length: 1_001 }, (_, index) => ({
    barcode: String(index).padStart(6, "0"),
    chrtId: 10_000 + index,
    amount: index % 20,
  }));
  const sizes = products.map(({ barcode, chrtId }) => ({ chrtID: chrtId, skus: [barcode] }));
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ sizes: sizes.slice(index * 10, index * 10 + 10) }));
  const requestedPages: object[] = [];
  const writes: number[] = [];
  const verifications: number[] = [];
  const remote = new Map<number, number>();
  const { run, csvPath, databasePath, writeCsv } = await setup(test, async (request, response, body) => {
    if (request.url === cardsPath) {
      assert.equal(request.method, "POST");
      assert(body.settings);
      const page = body.settings.cursor;
      requestedPages.push(page);
      assert.deepEqual(body.settings.filter, { withPhoto: -1 });
      if (requestedPages.length === 1) {
        catalogReached.resolve();
        await resumeCatalog.promise;
      }
      if (page.nmID === undefined) {
        sendJson(response, { cards: firstPage, cursor: { ...cursor, total: 100 } });
      } else {
        assert.deepEqual(page, { limit: 100, ...cursor });
        sendJson(response, { cards: [{ sizes: sizes.slice(1_000) }], cursor: { total: 1 } });
      }
      return;
    }

    assert.equal(request.url, stocksPath);
    if (request.method === "PUT") {
      assert(body.stocks);
      writes.push(body.stocks.length);
      for (const { chrtId, amount } of body.stocks) remote.set(chrtId, amount);
      response.writeHead(204).end();
    } else {
      assert.equal(request.method, "POST");
      assert(body.chrtIds);
      verifications.push(body.chrtIds.length);
      sendJson(response, { stocks: body.chrtIds.map((chrtId) => ({ chrtId, amount: remote.get(chrtId) })) });
    }
  });

  await writeCsv(products.map(({ barcode, amount }) => `${barcode};${amount}`));
  const original = await readFile(csvPath);
  const first = run();
  try {
    await Promise.race([catalogReached.promise, first.then(() => assert.fail("CLI did not wait for the catalogue"))]);
    await assert.rejects(run({ SQLITE_PATH: `${databasePath}.other` }), /уже запущена/);
  } finally {
    resumeCatalog.resolve();
  }

  const initial = JSON.parse((await first).stdout);
  assert.equal(initial.status, "success");
  assert.equal(initial.updated, 1_001);
  assert.deepEqual(writes, [1_000, 1]);
  assert.deepEqual(verifications, [1_000, 1]);
  assert.equal(remote.get(10_000), 0);

  const repeated = JSON.parse((await run()).stdout);
  assert.equal(repeated.updated, 0);
  assert.equal(repeated.unchanged, 1_001);
  assert.deepEqual(writes, [1_000, 1]);
  assert.deepEqual(requestedPages, [{ limit: 100 }, { limit: 100, ...cursor }, { limit: 100 }, { limit: 100, ...cursor }]);
  assert.deepEqual(await readFile(csvPath), original);

  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    assert.equal(database.prepare("SELECT count(*) AS count FROM sync_runs").get()?.count, 2);
    assert.equal(database.prepare("SELECT count(*) AS count FROM verified_stocks").get()?.count, 1_001);
  } finally {
    database.close();
  }
});

test("failed or mismatching readback keeps stock unconfirmed", { timeout: 30_000 }, async (test) => {
  let latestAmount: number | undefined;
  let verifyMode: "failure" | "mismatch" | "success" = "success";
  const sent: number[] = [];
  const { run, writeCsv, databasePath } = await setup(test, (request, response, body) => {
    if (request.url === cardsPath) {
      sendJson(response, { cards: [{ sizes: [{ chrtID: 123, skus: ["A"] }] }], cursor: { total: 1 } });
    } else if (request.method === "PUT") {
      assert(body.stocks);
      latestAmount = body.stocks[0].amount;
      sent.push(latestAmount);
      response.writeHead(204).end();
    } else if (verifyMode === "failure") {
      response.writeHead(403).end();
    } else {
      sendJson(response, { stocks: [{ chrtId: 123, amount: verifyMode === "mismatch" ? 5 : latestAmount }] });
    }
  });

  await writeCsv(["A;4"]);
  await run();
  await writeCsv(["A;5"]);
  verifyMode = "failure";
  await assert.rejects(run(), (error: Error & { stdout: string }) => {
    const result = JSON.parse(error.stdout);
    assert.equal(result.updated, 0);
    assert.equal(result.unconfirmed, 1);
    assert.deepEqual(result.requestError, { operation: "readback", reason: "http", status: 403 });
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const position = database.prepare(`
        SELECT p.state, p.issue_code, p.request_id, a.status
        FROM stock_positions p JOIN wb_http_attempts a ON p.request_id = a.id
        WHERE p.barcode = 'A' AND a.run_id = ?
      `).get(result.id);
      assert(position);
      assert.equal(position.state, "error");
      assert.equal(position.issue_code, "wb-request-error");
      assert.equal(position.status, 403);
      assert.equal(result.issues[0].requestId, position.request_id);
    } finally {
      database.close();
    }
    return true;
  });

  await writeCsv(["A;4"]);
  verifyMode = "mismatch";
  await assert.rejects(run(), (error: Error & { stdout: string }) => {
    const result = JSON.parse(error.stdout);
    assert.equal(result.updated, 0);
    assert.equal(result.unconfirmed, 1);
    assert.deepEqual(result.issues, [{ code: "unverified-stock", barcode: "A", chrtId: 123 }]);
    return true;
  });

  verifyMode = "success";
  assert.equal(JSON.parse((await run()).stdout).updated, 1);
  assert.deepEqual(sent, [4, 5, 4, 4]);
});

test("an empty or missing export never reaches the WB server", async (test) => {
  const { run, writeCsv } = await setup(test, () => assert.fail("Unexpected WB request"));
  await assert.rejects(run(), (error: Error & { stdout: string }) => {
    assert.equal(JSON.parse(error.stdout).file.state, "missing");
    return true;
  });

  await writeCsv([]);
  await assert.rejects(run(), (error: Error & { stdout: string }) => {
    assert.deepEqual(JSON.parse(error.stdout).file, { state: "empty", reason: "header-only" });
    return true;
  });
});

test("the CLI stops before writing if the CSV changes during catalogue loading", async (test) => {
  const fixture = await setup(test, async (request, response) => {
    assert.equal(request.url, cardsPath);
    await fixture.writeCsv(["A;0"]);
    sendJson(response, { cards: [{ sizes: [{ chrtID: 123, skus: ["A"] }] }], cursor: { total: 1 } });
  });

  await fixture.writeCsv(["A;5"]);
  await assert.rejects(fixture.run(), (error: Error & { stdout: string }) => {
    const result = JSON.parse(error.stdout);
    assert.equal(result.file.state, "changing");
    assert.equal(result.status, "error");
    assert.equal(result.updated, 0);
    return true;
  });
});

test("confirmed batches survive a CSV rewrite before the next PUT", { timeout: 15_000 }, async (test) => {
  const sizes = Array.from({ length: 1_001 }, (_, index) => ({ chrtID: index + 1, skus: [`A${index}`] }));
  const writes: number[][] = [];
  const fixture = await setup(test, async (request, response, body) => {
    if (request.url === cardsPath) {
      sendJson(response, { cards: [{ sizes }], cursor: { total: 1 } });
    } else if (request.method === "PUT") {
      assert(body.stocks);
      writes.push(body.stocks.map((stock) => stock.chrtId));
      response.writeHead(204).end();
    } else {
      assert(body.chrtIds);
      await fixture.writeCsv(["A1000;0"]);
      sendJson(response, { stocks: body.chrtIds.map((chrtId) => ({ chrtId, amount: 5 })) });
    }
  });

  await fixture.writeCsv(sizes.map(({ skus: [barcode] }) => `${barcode};5`));
  await assert.rejects(fixture.run(), (error: Error & { stdout: string }) => {
    const result = JSON.parse(error.stdout);
    assert.equal(result.file.state, "changing");
    assert.equal(result.status, "partial");
    assert.equal(result.updated, 1_000);
    assert.equal(result.unconfirmed, 1);
    return true;
  });
  assert.deepEqual(writes.map((batch) => batch.length), [1_000]);
});

test("a token rotation for one seller shares confirmations and another seller has its own", { timeout: 30_000 }, async (test) => {
  function token(sid: string, id: string) {
    const header = Buffer.from('{"alg":"HS256"}').toString("base64url");
    const body = Buffer.from(JSON.stringify({ sid, id })).toString("base64url");
    return `${header}.${body}.mock-signature`;
  }

  const seller = "c637fe77-dda4-4eb6-863f-3ff203e1f739";
  const tokenA = token(seller, "first");
  const tokenB = token(seller, "second");
  const otherSeller = token("78307b5a-c70d-45cd-8fc7-046fda721efe", "other-seller");
  const writes: number[] = [];
  const remote = new Map<string, number>();
  const { run, writeCsv } = await setup(test, (request, response, body) => {
    const cabinet = request.headers.authorization === otherSeller ? "other" : "original";
    if (request.url === cardsPath) {
      sendJson(response, { cards: [{ sizes: [{ chrtID: 123, skus: ["A"] }] }], cursor: { total: 1 } });
    } else if (request.method === "PUT") {
      assert(body.stocks);
      const { amount } = body.stocks[0];
      writes.push(amount);
      remote.set(cabinet, amount);
      response.writeHead(204).end();
    } else {
      sendJson(response, { stocks: [{ chrtId: 123, amount: remote.get(cabinet) }] });
    }
  }, [tokenA, tokenB, otherSeller, "mock-wb-token"]);

  async function synchronize(credential: string, amount: number) {
    await writeCsv([`A;${amount}`]);
    return JSON.parse((await run({ WB_API_TOKEN: credential })).stdout);
  }

  assert.equal((await synchronize(tokenA, 10)).updated, 1);
  assert.equal((await synchronize(tokenB, 10)).unchanged, 1);
  assert.equal((await synchronize(otherSeller, 10)).updated, 1);
  assert.equal((await synchronize(tokenB, 0)).updated, 1);
  assert.equal((await synchronize(tokenA, 10)).updated, 1);
  assert.equal((await synchronize("mock-wb-token", 7)).updated, 1);
  assert.equal((await synchronize(tokenB, 10)).updated, 1);
  assert.deepEqual(writes, [10, 10, 0, 10, 7, 10]);
});

test("an interrupted HTTP response is a network failure and malformed JSON is a format failure", async (test) => {
  let attempts = 0;
  const { run, writeCsv, databasePath } = await setup(test, (request, response) => {
    assert.equal(request.url, cardsPath);
    response.writeHead(200, {
      "Content-Type": "application/json",
      ...(++attempts === 1 ? { "Content-Length": "100", Connection: "close" } : {}),
    });
    response.end('{"cards":');
  });

  await writeCsv(["A;5"]);
  await assert.rejects(run(), (error: Error & { stdout: string }) => {
    assert.deepEqual(JSON.parse(error.stdout).requestError, { operation: "catalog", reason: "invalid-response", status: 200 });
    return true;
  });
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const records = database.prepare("SELECT attempt, error FROM wb_http_attempts ORDER BY id").all();
    assert.deepEqual(records.map(({ attempt, error }) => [attempt, error]), [[1, "network"], [2, "invalid-response"]]);
  } finally {
    database.close();
  }
});

test("429 retries the current quantity and journals attempts without the WB token", { timeout: 15_000 }, async (test) => {
  const writes: number[][] = [];
  let firstWriteAt = 0;
  const fixture = await setup(test, async (request, response, body) => {
    if (request.url === cardsPath) {
      const sizes = ["A", "B", "C"].map((barcode, index) => ({ chrtID: index + 1, skus: [barcode] }));
      sendJson(response, { cards: [{ sizes }], cursor: { total: 1 } });
    } else if (request.method === "PUT") {
      assert(body.stocks);
      writes.push(body.stocks.map((stock) => stock.amount));
      if (writes.length === 1) {
        firstWriteAt = performance.now();
        await fixture.writeCsv(["A;0", "B;н/д"]);
        response.writeHead(429, { "X-Ratelimit-Retry": "2", "X-Debug": "mock-wb-token" });
        response.end('{"echo":"mock-wb-token"}');
      } else {
        assert(performance.now() - firstWriteAt >= 1_980);
        assert.deepEqual(body.stocks, [{ chrtId: 1, amount: 0 }]);
        response.writeHead(204).end();
      }
    } else {
      assert.deepEqual(body.chrtIds, [1]);
      sendJson(response, { stocks: [{ chrtId: 1, amount: 0 }] });
    }
  });

  await fixture.writeCsv(["A;10", "B;5", "C;6"]);
  await assert.rejects(fixture.run(), (error: Error & { stdout: string }) => {
    const summary = JSON.parse(error.stdout);
    assert.equal(summary.updated, 1);
    assert.equal(summary.pendingCount, 0);
    assert.deepEqual(summary.issues.map(({ code }: { code: string }) => code), ["retry-position-invalid", "retry-position-removed"]);
    return true;
  });
  assert.deepEqual(writes, [[10, 5, 6], [0]]);

  const database = new DatabaseSync(fixture.databasePath, { readOnly: true });
  try {
    const rows = database.prepare("SELECT * FROM wb_http_attempts WHERE operation = 'write' ORDER BY id").all();
    assert.deepEqual(rows.map(({ attempt, status }) => [attempt, status]), [[1, 429], [2, 204]]);
    assert(!JSON.stringify(rows).includes("mock-wb-token"));
    assert.equal(rows[1].response_body, "");
    assert.equal(JSON.parse(String(rows[0].request_headers)).authorization, "[redacted]");
    assert.equal(JSON.parse(String(rows[0].response_body)).echo, "[redacted]");
    const recovery = database.prepare("SELECT request_id, run_id FROM stock_retry_events").get();
    assert.equal(recovery?.request_id, rows[1].id);
    assert.equal(recovery?.run_id, rows[1].run_id);
  } finally {
    database.close();
  }
});

test("a rate limit outside the retry budget preserves pending positions and cooldown", { timeout: 15_000 }, async (test) => {
  let requests = 0;
  const { run, writeCsv } = await setup(test, (request, response) => {
    requests++;
    if (request.url === cardsPath) {
      sendJson(response, { cards: [{ sizes: [{ chrtID: 1, skus: ["A"] }] }], cursor: { total: 1 } });
    } else {
      assert.equal(request.method, "PUT");
      response.writeHead(429, { "X-Ratelimit-Retry": "120" }).end();
    }
  });

  await writeCsv(["A;10"]);
  await assert.rejects(run(), (error: Error & { stdout: string }) => {
    const summary = JSON.parse(error.stdout);
    assert.deepEqual(summary.pending, [{ barcode: "A", chrtId: 1 }]);
    assert.equal(summary.requestError.status, 429);
    assert(Date.parse(summary.retryAt) > Date.now() + 60_000);
    return true;
  });
  await assert.rejects(run(), (error: Error & { stdout: string }) => {
    assert.deepEqual(JSON.parse(error.stdout).pending, [{ barcode: "A" }]);
    return true;
  });
  assert.equal(requests, 2);
});

test("position errors isolate the reported item and split the remaining conflicting batch", { timeout: 20_000 }, async (test) => {
  const batches: number[][] = [];
  const remote = new Map<number, number>();
  let corrected = false;
  const { run, writeCsv } = await setup(test, (request, response, body) => {
    if (request.url === cardsPath) {
      const cards = ["A", "B", "C"].map((barcode, index) => ({
        updatedAt: corrected && barcode === "B" ? "2026-12-02T00:00:00Z" : "2026-12-01T00:00:00Z",
        sizes: [{ chrtID: index + 1, skus: [barcode] }],
      }));
      sendJson(response, { cards, cursor: { total: cards.length } });
    } else if (request.method === "PUT") {
      assert(body.stocks);
      const ids = body.stocks.map(({ chrtId }) => chrtId);
      batches.push(ids);
      if (corrected || (ids.length === 1 && ids[0] === 1)) {
        for (const { chrtId, amount } of body.stocks) remote.set(chrtId, amount);
        response.writeHead(204).end();
      } else {
        response.writeHead(409).end(JSON.stringify([{
          code: "SubjectRestriction",
          ...(ids.includes(2) ? { data: [{ chrtId: 2 }] } : {}),
        }]));
      }
    } else {
      assert(body.chrtIds);
      sendJson(response, { stocks: body.chrtIds.map((chrtId) => ({ chrtId, amount: remote.get(chrtId) })) });
    }
  });

  await writeCsv(["A;5", "B;5", "C;5"]);
  let requestIds: number[] = [];
  await assert.rejects(run(), (error: Error & { stdout: string }) => {
    const { updated, issues } = JSON.parse(error.stdout);
    assert.equal(updated, 1);
    assert.deepEqual(issues.map(({ chrtId }: { chrtId: number }) => chrtId), [2, 3]);
    assert(issues.every(({ requestId }: { requestId: number }) => Number.isInteger(requestId)));
    requestIds = issues.map(({ requestId }: { requestId: number }) => requestId);
    return true;
  });
  assert.deepEqual(batches, [[1, 2, 3], [1, 3], [1], [3]]);

  await assert.rejects(run(), (error: Error & { stdout: string }) => {
    const { updated, unchanged, issues } = JSON.parse(error.stdout);
    assert.equal(updated, 0);
    assert.equal(unchanged, 1);
    assert.deepEqual(issues.map(({ requestId }: { requestId: number }) => requestId), requestIds);
    return true;
  });
  assert.equal(batches.length, 4);

  corrected = true;
  await writeCsv(["A;5", "B;5", "C;7"]);
  assert.equal(JSON.parse((await run()).stdout).updated, 2);
  assert.deepEqual(batches.at(-1), [2, 3]);
});

test("the request interval survives separate CLI runs and a different state database", { timeout: 20_000 }, async (test) => {
  const catalogues: number[] = [];
  const { run, writeCsv, databasePath } = await setup(test, (request, response) => {
    if (request.url === cardsPath) {
      catalogues.push(performance.now());
      sendJson(response, { cards: [{ sizes: [{ chrtID: 1, skus: ["A"] }] }], cursor: { total: 1 } });
    } else if (request.method === "PUT") {
      response.writeHead(204).end();
    } else {
      sendJson(response, { stocks: [{ chrtId: 1, amount: 5 }] });
    }
  });

  await writeCsv(["A;5"]);
  await run();
  assert.equal(JSON.parse((await run()).stdout).unchanged, 1);
  await run({ SQLITE_PATH: `${databasePath}.other` });
  assert.equal(catalogues.length, 3);
  assert(catalogues[2] - catalogues[1] >= 950, "the next CLI must wait after the prior catalogue request");
});

test("a stock retry waits for an in-place CSV rewrite within the retry budget", { timeout: 20_000 }, async (test) => {
  const sent: number[] = [];
  const { runNode, writeCsv } = await setup(test, (request, response, body) => {
    if (request.url === cardsPath) {
      sendJson(response, { cards: [{ sizes: [{ chrtID: 123, skus: ["A"] }] }], cursor: { total: 1 } });
    } else if (request.method === "PUT") {
      assert(body.stocks);
      const { amount } = body.stocks[0];
      sent.push(amount);
      response.writeHead(amount === 5 ? 503 : 204).end();
    } else {
      sendJson(response, { stocks: [{ chrtId: 123, amount: 0 }] });
    }
  });

  const script = String.raw`
    import { writeFile } from "node:fs/promises";
    import { readStocksCsvSnapshot } from "./backend/src/stocks/readStocksCsv.ts";
    import { readSyncConfig } from "./backend/src/sync/config.ts";
    import { runSyncOnce } from "./backend/src/sync/runOnce.ts";

    const config = readSyncConfig(process.env);
    let reads = 0;
    const result = await runSyncOnce(config, {
      budgetMs: Number(process.argv[1]),
      async readSource() {
        if (++reads === 2) await writeFile(config.csvPath, "\u0431\u0430\u0440\u043a\u043e\u0434;\u043e\u0441\u0442\u0430\u0442\u043e\u043a\nA;0\n");
        return readStocksCsvSnapshot(config.csvPath);
      },
    });
    console.log(JSON.stringify(result));
  `;

  await writeCsv(["A;5"]);
  const short = JSON.parse((await runNode(["--input-type=module", "--eval", script, "1600"])).stdout);
  assert.equal(short.file.state, "changing");
  assert.deepEqual(short.pending, [{ barcode: "A", chrtId: 123 }]);
  assert.deepEqual(sent, [5]);

  await writeCsv(["A;5"]);
  const completed = JSON.parse((await runNode(["--input-type=module", "--eval", script, "3500"])).stdout);
  assert.equal(completed.status, "success");
  assert.equal(completed.updated, 1);
  assert.deepEqual(sent, [5, 5, 0]);
});
