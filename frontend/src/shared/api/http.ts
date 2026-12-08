export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Не удалось связаться с локальным сервером.");
  }
  if (!response.ok) throw new Error(`Локальный сервер вернул ошибку ${response.status}.`);
  try {
    return await response.json() as T;
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Локальный сервер вернул некорректный ответ.");
  }
}
