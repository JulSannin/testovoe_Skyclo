import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { mkdtemp, rm, rmdir, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { readStocksCsv } from "../src/stocks/readStocksCsv.ts";

async function fixturePath(test: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "wb-stock-csv-"));
  const path = join(directory, "stocks.csv");
  test.after(async () => {
    await rm(path, { force: true });
    await rmdir(directory);
  });
  return path;
}

async function writeSettledExport(path: string, content: string | Buffer) {
  await writeFile(path, content);
  const modifiedAt = new Date(Date.now() - 10_000);
  await utimes(path, modifiedAt, modifiedAt);
}

test("keeps explicit zero and leading zeros in barcodes", async (test) => {
  const path = await fixturePath(test);
  await writeSettledExport(path, '\uFEFF"баркод";"остаток"\r\n"00123";0\r\n\r\n00123;0\r\nX;18');

  assert.deepEqual(await readStocksCsv(path), {
    state: "ready",
    rowsRead: 3,
    stocks: [{ barcode: "00123", amount: 0 }, { barcode: "X", amount: 18 }],
    issues: [],
  });
});

test("reports problem rows and excludes barcodes with an ambiguous or invalid quantity", async (test) => {
  const path = await fixturePath(test);
  await writeSettledExport(path, [
    "баркод;остаток", "A;2", "A;3", "B;", "B;0", "C;-1", "D;12,5", "E;н/д",
    "F;9007199254740993", "G;1;2", "G;7", ";12", "H;0",
  ].join("\n"));

  assert.deepEqual(await readStocksCsv(path), {
    state: "ready",
    rowsRead: 12,
    stocks: [{ barcode: "H", amount: 0 }],
    issues: [
      { code: "conflicting-amounts", line: 3, barcode: "A" },
      { code: "missing-amount", line: 4, barcode: "B" },
      { code: "invalid-amount", line: 6, barcode: "C" },
      { code: "invalid-amount", line: 7, barcode: "D" },
      { code: "invalid-amount", line: 8, barcode: "E" },
      { code: "invalid-amount", line: 9, barcode: "F" },
      { code: "column-count", line: 10, barcode: "G" },
      { code: "missing-barcode", line: 12 },
    ],
  });
});

test("distinguishes missing, empty, and unreadable exports", async (test) => {
  const path = await fixturePath(test);
  assert.deepEqual(await readStocksCsv(path), { state: "missing" });

  await writeSettledExport(path, "\uFEFF \r\n");
  assert.deepEqual(await readStocksCsv(path), { state: "empty", reason: "no-content" });

  await writeSettledExport(path, "баркод;остаток\n");
  assert.deepEqual(await readStocksCsv(path), { state: "empty", reason: "header-only" });

  await writeSettledExport(path, "sku;amount\nA;2");
  assert.deepEqual(await readStocksCsv(path), { state: "error", reason: "header", line: 1 });

  await writeSettledExport(path, 'баркод;остаток\nA;2\nB;"3');
  assert.deepEqual(await readStocksCsv(path), { state: "error", reason: "syntax", line: 3 });

  await writeSettledExport(path, Buffer.from([0xff]));
  assert.deepEqual(await readStocksCsv(path), { state: "error", reason: "encoding" });
});

test("enforces the WB quantity limit and isolates an inline quote in an amount", async (test) => {
  const path = await fixturePath(test);
  await writeSettledExport(path, 'баркод;остаток\nA;100000\nB;100001\nC;1"2\nD;0');

  assert.deepEqual(await readStocksCsv(path), {
    state: "ready",
    rowsRead: 4,
    stocks: [{ barcode: "A", amount: 100_000 }, { barcode: "D", amount: 0 }],
    issues: [
      { code: "invalid-amount", line: 3, barcode: "B" },
      { code: "invalid-amount", line: 4, barcode: "C" },
    ],
  });
});

test("defers a recent overwrite and accepts its completed contents", async (test) => {
  const path = await fixturePath(test);
  test.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  await writeFile(path, "");
  assert.deepEqual(await readStocksCsv(path), { state: "changing" });

  await writeFile(path, "баркод;остаток\nA;1");
  assert.deepEqual(await readStocksCsv(path), { state: "changing" });

  await writeFile(path, "баркод;остаток\nA;100\n");
  test.mock.timers.tick(2_000);
  assert.deepEqual(await readStocksCsv(path), {
    state: "ready",
    rowsRead: 1,
    stocks: [{ barcode: "A", amount: 100 }],
    issues: [],
  });
});

test("discards a CSV snapshot when the file is rewritten during the read", async (test) => {
  const path = await fixturePath(test);
  await writeSettledExport(path, "баркод;остаток\nA;1");
  const readFile = fs.readFile;
  const mock = test.mock.method(fs, "readFile", async () => {
    const bytes = await readFile(path);
    await writeFile(path, "баркод;остаток\nA;100\n");
    return bytes;
  });
  syncBuiltinESMExports();
  test.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });

  assert.deepEqual(await readStocksCsv(path), { state: "changing" });
  assert.equal(mock.mock.callCount(), 1);
});
