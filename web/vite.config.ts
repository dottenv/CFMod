import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { ENDPOINTS } from "./src/constants";

/**
 * Браузер всегда ходит на относительный `/api`.
 * Хост локального сервера берётся только из локального модуля констант
 * и используется исключительно прокси режима разработки.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      "/api": {
        target: ENDPOINTS.localApi,
        changeOrigin: true
      }
    }
  },
  preview: {
    host: "0.0.0.0"
  }
});
