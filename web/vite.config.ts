import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  // The API only accepts its own origin, so the proxy has to present it.
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4141",
        changeOrigin: true,
        headers: { origin: "http://127.0.0.1:4141" },
      },
    },
  },
});
