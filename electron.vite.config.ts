import { resolve } from 'node:path'
import { build as esbuild } from 'esbuild'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'

/**
 * Мост панели на телефоне (src/renderer/web-bridge): обычный скрипт с постоянным именем, его
 * подключает сайт удалённого подключения. Rollup рендерера собирает модули с хэшем в имени,
 * поэтому мост собирает esbuild после сборки окон.
 */
function webBridge(): Plugin {
  return {
    name: 'deepe-web-bridge',
    apply: 'build',
    async closeBundle() {
      await esbuild({
        entryPoints: [resolve(__dirname, 'src/renderer/web-bridge/main.ts')],
        outfile: resolve(__dirname, 'out/renderer/web-bridge/bridge.js'),
        bundle: true,
        format: 'iife',
        target: 'es2020',
        minify: true,
        legalComments: 'none',
        logLevel: 'warning'
      })
    }
  }
}

export default defineConfig({
  main: {
    // pdfjs-dist и mammoth (текст из PDF и .docx во вложениях) стоят в devDependencies и собираются в бандл main:
    // в установщик попадает только нужный код, без 37 МБ пакета pdfjs-dist. Холст pdfjs для текста не нужен
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
        external: ['@napi-rs/canvas']
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          // песочница локальных плагинов: отдельный preload без API окон Deepe
          'plugin-runner': resolve(__dirname, 'src/preload/plugin-runner.ts')
        }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [webBridge()],
    base: './',
    build: {
      rollupOptions: {
        input: {
          chibi: resolve(__dirname, 'src/renderer/chibi/index.html'),
          panel: resolve(__dirname, 'src/renderer/panel/index.html'),
          popup: resolve(__dirname, 'src/renderer/popup/index.html'),
          mini: resolve(__dirname, 'src/renderer/mini/index.html'),
          menu: resolve(__dirname, 'src/renderer/menu/index.html'),
          shield: resolve(__dirname, 'src/renderer/shield/index.html'),
          'plugin-window': resolve(__dirname, 'src/renderer/plugin-window/index.html'),
          welcome: resolve(__dirname, 'src/renderer/welcome/index.html')
        }
      }
    }
  }
})
