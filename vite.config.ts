import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';
import {pixerLiveBridgePlugin} from './scripts/pixer-live-bridge-plugin.ts';

export default defineConfig(() => {
  return {
    base: './',
    build: {
      target: 'es2022',
      outDir: 'dist',
      sourcemap: false,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: 'vendor-capacitor', test: /node_modules\/@capacitor/ },
              { name: 'vendor-utils', test: /node_modules\/(fflate|maxrects-packer)/ },
              { name: 'cartridges-hd2d', test: /src\/game\/(obsidianCitadel|emeraldRuins|sunbreezeHamlet)\// },
              { name: 'cartridges', test: /src\/game\// },
              { name: 'sprite-atelier', test: /src\/ui\/SpriteAtelier[A-Za-z]*/ },
              { name: 'model-atelier', test: /src\/ui\/ModelAtelier[A-Za-z]*/ },
              { name: 'external-import', test: /src\/ui\/(ExternalImportModalView|InteropWorkerClient|PixelForgeImportTab)/ },
              { name: 'event-graph', test: /src\/ui\/EventGraphEditorView/ },
              { name: 'cloud-publish', test: /src\/ui\/CloudPublishModalView/ },
              { name: 'audio-bank', test: /src\/ui\/EcsWorkbenchAudioBankPanel/ },
              { name: 'asset-spec', test: /src\/ui\/EcsWorkbenchAssetSpecPanel/ },
              {
                name: 'ecs-workbench',
                test: /src\/ui\/(EcsWorkbench[A-Za-z]*|EcsWorldRulesInspectorPanel|EcsMapDesignerPanel)/,
              },
              {
                name: 'legacy-v1-sim',
                test: /src\/core\/(editor\/|sim\/(CardDeckEngine|FighterFrameEngine|GenreControllers|DataCartridgeRuntime|DataRuntime[A-Za-z]*))/,
              },
              {
                name: 'core-spatial-3d',
                test: /src\/core\/(ecs\/EcsVoxelVolume|ecs\/EcsModel3D|interop\/GlbImporter|interop\/BbmodelImporter)/,
              },
              { name: 'core-ecs-interop', test: /src\/core\/(ecs|interop|ai)\// },
            ],
          },
        },
      },
    },
    plugins: [
      pixerLiveBridgePlugin(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'favicon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: './',
          name: 'Pixel Atelier — 可愛工房風 GPU 幻想主機',
          short_name: 'PixelAtelier',
          description: '從零打造的可愛工房風幻想主機與 WebGPU / WebGL2 Sprite Batch 遊戲引擎。',
          theme_color: '#f5efe6',
          background_color: '#f5efe6',
          display: 'standalone',
          start_url: './',
          scope: './',
          icons: [
            {
              src: './pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: './pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: './pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    preview: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
    },
  };
});
