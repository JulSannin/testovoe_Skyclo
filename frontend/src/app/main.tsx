import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OverviewPage } from "@/pages/overview";

const theme = createTheme({
  palette: {
    primary: { main: "#155e75" },
    background: { default: "#f4f6f8" },
  },
  typography: {
    fontFamily: 'system-ui, "Segoe UI", sans-serif',
  },
});
const queryClient = new QueryClient();

const root = document.getElementById("root");
if (!root) {
  throw new Error("Корневой элемент приложения отсутствует.");
}

createRoot(root).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <QueryClientProvider client={queryClient}>
        <OverviewPage />
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
);
