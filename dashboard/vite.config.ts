import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { port: 5175, host: true },
  build: { chunkSizeWarningLimit: 2000, sourcemap: true },
});
