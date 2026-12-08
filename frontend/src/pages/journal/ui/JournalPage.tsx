import { Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { getJson } from "@/shared/api/http";
import type { HttpAttempt, HttpDetails, ListResponse, RunInfo } from "@/shared/api/stockTypes";
import { UPDATE_INTERVAL_MS } from "@/shared/api/useSyncStatus";
import { formatDate, httpErrorLabel, runLabel } from "@/shared/lib/format";
import { useTableUrl } from "@/shared/lib/useTableUrl";
import { EmptyState, LoadingState, Pagination, RequestError, ScreenHeading } from "@/shared/ui/Screen";

function resultText(attempt: HttpAttempt) {
  if (attempt.status === null) return httpErrorLabel(attempt.error) || "Ответ отсутствует";
  if (attempt.error && attempt.error !== "http") return `HTTP ${attempt.status} · ${httpErrorLabel(attempt.error)}`;
  return `HTTP ${attempt.status}`;
}

function AttemptResult({ attempt }: { attempt: HttpAttempt }) {
  return <Chip size="small" color={attempt.error ? "error" : "success"} variant="outlined" label={resultText(attempt)} />;
}

function OpenAttempt({ id, open }: { id: number; open: () => void }) {
  return <Button size="small" aria-label={`Открыть запрос № ${id}`} onClick={open}>Открыть</Button>;
}

function prettyBody(body: string) {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

function LogValue({ value, empty }: { value: string | null; empty: string }) {
  return value ? <Box component="pre" sx={{
    bgcolor: "#f5f6fa", border: "1px solid", borderColor: "divider", borderRadius: 2, px: 1.5, py: 1.25,
    fontSize: "0.8rem", whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 300, overflow: "auto", my: 1,
  }}>{value}</Box> : <Typography variant="body2" color="text.secondary">{empty}</Typography>;
}

function AttemptDialog({ id, close }: { id: number | null; close: () => void }) {
  const query = useQuery({
    queryKey: ["request-detail", id],
    queryFn: ({ signal }) => getJson<HttpDetails>(`/requests/${id}`, signal),
    enabled: id !== null,
  });
  const attempt = query.data;

  return (
    <Dialog open={id !== null} onClose={close} maxWidth="md" fullWidth aria-labelledby="attempt-title">
      <DialogTitle id="attempt-title">Запрос № {id}</DialogTitle>
      <DialogContent dividers>
        {query.isPending && <LoadingState />}
        {query.error && <RequestError error={query.error} retry={() => void query.refetch()} />}
        {attempt && <Stack spacing={2}>
          <Typography sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}>{attempt.method} {attempt.url}</Typography>
          <Typography variant="body2" color="text.secondary">
            {formatDate(attempt.startedAt)} · {resultText(attempt)} · {attempt.durationMs} мс · попытка {attempt.attempt}
          </Typography>
          <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", md: "repeat(2, minmax(0, 1fr))" } }}>
            <Stack spacing={1}>
              <Typography component="h2" variant="h6">Запрос</Typography>
              <Typography variant="subtitle2">Заголовки</Typography>
              <LogValue value={JSON.stringify(attempt.requestHeaders, null, 2)} empty="Заголовков нет" />
              <Typography variant="subtitle2">Тело</Typography>
              <LogValue value={prettyBody(attempt.requestBody)} empty="Пустое тело запроса" />
            </Stack>
            <Stack spacing={1}>
              <Typography component="h2" variant="h6">Ответ</Typography>
              <Typography variant="subtitle2">Заголовки</Typography>
              <LogValue value={attempt.responseHeaders && JSON.stringify(attempt.responseHeaders, null, 2)} empty="Заголовки ответа отсутствуют" />
              <Typography variant="subtitle2">Тело</Typography>
              <LogValue value={attempt.responseBody === null ? null : prettyBody(attempt.responseBody)}
                empty={attempt.responseBody === "" ? "Пустое тело ответа" : "Тело ответа отсутствует"} />
            </Stack>
          </Box>
        </Stack>}
      </DialogContent>
      <DialogActions><Button onClick={close}>Закрыть</Button></DialogActions>
    </Dialog>
  );
}

export function JournalPage() {
  const { params, page, pageSize, update } = useTableUrl();
  const runId = params.get("runId") ?? "";
  const errorsOnly = params.get("errorsOnly") === "true";
  const rawId = Number(params.get("request"));
  const selectedId = Number.isSafeInteger(rawId) && rawId > 0 ? rawId : null;
  const filters = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (runId) filters.set("runId", runId);
  if (errorsOnly) filters.set("errorsOnly", "true");

  const query = useQuery({
    queryKey: ["requests", runId, errorsOnly, page, pageSize],
    queryFn: ({ signal }) => getJson<ListResponse<HttpAttempt>>(`/requests?${filters}`, signal),
    refetchInterval: UPDATE_INTERVAL_MS,
  });
  const runs = useQuery({
    queryKey: ["recent-runs"],
    queryFn: ({ signal }) => getJson<{ items: RunInfo[] }>("/runs", signal),
    refetchInterval: UPDATE_INTERVAL_MS,
  });

  return (
    <>
      <ScreenHeading title="Журнал запросов" />
      <Paper variant="outlined">
        <Stack direction={{ xs: "column", sm: "row" }} gap={2} alignItems={{ sm: "center" }} sx={{ p: 2.5 }}>
          <TextField id="journal-run" select size="small" label="Проход" value={runId}
            onChange={(event) => update({ runId: event.target.value }, true)} sx={{ width: { sm: 300 } }}>
            <MenuItem value="">Все проходы</MenuItem>
            {runId && !runs.data?.items.some((run) => run.id === runId) && <MenuItem value={runId}>Проход {runId.slice(0, 8)}</MenuItem>}
            {runs.data?.items.map((run) => (
              <MenuItem key={run.id} value={run.id}>{formatDate(run.startedAt)} · {runLabel(run.status)}</MenuItem>
            ))}
          </TextField>
          <FormControlLabel label="Только ошибки" control={
            <Checkbox checked={errorsOnly} onChange={(event) => update({ errorsOnly: event.target.checked ? "true" : null }, true)} />
          } />
        </Stack>
        {runs.error && !query.error && <RequestError error={runs.error} retry={() => void runs.refetch()} />}
        {query.isPending && <LoadingState />}
        {query.error && <RequestError error={query.error} retry={() => void query.refetch()} />}
        {query.data && (query.data.items.length ? <>
          <Stack component="ul" aria-label="Запросы к Wildberries" sx={{ display: { xs: "flex", sm: "none" }, listStyle: "none", m: 0, p: 0 }}>
            {query.data.items.map((attempt) => (
              <Stack component="li" key={attempt.id} spacing={1} sx={{ px: 2, py: 1.5, borderTop: "1px solid", borderColor: "divider" }}>
                <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}>
                  <Typography variant="body2" color="text.secondary">{formatDate(attempt.startedAt)}</Typography>
                  <AttemptResult attempt={attempt} />
                </Stack>
                <Typography variant="body2" sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}>
                  <strong>{attempt.method}</strong> {attempt.url}
                </Typography>
                <Stack direction="row" justifyContent="space-between" alignItems="center">
                  <Typography variant="body2" color="text.secondary">Попытка {attempt.attempt}</Typography>
                  <OpenAttempt id={attempt.id} open={() => update({ request: attempt.id })} />
                </Stack>
              </Stack>
            ))}
          </Stack>
          <TableContainer sx={{ display: { xs: "none", sm: "block" } }}>
            <Table size="small" aria-label="Запросы к Wildberries" sx={{ minWidth: 700 }}>
              <TableHead><TableRow><TableCell>Время</TableCell><TableCell>Метод</TableCell><TableCell>Адрес</TableCell>
                <TableCell>Результат</TableCell><TableCell align="right">Попытка</TableCell><TableCell align="right">Подробности</TableCell></TableRow></TableHead>
              <TableBody>
                {query.data.items.map((attempt) => (
                  <TableRow key={attempt.id} hover>
                    <TableCell sx={{ whiteSpace: "nowrap" }}>{formatDate(attempt.startedAt)}</TableCell>
                    <TableCell><Typography component="span" variant="body2" fontFamily="monospace">{attempt.method}</Typography></TableCell>
                    <TableCell sx={{ maxWidth: 440, overflowWrap: "anywhere" }}>{attempt.url}</TableCell>
                    <TableCell><AttemptResult attempt={attempt} /></TableCell>
                    <TableCell align="right">{attempt.attempt}</TableCell>
                    <TableCell align="right"><OpenAttempt id={attempt.id} open={() => update({ request: attempt.id })} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </> : <EmptyState>{runId || errorsOnly ? "По этим фильтрам запросов нет" : "Журнал появится после обращения к WB"}</EmptyState>)}
        {!!query.data?.total && <Pagination page={page} pageSize={pageSize} total={query.data.total}
          onPage={(selected, replace) => update({ page: selected }, false, replace)} onPageSize={(selected) => update({ pageSize: selected }, true)} />}
      </Paper>
      <AttemptDialog id={selectedId} close={() => update({ request: null }, false, true)} />
    </>
  );
}
