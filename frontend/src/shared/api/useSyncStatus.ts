import { useQuery } from "@tanstack/react-query";
import { getJson } from "./http";
import type { CsvStatus, SyncStatus } from "./stockTypes";

export const UPDATE_INTERVAL_MS = 3_000;

export function useSyncStatus() {
  return useQuery({
    queryKey: ["sync-status"],
    queryFn: ({ signal }) => getJson<SyncStatus | CsvStatus>("/status", signal),
    refetchInterval: UPDATE_INTERVAL_MS,
  });
}
