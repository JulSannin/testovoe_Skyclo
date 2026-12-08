import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router";
import { App } from "./App";

const theme = createTheme({
  palette: {
    primary: { main: "#682caf" },
    warning: { main: "#a24d0d" },
    info: { main: "#166891" },
    background: { default: "#f6f7fb", paper: "#ffffff" },
    text: { primary: "#202136", secondary: "#555b72" },
    divider: "#dfe2ec",
  },
  shape: { borderRadius: 10 },
  typography: {
    fontFamily: 'system-ui, "Segoe UI", sans-serif',
    h3: { fontSize: "2rem", fontWeight: 750, letterSpacing: "-.035em" },
    h4: { fontSize: "1.8rem", fontWeight: 750, fontVariantNumeric: "tabular-nums" },
    h6: { fontSize: "1.05rem", fontWeight: 700 },
    button: { textTransform: "none", fontWeight: 650 },
  },
  components: {
    MuiTableCell: {
      styleOverrides: {
        head: { backgroundColor: "#f6f7fb", color: "#474d65", fontWeight: 700, whiteSpace: "nowrap" },
        sizeSmall: { paddingTop: 10, paddingBottom: 10 },
      },
    },
  },
});
const queryClient = new QueryClient({ defaultOptions: { queries: { networkMode: "always", retry: false } } });

const root = document.getElementById("root");
if (!root) {
  throw new Error("Корневой элемент приложения отсутствует.");
}

createRoot(root).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <QueryClientProvider client={queryClient}>
        <BrowserRouter><App /></BrowserRouter>
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
);
