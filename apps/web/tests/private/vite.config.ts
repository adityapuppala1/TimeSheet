/** The test pages, built with the product's own Vite settings. Only where the pages come from and go to is different. */
import { resolve } from "node:path";
import { defineConfig, mergeConfig } from "vite";
import product from "../../vite.config.ts";

export default defineConfig((env) =>
  mergeConfig(product(env), {
    root: resolve(import.meta.dirname, "pages"),
    publicDir: false,
    build: {
      outDir: resolve(import.meta.dirname, "dist/pages"),
      emptyOutDir: true,
      rolldownOptions: { input: [resolve(import.meta.dirname, "pages/index.html"), resolve(import.meta.dirname, "pages/probe.html"), resolve(import.meta.dirname, "pages/engine.html")] }
    }
  })
);
