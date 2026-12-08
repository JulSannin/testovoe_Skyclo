export function readPagination(rawPage: unknown, rawPageSize: unknown) {
  const page = rawPage === undefined ? 1 : Number(rawPage);
  const pageSize = rawPageSize === undefined ? 50 : Number(rawPageSize);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000 ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) return undefined;
  return { pageSize, offset: (page - 1) * pageSize };
}
