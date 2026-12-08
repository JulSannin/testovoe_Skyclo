import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Alert, Box, Button, LinearProgress, Link, Snackbar, Stack, Typography } from "@mui/material";
import { Link as RouterLink, Navigate, NavLink, Route, Routes } from "react-router";
import type { RetryEvent } from "@/shared/api/stockTypes";
import { useSyncStatus } from "@/shared/api/useSyncStatus";

const OverviewPage = lazy(async () => ({ default: (await import("@/pages/overview")).OverviewPage }));
const JournalPage = lazy(async () => ({ default: (await import("@/pages/journal")).JournalPage }));
const ProductsPage = lazy(async () => ({ default: (await import("@/pages/products")).ProductsPage }));

const pages = [
  { path: "/", title: "Обзор" },
  { path: "/products", title: "Товары" },
  { path: "/requests", title: "Журнал" },
];

function RetryNotifications({ events }: { events: RetryEvent[] }) {
  const lastSeen = useRef<number | null>(null);
  const [queue, setQueue] = useState<RetryEvent[]>([]);

  useEffect(() => {
    const newest = events.at(-1)?.requestId ?? 0;
    if (lastSeen.current === null) {
      lastSeen.current = newest;
      return;
    }
    const seen = lastSeen.current;
    const updates = events.filter((event) => event.requestId > seen);
    if (updates.length) {
      lastSeen.current = newest;
      setQueue((previous) => [...previous, ...updates]);
    }
  }, [events]);

  const notice = queue[0];
  if (!notice) return null;
  function dismiss() {
    setQueue((previous) => previous[0]?.requestId === notice.requestId ? previous.slice(1) : previous);
  }

  return (
    <Snackbar key={notice.requestId} open autoHideDuration={6_000} anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
      onClose={(_event, reason) => { if (reason !== "clickaway") dismiss(); }}>
      <Alert severity="success" variant="filled" action={
        <Button color="inherit" size="small" component={RouterLink} to={`/requests?request=${notice.requestId}`} onClick={dismiss}>
          Запрос
        </Button>
      }>Остаток обновлён после повтора</Alert>
    </Snackbar>
  );
}

export function App() {
  const { data, isPending } = useSyncStatus();
  const csvOnly = data?.mode === "csv";

  return (
    <Box sx={{ minHeight: "100vh", display: "grid", gridTemplateColumns: { xs: "1fr", md: "228px minmax(0, 1fr)" } }}>
      <Box component="aside" sx={{ bgcolor: "#18182a", color: "#f7f5ff", px: { xs: 2, md: 2.5 }, py: { xs: 2, md: 3 } }}>
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: { xs: 2, md: 4 } }}>
          <Box aria-hidden="true" sx={{ width: 42, height: 42, display: "grid", placeItems: "center", borderRadius: 2,
            bgcolor: "#7b39d4", fontWeight: 800, letterSpacing: "-.04em" }}>{csvOnly ? "CSV" : "WB"}</Box>
          <Box>
            <Typography fontWeight={750} lineHeight={1.35}>{csvOnly ? "Остатки товаров" : "Остатки WB"}</Typography>
            {!csvOnly && <Typography variant="body2" sx={{ color: "#b9b6ce" }}>Склад FBS</Typography>}
          </Box>
        </Stack>
        <Stack component="nav" aria-label="Основная навигация" direction={{ xs: "row", md: "column" }} spacing={0.75}>
          {pages.filter(({ path }) => path !== "/requests" || data?.mode === "wb").map(({ path, title }) => (
            <Link key={path} component={NavLink} to={path} end={path === "/"} underline="none" color="inherit" sx={{
              display: "block", px: 1.5, py: 1.1, borderRadius: 1.5, color: "#cecae0", fontWeight: 600,
              "&:hover": { bgcolor: "#292640", color: "white" },
              "&[aria-current=page]": { bgcolor: "#343052", color: "white" },
            }}>{title}</Link>
          ))}
        </Stack>
      </Box>
      <Box component="main" sx={{ minWidth: 0, width: "100%", maxWidth: 1440, mx: "auto", px: { xs: 2, sm: 3, lg: 5 }, py: { xs: 3, md: 4.5 } }}>
        <Suspense fallback={<LinearProgress aria-label="Загрузка раздела" />}>
          <Routes>
            <Route path="/" element={<OverviewPage />} />
            <Route path="/products" element={<ProductsPage />} />
            <Route path="/requests" element={isPending ? <LinearProgress aria-label="Загрузка раздела" /> :
              csvOnly ? <Navigate to="/" replace /> : <JournalPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </Box>
      {data?.mode === "wb" && <RetryNotifications events={data.retryEvents} />}
    </Box>
  );
}
