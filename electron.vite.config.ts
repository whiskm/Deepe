import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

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
    base: './',
    build: {
      rollupOptions: {
        input: {
          chibi: resolve(__dirname, 'src/renderer/chibi/index.html'),
          panel: resolve(__dirname, 'src/renderer/panel/index.html'),
          popup: resolve(__dirname, 'src/renderer/popup/index.html'),
          menu: resolve(__dirname, 'src/renderer/menu/index.html'),
          shield: resolve(__dirname, 'src/renderer/shield/index.html'),
          'plugin-window': resolve(__dirname, 'src/renderer/plugin-window/index.html')
        }
      }
    }
  }
})
