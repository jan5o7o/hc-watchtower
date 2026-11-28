import { defineConfig } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// TanStack Start in SPA mode.
//
// The app is one long-lived client surface: a websocket subscription, an xterm
// instance per terminal, react-query caches and a theme that is applied before
// first paint. None of that benefits from hydration, and the gateway already
// serves /api and /ws from the same Bun process, so Start is used for what it
// genuinely adds here: file routes, its router, and the build pipeline.
//
// Consequence: the build emits a client bundle plus a prerendered shell. The
// gateway keeps serving them (server/config.ts prefers `dist/client` when it
// exists) — no server entry, no SSR, no adapter.
export default defineConfig({
  plugins: [
    tailwindcss(),
    tanstackStart({
      spa: {
        enabled: true,
        // The gateway serves `dist/client/index.html` for `/` and every client
        // route. Start's default shell path is `/_shell`; ours must be the
        // document the static handler already knows how to fall back to.
        prerender: { outputPath: '/index.html' },
      },
    }),
    viteReact(),
  ],
  server: {
    // SPA dev server only. The API lives on the Bun gateway (5270).
    port: 5271,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5270',
        changeOrigin: true,
      },
      // The event stream is a websocket on the gateway, not under /api — the
      // SPA dev server has to proxy it explicitly or the browser dials Vite.
      '/ws': {
        target: 'ws://127.0.0.1:5270',
        ws: true,
      },
    },
  },
});
