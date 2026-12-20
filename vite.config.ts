import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const coiHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  base: "/pebble-lantern/",
  plugins: [react(), tailwindcss()],
  server: {
    headers: coiHeaders,
  },
  preview: {
    headers: coiHeaders,
  },
  worker: {
    format: "es",
  },
  build: {
    target: "es2020",
  },
});
