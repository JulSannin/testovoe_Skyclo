import { env } from "node:process";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));

export default defineConfig(({ mode }) => {
  const port = env.PORT ?? loadEnv(mode, projectRoot, "PORT").PORT ?? "3000";

  return {
    plugins: [react()],
    resolve: { tsconfigPaths: true },
    build: {
      outDir: "../dist/frontend",
      emptyOutDir: true,
    },
    server: {
      host: "127.0.0.1",
      strictPort: true,
      proxy: {
        "/api": `http://127.0.0.1:${port}`,
      },
    },
  };
});
