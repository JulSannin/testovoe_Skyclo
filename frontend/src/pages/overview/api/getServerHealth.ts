export async function getServerHealth(signal: AbortSignal) {
  const response = await fetch("/api/health", { signal });
  if (!response.ok) {
    throw new Error("Не удалось получить состояние локального сервера.");
  }

  const health: unknown = await response.json();
  if (typeof health !== "object" || !health || !("status" in health) || health.status !== "ok") {
    throw new Error("Локальный сервер вернул неожиданный ответ.");
  }

  return health.status;
}
