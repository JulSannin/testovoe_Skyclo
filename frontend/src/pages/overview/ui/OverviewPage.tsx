import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import Container from "@mui/material/Container";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useQuery } from "@tanstack/react-query";
import { getServerHealth } from "../api/getServerHealth";

export function OverviewPage() {
  const health = useQuery({
    queryKey: ["server-health"],
    queryFn: ({ signal }) => getServerHealth(signal),
    networkMode: "always",
    retry: false,
  });

  return (
    <Container component="main" maxWidth="sm" sx={{ py: { xs: 5, sm: 8 } }}>
      <Stack spacing={3}>
        <Typography component="h1" variant="h4" fontWeight={650}>
          Остатки Wildberries
        </Typography>
        <Paper component="section" variant="outlined" sx={{ p: 3 }}>
          <Stack spacing={2}>
            <Typography component="h2" variant="h6">
              Состояние локального сервера
            </Typography>
            {health.isPending || health.isFetching ? (
              <Typography role="status">Проверяем подключение…</Typography>
            ) : health.isError ? (
              <Alert
                severity="error"
                action={
                  <Button color="inherit" size="small" onClick={() => void health.refetch()}>
                    Повторить
                  </Button>
                }
              >
                {health.error.message}
              </Alert>
            ) : (
              <Alert severity="success" role="status">
                Сервер доступен, SQLite подключена.
              </Alert>
            )}
          </Stack>
        </Paper>
      </Stack>
    </Container>
  );
}
