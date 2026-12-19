import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Part C writes the Polly voice pack to shared/voice: manifest.json, hi/*.mp3, en/*.mp3
  publicDir: "../shared/voice",
  server: { port: 5173, host: true },
});
