import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { createDeepeApi, type ApiTransport } from '../shared/api-client'

/** Транспорт окон Deepe: IPC главного процесса. */
const transport: ApiTransport = {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  send: (channel, ...args) => ipcRenderer.send(channel, ...args),
  on: (channel, listener) => {
    ipcRenderer.on(channel, (_e, ...args) => listener(...(args as Parameters<typeof listener>)))
  },
  pathForFile: (file) => webUtils.getPathForFile(file)
}

contextBridge.exposeInMainWorld('deepe', createDeepeApi(transport))
