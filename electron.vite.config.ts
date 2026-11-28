import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') }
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
          point: resolve(__dirname, 'src/renderer/point/index.html'),
          panel: resolve(__dirname, 'src/renderer/panel/index.html'),
          popup: resolve(__dirname, 'src/renderer/popup/index.html'),
          menu: resolve(__dirname, 'src/renderer/menu/index.html'),
          shield: resolve(__dirname, 'src/renderer/shield/index.html')
        }
      }
    }
  }
})
