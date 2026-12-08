import { Alert, Chip, Link, MenuItem, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router";
import { getJson } from "@/shared/api/http";
import type { ProductsResponse, StockPosition } from "@/shared/api/stockTypes";
import { UPDATE_INTERVAL_MS } from "@/shared/api/useSyncStatus";
import { fileLabel, formatDate, formatNumber, issueLabel } from "@/shared/lib/format";
import { useTableUrl } from "@/shared/lib/useTableUrl";
import { EmptyState, LoadingState, Pagination, RequestError, ScreenHeading } from "@/shared/ui/Screen";

function badge(position: StockPosition, csvOnly: boolean) {
  if (position.state === "error") return { label: "Ошибка", color: "error" } as const;
  if (csvOnly) return { label: "Прочитан", color: "success" } as const;
  if (position.state === "pending") return { label: "Ожидает отправки", color: "warning" } as const;
  if (position.csvAmount === null) return { label: "Нет остатка CSV", color: "default" } as const;
  if (position.uncertain) return { label: "Ожидает сверки", color: "warning" } as const;
  if (position.verifiedAmount === position.csvAmount) return { label: "Подтверждён", color: "success" } as const;
  return { label: "К отправке", color: "info" } as const;
}

export function ProductsPage() {
  const { params, page, pageSize, update } = useTableUrl();
  const barcode = params.get("barcode") ?? "";
  const rawState = params.get("state");
  const state = rawState === "ready" || rawState === "pending" || rawState === "error" ? rawState : "";
  const filters = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (barcode) filters.set("barcode", barcode);
  if (state) filters.set("state", state);

  const query = useQuery({
    queryKey: ["products", barcode, state, page, pageSize],
    queryFn: ({ signal }) => getJson<ProductsResponse>(`/products?${filters}`, signal),
    refetchInterval: UPDATE_INTERVAL_MS,
  });
  const csvOnly = query.data?.mode === "csv";
  const file = query.data?.file;
  const unavailableFile = file?.state === "ready" ? null : file;

  return (
    <>
      <ScreenHeading title="Товары" />
      <Paper variant="outlined">
        <Stack direction={{ xs: "column", sm: "row" }} gap={2} sx={{ p: 2.5 }}>
          <TextField id="product-barcode" type="search" size="small" label="Поиск по баркоду" value={barcode}
            onChange={(event) => update({ barcode: event.target.value }, true, true)} sx={{ width: { sm: 280 } }} />
          <TextField id="product-state" select size="small" label="Состояние" value={state}
            onChange={(event) => update({ state: event.target.value }, true)} sx={{ width: { sm: 200 } }}>
            <MenuItem value="">Все состояния</MenuItem>
            <MenuItem value="ready">Без ошибок</MenuItem>
            {(!csvOnly || state === "pending") && <MenuItem value="pending">Ожидает отправки</MenuItem>}
            <MenuItem value="error">С ошибкой</MenuItem>
          </TextField>
        </Stack>
        {query.isPending && <LoadingState />}
        {query.error && <RequestError error={query.error} retry={() => void query.refetch()} />}
        {unavailableFile && <Alert severity={unavailableFile.state === "error" ? "error" : "info"} sx={{ mx: 2.5, mb: 2.5 }}>
          {fileLabel(unavailableFile)}{unavailableFile.line && `, строка ${unavailableFile.line}`}
        </Alert>}
        {query.data && (query.data.items.length ? (
          <TableContainer>
            <Table size="small" aria-label="Остатки товаров" sx={{ minWidth: csvOnly ? 0 : 690 }}>
              <TableHead><TableRow>
                <TableCell>Баркод</TableCell>{!csvOnly && <TableCell>chrtId</TableCell>}<TableCell align="right">Остаток CSV</TableCell>
                {!csvOnly && <><TableCell align="right">Принято WB</TableCell><TableCell>Время приёма</TableCell></>}
                <TableCell>Состояние</TableCell>
              </TableRow></TableHead>
              <TableBody>
                {query.data.items.map((position) => (
                  <TableRow key={position.barcode} hover>
                    <TableCell component="th" scope="row" sx={{ fontFamily: "monospace" }}>{position.barcode}</TableCell>
                    {!csvOnly && <TableCell sx={{ fontFamily: "monospace" }}>{position.chrtId ?? "—"}</TableCell>}
                    <TableCell align="right">{formatNumber(position.csvAmount)}</TableCell>
                    {!csvOnly && <>
                      <TableCell align="right">{formatNumber(position.verifiedAmount)}</TableCell>
                      <TableCell sx={{ whiteSpace: "nowrap" }}>{formatDate(position.verifiedAt)}</TableCell>
                    </>}
                    <TableCell>
                      <Chip size="small" variant="outlined" {...badge(position, csvOnly)} />
                      <Typography variant="body2" color="text.secondary">
                        {issueLabel(position.issueCode) || (!csvOnly && position.verifiedAmount === null && position.csvAmount !== null ? "WB ещё не подтвердил остаток" : "")}
                        {position.requestId && <> · <Link component={RouterLink} to={`/requests?request=${position.requestId}`}>Запрос</Link></>}
                      </Typography>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        ) : !unavailableFile && <EmptyState>{barcode || state ? "По этим фильтрам товаров нет" : "Товары появятся после чтения выгрузки"}</EmptyState>)}
        {!!query.data?.total && <Pagination page={page} pageSize={pageSize} total={query.data.total}
          onPage={(selected, replace) => update({ page: selected }, false, replace)} onPageSize={(selected) => update({ pageSize: selected }, true)} />}
      </Paper>
    </>
  );
}
