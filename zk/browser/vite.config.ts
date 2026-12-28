import { defineConfig } from "vite";

export default defineConfig({
  root: "page",
  base: "./",
  // bb.js ships module workers and top-level await; the Noir tutorial excludes it from prebundling.
  optimizeDeps: { exclude: ["@aztec-foundation/bb.js", "@noir-lang/noirc_abi", "@noir-lang/acvm_js"] },
  build: { outDir: "../dist", emptyOutDir: true, target: "esnext", chunkSizeWarningLimit: 20_000 },
  worker: { format: "es" },
  server: { fs: { allow: ["../.."] } },
});
