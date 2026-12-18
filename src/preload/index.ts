import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { createDeepeApi, type ApiTransport } from '../shared/api-client'

/** Транспорт окон Deepe: IPC главного процесса. */
const transport: ApiTransport = {
  invoke: (channel, ...args) => {
    // Ограничиваем размер до копирования WAV через IPC. Заголовок проверяет main.
    if (channel === 'voice:transcribe' && (!(args[0] instanceof ArrayBuffer) || args[0].byteLength > 44 + 32000 * 300)) {
      return Promise.reject(new Error('Неверный размер записи'))
    }
    if (channel === 'voice:test' && (!(args[0] instanceof ArrayBuffer) || args[0].byteLength > 44 + 32000 * 60)) {
      return Promise.reject(new Error('Неверный размер записи'))
    }
    return ipcRenderer.invoke(channel, ...args)
  },
  send: (channel, ...args) => ipcRenderer.send(channel, ...args),
  on: (channel, listener) => {
    ipcRenderer.on(channel, (_e, ...args) => listener(...(args as Parameters<typeof listener>)))
  },
  pathForFile: (file) => webUtils.getPathForFile(file)
}

contextBridge.exposeInMainWorld('deepe', createDeepeApi(transport))
