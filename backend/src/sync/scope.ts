import { createHash } from "node:crypto";
import { readWbSellerId } from "../wb/sellerId.ts";
import type { SyncConfig } from "./config.ts";

export function getStockScope(config: SyncConfig) {
  const endpoint = new URL(`api/v3/stocks/${config.warehouseId}`, config.marketplaceUrl).href;
  const sellerId = readWbSellerId(config.token);
  const identity = sellerId ? ["seller", sellerId] : ["token", config.token];
  return {
    key: createHash("sha256").update(JSON.stringify([endpoint, ...identity])).digest("hex"),
    destination: createHash("sha256").update(endpoint).digest("hex"),
    hasSellerId: sellerId !== undefined,
  };
}
