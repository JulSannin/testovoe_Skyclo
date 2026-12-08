import { useEffect } from "react";
import type { ReactNode } from "react";
import { Alert, Box, Button, LinearProgress, Stack, TablePagination, Typography } from "@mui/material";
import { PAGE_SIZES } from "../lib/useTableUrl";

export function ScreenHeading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={2} sx={{ mb: 3 }}>
      <Typography component="h1" variant="h3">{title}</Typography>
      {children}
    </Stack>
  );
}

export function LoadingState() {
  return <LinearProgress aria-label="Загрузка данных" sx={{ my: 2 }} />;
}

export function RequestError({ error, retry }: { error: Error; retry: () => void }) {
  return (
    <Alert severity="error" action={<Button color="inherit" size="small" onClick={retry}>Повторить</Button>}>
      {error.message}
    </Alert>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <Box sx={{ px: 3, py: 5, textAlign: "center", color: "text.secondary" }} role="status">{children}</Box>;
}

type PaginationProps = {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number, replace?: boolean) => void;
  onPageSize: (pageSize: number) => void;
};

export function Pagination({ page, pageSize, total, onPage, onPageSize }: PaginationProps) {
  const pageIndex = Math.min(page - 1, Math.max(0, Math.ceil(total / pageSize) - 1));
  useEffect(() => {
    if (pageIndex + 1 !== page) onPage(pageIndex + 1, true);
  }, [onPage, page, pageIndex]);

  return (
    <TablePagination
      component="div" count={total} page={pageIndex}
      rowsPerPage={pageSize} rowsPerPageOptions={PAGE_SIZES} labelRowsPerPage="Строк на странице"
      labelDisplayedRows={({ from, to, count }) => `${from}–${to} из ${count}`}
      getItemAriaLabel={(type) => type === "next" ? "Следующая страница" : "Предыдущая страница"}
      onPageChange={(_event, selected) => onPage(selected + 1)}
      onRowsPerPageChange={(event) => onPageSize(Number(event.target.value))}
      sx={{ ".MuiTablePagination-toolbar": { flexWrap: "wrap", justifyContent: "flex-end" } }}
    />
  );
}
