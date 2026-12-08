import type { FileState, RunStatus } from "../api/stockTypes";

const numberFormat = new Intl.NumberFormat("ru-RU");
const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function formatNumber(value: number | null | undefined) {
  return value == null ? "—" : numberFormat.format(value);
}

export function formatDate(value: string | null | undefined) {
  return value ? dateFormat.format(new Date(value)) : "—";
}

export const runLabels = {
  idle: "Ещё не запускался", active: "Выполняется", success: "Успешно", partial: "Частично", error: "Ошибка",
};

export const runColors = {
  idle: "default", active: "info", success: "success", partial: "warning", error: "error",
} as const;

export function fileLabel(file?: FileState) {
  if (!file) return "Ожидает чтения";
  switch (file.state) {
    case "ready": return "Прочитана";
    case "missing": return "Файл отсутствует";
    case "empty": return file.reason === "header-only" ? "Только заголовок" : "Пустая выгрузка";
    case "changing": return "Файл обновляется";
    case "error": {
      switch (file.reason) {
        case "encoding": return "Требуется кодировка UTF-8";
        case "header": return "Некорректный заголовок CSV";
        case "syntax": return "Ошибка формата CSV";
        default: return "Ошибка чтения файла";
      }
    }
  }
}

const issues: Record<string, string> = {
  "column-count": "Некорректное число столбцов CSV",
  "missing-barcode": "Пустой баркод в CSV",
  "missing-amount": "Остаток в CSV отсутствует",
  "invalid-amount": "Остаток в CSV не распознан",
  "conflicting-amounts": "В CSV указаны разные остатки для одного баркода",
  "unmapped-barcode": "Баркод отсутствует в каталоге WB",
  "ambiguous-barcode": "Баркод относится к нескольким размерам WB",
  "conflicting-size-amounts": "Для одного размера указаны разные остатки",
  "invalid-size-alias": "У этого размера есть баркод с некорректным остатком",
  "unverified-stock": "WB вернул другое значение остатка",
  "wb-position-error": "WB отклонил позицию",
  "wb-request-error": "Запрос к WB завершился ошибкой",
  "retry-position-removed": "Позиция исчезла из выгрузки до повтора",
  "retry-position-invalid": "Остаток стал некорректным до повтора",
  "missing-in-export": "Позиция отсутствует в последней выгрузке",
  "source-unavailable": "Актуальный остаток из CSV недоступен",
};

export function issueLabel(code: string | null) {
  return code ? issues[code] ?? "Ошибка обработки позиции" : "";
}

export function httpErrorLabel(error: string | null) {
  switch (error) {
    case "network": return "Сетевой сбой";
    case "timeout": return "Таймаут";
    case "invalid-response": return "Некорректный ответ";
    case "http": return "Ошибка HTTP";
    default: return error ? "Ошибка запроса" : "";
  }
}

export function runLabel(status: RunStatus) {
  return runLabels[status] ?? runLabels.idle;
}
