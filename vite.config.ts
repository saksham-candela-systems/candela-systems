import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

import { nitro } from "nitro/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";

import tailwindcss from "@tailwindcss/vite";

const config = defineConfig({
  resolve: {
    dedupe: [
      "react",
      "react-dom",
      "@tanstack/react-router",
      "@tanstack/react-query",
    ],
  },
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
      "@tanstack/react-query",
      "@tanstack/react-router",
    ],
  },
  plugins: [
    tsconfigPaths({ projects: ["./tsconfig.json"] }),
    tailwindcss(),
    nitro({ preset: "bun", plugins: ["./src/server/jobs/nitroPlugin.ts"] }),
    tanstackStart(),
    viteReact(),
  ],
  // The SSR environment (consumer: "server") automatically adds the "react-server"
  // export condition. @tanstack/react-start/server resolves to server.rsc.js under
  // that condition — a stub that doesn't export createStartHandler — breaking the
  // server entry. Override SSR conditions to exclude "react-server" so the regular
  // "import" condition is used instead, which resolves to the full server.js.
  environments: {
    ssr: {
      resolve: {
        conditions: ["node", "import", "module", "default"],
        externalConditions: ["node", "import", "module", "default"],
      },
    },
  },
  build: {
    target: "esnext",
    minify: "esbuild",
    sourcemap: false,
    rollupOptions: {
      external: ["bun"],
    },
  },
  server: {
    fs: { strict: false },
    allowedHosts: true,
  },
});

export default config;
