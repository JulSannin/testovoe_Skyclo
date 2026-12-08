import { readStocksCsvSnapshot } from "../stocks/readStocksCsv.ts";
import type { SyncConfig } from "./config.ts";
import { runSyncOnce } from "./runOnce.ts";

const SYNC_INTERVAL_MS = 60_000;

export function startSyncSchedule(config: SyncConfig, intervalMs = SYNC_INTERVAL_MS) {
  let reading: ReturnType<typeof readStocksCsvSnapshot> | undefined;
  let active: Promise<void> | undefined;
  let queued = false;
  let stopped = false;

  function readSource() {
    reading ??= readStocksCsvSnapshot(config.csvPath).finally(() => { reading = undefined; });
    return reading;
  }

  function reportFailure(error: unknown) {
    console.error(error instanceof Error ? error.message : "Сбой синхронизации.");
  }

  function tick() {
    const initialSource = readSource();
    void initialSource.catch(reportFailure);
    if (active) {
      queued = true;
      return;
    }

    active = runSyncOnce(config, { initialSource, readSource })
      .then(({ id, status, updated, pending }) => {
        console.log(`Синхронизация ${id} — ${status}, обновлено ${updated}, ожидают ${pending.length}.`);
      })
      .catch(reportFailure)
      .finally(() => {
        active = undefined;
        if (queued && !stopped) {
          queued = false;
          tick();
        }
      });
  }

  tick();
  const timer = setInterval(tick, intervalMs);
  return async () => {
    stopped = true;
    clearInterval(timer);
    await active;
  };
}
