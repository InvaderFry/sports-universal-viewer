import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Fantasy Hub',
        short_name: 'Fantasy Hub',
        description: 'All my fantasy matchups, live.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#0e1116',
        theme_color: '#0e1116',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // App shell only. Private league data is never cached offline (plan §3.4).
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          { urlPattern: ({ url }) => url.pathname.startsWith('/api/'), handler: 'NetworkOnly' },
          // Fallback team logos from ESPN (when the bundled copy is missing).
          {
            // The <img> uses crossorigin, so responses are CORS (not opaque) and
            // only real 200s are cached: an ESPN error is never kept.
            urlPattern: ({ url }) => url.hostname === 'a.espncdn.com' && url.search.includes('teamlogos'),
            handler: 'CacheFirst',
            options: { cacheName: 'team-logos', expiration: { maxEntries: 40, maxAgeSeconds: 30 * 24 * 3600 }, cacheableResponse: { statuses: [200] } },
          },
        ],
        cleanupOutdatedCaches: true,
        // Push and notification-click handlers (closed-app notifications).
        importScripts: ['/push-sw.js'],
      },
    }),
  ],
  server: {
    // `pnpm dev:web` talks to `pnpm dev` (wrangler on :8787) for the API.
    proxy: { '/api': 'http://localhost:8787' },
  },
});
