import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import { nodePolyfills } from "vite-plugin-node-polyfills";

import { KOIOS_UPSTREAMS } from "./src/koiosUpstreams";
import { PREVIEW_MARKER, previewTags } from "./src/previewTags";

// /koios/<network>/… → <upstream>/…
const koiosProxy = Object.fromEntries(
  Object.entries(KOIOS_UPSTREAMS).map(([network, target]) => [
    `/koios/${network}`,
    { target, changeOrigin: true, rewrite: (path: string) => path.replace(`/koios/${network}`, "") },
  ]),
);

// The short commit the bundle is built from, shown in the footer. CI and the
// deploy script pass VITE_GIT_SHA; a local build asks git; outside a git
// checkout it is "dev".
function buildSha(): string {
  if (process.env.VITE_GIT_SHA) return process.env.VITE_GIT_SHA.slice(0, 7);
  try {
    return execSync("git rev-parse --short=7 HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "dev";
  }
}

function cardHash(): string {
  return createHash("sha256").update(readFileSync(new URL("./public/og.jpg", import.meta.url))).digest("hex").slice(0, 10);
}

const require = createRequire(import.meta.url);

// Files from the linked ../off-chain package get the polyfill shims injected
// too; point those imports at this package's copy. Use the ES module build
// (dist/index.js): require.resolve finds dist/index.cjs, which the dev server
// pre-bundles with the Buffer shim injected into itself, and the app then
// stops at "Cannot access ... before initialization".
export const shims: Record<string, string> = Object.fromEntries(
  ["buffer", "global", "process"].map((s) => [
    `vite-plugin-node-polyfills/shims/${s}`,
    join(dirname(require.resolve(`vite-plugin-node-polyfills/shims/${s}`)), "index.js"),
  ]),
);

export default defineConfig(({ mode }) => ({
  // Relative asset paths: the build works from any host path (or a file).
  base: "./",
  plugins: [
    react(),
    {
      name: "vestry-preview-tags",
      transformIndexHtml: (html: string) => html.replace(PREVIEW_MARKER, previewTags(loadEnv(mode, process.cwd(), "VITE_").VITE_SITE_URL, cardHash())),
    },
    // MeshJS (cardano-js-sdk) expects Buffer and a few Node built-ins.
    nodePolyfills({ include: ["buffer", "crypto", "events", "stream", "util"], globals: { Buffer: true, process: true } }),
  ],
  define: { __BUILD_SHA__: JSON.stringify(buildSha()) },
  // vestry-off-chain is linked from ../off-chain; use one copy of Mesh.
  resolve: { alias: shims, dedupe: ["@meshsdk/core", "@meshsdk/common", "@meshsdk/core-cst", "@meshsdk/provider", "@meshsdk/wallet"] },
  // Pre-bundle the shims at startup. Found later, they make the dev server
  // reload the page in the middle of its first load.
  optimizeDeps: { include: Object.keys(shims) },
  // Deployment records live in ../deployments (read with import.meta.glob).
  // Public Koios sends no CORS headers on its answers, so the app reads it
  // through /koios/<network> on its own origin (deploy/nginx does the same).
  server: { fs: { allow: [".."] }, proxy: koiosProxy },
  preview: { proxy: koiosProxy },
  build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 6000 },
  // Some tests apply script parameters, which is CPU-bound; 5 s is too short on a busy machine.
  test: { environment: "node", include: ["src/**/*.test.ts"], testTimeout: 30_000 },
}));
