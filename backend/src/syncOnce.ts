import { readSyncConfig } from "./sync/config.ts";
import { runSyncOnce } from "./sync/runOnce.ts";

try {
  const { issues, pending, ...summary } = await runSyncOnce(readSyncConfig(process.env));
  console.log(JSON.stringify({
    ...summary, issueCount: issues.length, issues: issues.slice(0, 10),
    pendingCount: pending.length, pending: pending.slice(0, 20),
  }, null, 2));
  if (summary.status !== "success") process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : "Сбой синхронизации.");
  process.exitCode = 1;
}
