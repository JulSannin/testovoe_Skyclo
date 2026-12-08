import { Alert, Box, Chip, Link, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router";
import { getJson } from "@/shared/api/http";
import type { CsvStatus, ListResponse, RunIssue } from "@/shared/api/stockTypes";
import { UPDATE_INTERVAL_MS, useSyncStatus } from "@/shared/api/useSyncStatus";
import { fileLabel, formatDate, formatNumber, httpErrorLabel, issueLabel, runColors, runLabels } from "@/shared/lib/format";
import { useTableUrl } from "@/shared/lib/useTableUrl";
import { EmptyState, LoadingState, Pagination, RequestError, ScreenHeading } from "@/shared/ui/Screen";

const operationLabels = { catalog: "Чтение каталога", write: "Запись остатков", readback: "Сверка остатков" };

function Metric({ label, value, highlight }: { label: string; value: number | undefined; highlight?: boolean }) {
  return (
    <Paper variant="outlined" sx={{ p: 2.5 }}>
      <Typography color="text.secondary" variant="body2" fontWeight={600}>{label}</Typography>
      <Typography variant="h4" component="p" color={highlight ? "error.main" : "text.primary"} sx={{ mt: 1 }}>
        {formatNumber(value)}
      </Typography>
    </Paper>
  );
}

function Issues({ issueCount, runId }: { issueCount: number; runId?: string }) {
  const { page, pageSize, update } = useTableUrl();
  const endpoint = runId ? `/runs/${runId}/issues` : "/csv/issues";
  const issues = useQuery({
    queryKey: ["stock-issues", endpoint, page, pageSize],
    queryFn: ({ signal }) => getJson<ListResponse<RunIssue>>(`${endpoint}?page=${page}&pageSize=${pageSize}`, signal),
    enabled: issueCount > 0,
    refetchInterval: runId ? false : UPDATE_INTERVAL_MS,
  });
  const items = issueCount > 0 ? issues.data : undefined;
  const title = runId ? "Ошибки последнего прохода" : "Ошибки в выгрузке";

  return (
    <Paper component="section" variant="outlined" aria-labelledby="issues-title">
      <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1} sx={{ p: 2.5 }}>
        <Typography id="issues-title" component="h2" variant="h6">{title}</Typography>
        {runId && <Link component={RouterLink} to={{ pathname: "/requests", search: new URLSearchParams({ runId }).toString() }}>
          Запросы прохода
        </Link>}
      </Stack>
      {issueCount === 0 && <EmptyState>Ошибок по позициям нет</EmptyState>}
      {issueCount > 0 && issues.isPending && <LoadingState />}
      {issueCount > 0 && issues.error && <RequestError error={issues.error} retry={() => void issues.refetch()} />}
      {items && (items.items.length ? (
        <TableContainer>
          <Table size="small" aria-label={title}>
            <TableHead><TableRow><TableCell>Баркод</TableCell><TableCell>Строка</TableCell><TableCell>Причина</TableCell>{runId && <TableCell>Запрос</TableCell>}</TableRow></TableHead>
            <TableBody>
              {items.items.map((issue, index) => (
                <TableRow key={`${issue.line ?? index}:${issue.barcode ?? ""}:${issue.code}`}>
                  <TableCell sx={{ fontVariantNumeric: "tabular-nums" }}>
                    {issue.hasProduct && issue.barcode ? (
                      <Link component={RouterLink} to={{ pathname: "/products", search: new URLSearchParams({ barcode: issue.barcode }).toString() }}>
                        {issue.barcode}
                      </Link>
                    ) : issue.barcode ?? "—"}
                  </TableCell>
                  <TableCell>{issue.line ?? "—"}</TableCell>
                  <TableCell>{issueLabel(issue.code)}</TableCell>
                  {runId && <TableCell>
                    {issue.hasRequest && issue.requestId ? (
                      <Link component={RouterLink} to={`/requests?request=${issue.requestId}`}>№ {issue.requestId}</Link>
                    ) : "—"}
                  </TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      ) : <EmptyState>На этой странице записей нет</EmptyState>)}
      {!!items?.total && <Pagination
        page={page} pageSize={pageSize} total={items.total}
        onPage={(selected, replace) => update({ page: selected }, false, replace)}
        onPageSize={(selected) => update({ pageSize: selected }, true)}
      />}
    </Paper>
  );
}

function CsvOverview({ source }: { source: CsvStatus }) {
  const { file } = source;
  return (
    <>
      <Paper component="section" variant="outlined" sx={{ p: 2.5 }}>
        <Typography component="h2" variant="h6" sx={{ mb: 1.5 }}>Выгрузка CSV</Typography>
        <Stack direction="row" gap={1.5} flexWrap="wrap" alignItems="center">
          <Typography color="text.secondary" sx={{ overflowWrap: "anywhere" }}>{source.fileName}</Typography>
          <Chip size="small" label={fileLabel(file)} color={file.state === "ready" ? "success" : file.state === "error" ? "error" : "default"} />
        </Stack>
        {file.line && <Typography variant="body2" sx={{ mt: 2 }}>Строка {file.line}</Typography>}
      </Paper>
      <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", sm: "repeat(3, minmax(0, 1fr))" } }}>
        <Metric label="Строк из CSV" value={source.rowsRead} />
        <Metric label="Товаров с остатками" value={source.productCount} />
        <Metric label="Ошибок в строках" value={source.issueCount} highlight={source.issueCount > 0} />
      </Box>
      {file.state === "ready" && <Issues issueCount={source.issueCount} />}
    </>
  );
}

export function OverviewPage() {
  const status = useSyncStatus();
  const current = status.data;
  const errorAlert = status.error && <RequestError error={status.error} retry={() => void status.refetch()} />;
  if (current?.mode === "csv") {
    return (
      <>
        <ScreenHeading title="Обзор"><Chip label="Локальный режим" variant="outlined" /></ScreenHeading>
        <Stack spacing={2.5}>{errorAlert}<CsvOverview source={current} /></Stack>
      </>
    );
  }
  const run = current?.lastRun;
  const targetStatus = current?.activeRun ? "active" : run?.status ?? "idle";
  const file = run?.file;

  return (
    <>
      <ScreenHeading title="Обзор">
        {current && <Chip label={runLabels[targetStatus]} color={runColors[targetStatus]} variant="outlined" />}
      </ScreenHeading>
      <Stack spacing={2.5}>
        {status.isPending && <LoadingState />}
        {errorAlert}
        {current?.configurationError && <Alert severity="warning">{current.configurationError}</Alert>}
        {current && <>
          <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", sm: "repeat(3, minmax(0, 1fr))" } }}>
            <Metric label="Строк из CSV" value={run?.rowsRead} />
            <Metric label="Обновлено в WB" value={run?.updated} />
            <Metric label="Ошибки" value={run ? run.issueCount + Number(Boolean(run.requestError)) : undefined}
              highlight={Boolean(run && (run.issueCount || run.requestError))} />
          </Box>
          <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1.5fr) minmax(0, 1fr)" } }}>
            <Paper component="section" variant="outlined" sx={{ p: 2.5 }}>
              <Typography component="h2" variant="h6" sx={{ mb: 1.5 }}>Синхронизация</Typography>
              <Box component="dl" sx={{ m: 0, display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 1.4 }}>
                {current.activeRun && <><Typography component="dt" color="text.secondary">Текущий проход начат</Typography>
                  <Typography component="dd" sx={{ m: 0 }}>{formatDate(current.activeRun.startedAt)}</Typography></>}
                <Typography component="dt" color="text.secondary">Последний завершённый проход</Typography>
                <Typography component="dd" sx={{ m: 0 }}>{formatDate(run?.finishedAt)}</Typography>
                <Typography component="dt" color="text.secondary">Последний полный успех</Typography>
                <Typography component="dd" sx={{ m: 0 }}>{formatDate(current.lastSuccessAt)}</Typography>
                <Typography component="dt" color="text.secondary">Последнее обновление в WB</Typography>
                <Typography component="dd" sx={{ m: 0 }}>{formatDate(current.lastAcceptedAt)}</Typography>
              </Box>
              {run?.status === "success" && run.updated === 0 && <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                Обновлений не было
              </Typography>}
            </Paper>
            <Paper component="section" variant="outlined" sx={{ p: 2.5 }}>
              <Typography component="h2" variant="h6" sx={{ mb: 1.5 }}>Выгрузка CSV</Typography>
              <Chip size="small" label={fileLabel(file)} color={file?.state === "ready" ? "success" : file?.state === "error" ? "error" : "default"} />
              {file?.line && <Typography variant="body2" sx={{ mt: 2 }}>Строка {file.line}</Typography>}
              {Boolean(run?.pendingCount) && <Typography variant="body2" sx={{ mt: 2 }}>
                Ожидают отправки <strong>{formatNumber(run?.pendingCount)}</strong>
                {run?.retryAt && <> · повтор после {formatDate(run.retryAt)}</>}
              </Typography>}
            </Paper>
          </Box>
          {run?.requestError && <Alert severity="error">
            {operationLabels[run.requestError.operation]} · {httpErrorLabel(run.requestError.reason)}
            {run.requestError.status ? ` · HTTP ${run.requestError.status}` : ""}
          </Alert>}
          {run && <Issues key={run.id} runId={run.id} issueCount={run.issueCount} />}
        </>}
      </Stack>
    </>
  );
}
