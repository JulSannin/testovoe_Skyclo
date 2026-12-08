import { useSearchParams } from "react-router";

export const PAGE_SIZES = [25, 50, 100];

export function useTableUrl() {
  const [params, setParams] = useSearchParams();
  const rawPage = Number(params.get("page"));
  const rawPageSize = Number(params.get("pageSize"));
  const page = Number.isSafeInteger(rawPage) && rawPage >= 1 && rawPage <= 1_000_000 ? rawPage : 1;
  const pageSize = PAGE_SIZES.includes(rawPageSize) ? rawPageSize : 25;

  function update(values: Record<string, string | number | null>, resetPage = false, replace = false) {
    const next = new URLSearchParams(params);
    if (resetPage) next.delete("page");
    for (const [key, value] of Object.entries(values)) {
      if (value === null || value === "" || (key === "page" && value === 1) || (key === "pageSize" && value === 25)) next.delete(key);
      else next.set(key, String(value));
    }
    setParams(next, { replace });
  }

  return { params, page, pageSize, update };
}
