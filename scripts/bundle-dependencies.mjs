import { build } from "esbuild";
import { fileURLToPath } from "node:url";

// Bundle only the dependency entry points so OpenClaw's host imports and the
// plugin's file-relative paths stay in the TypeScript output.
await build({
  absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
  entryPoints: [
    "src/dependencies/agentmail.ts",
    "src/dependencies/svix.ts",
    "src/dependencies/zod.ts",
  ],
  outdir: "dist/dependencies",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  // The SDK loads x402 only on demand and ws can use an optional native addon.
  external: ["@x402/fetch", "bufferutil", "utf-8-validate"],
  // CommonJS dependencies such as ws still load Node built-ins with require.
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
});
