import { contextBridge, ipcRenderer } from 'electron'
import type { AppStatus, DeepeApi, PanelView, Presence, SettingsBundle } from '../shared/api'

const api: DeepeApi = {
  getSettings: () => ipcRenderer.invoke('settings:get') as Promise<SettingsBundle>,
  setSetting: (key, value) => ipcRenderer.invoke('settings:set', key, value) as Promise<SettingsBundle>,
  resetSettings: () => ipcRenderer.invoke('settings:reset') as Promise<SettingsBundle>,
  getStatus: () => ipcRenderer.invoke('app:status') as Promise<AppStatus>,
  onSettings: (cb) => {
    ipcRenderer.on('settings:changed', (_e, bundle: SettingsBundle) => cb(bundle))
  },
  onPresence: (cb) => {
    ipcRenderer.on('presence:changed', (_e, p: Presence) => cb(p))
  },
  onPanelView: (cb) => {
    ipcRenderer.on('panel:view', (_e, view: PanelView) => cb(view))
  },
  onMenuStatus: (cb) => {
    ipcRenderer.on('menu:status', (_e, s: { presence: Presence; hiddenDot: boolean; working: boolean }) => cb(s))
  },
  onCursor: (cb) => {
    ipcRenderer.on('cursor', (_e, p: { dx: number; dy: number; dist: number }) => cb(p))
  },
  onMode: (cb) => {
    ipcRenderer.on('mode', (_e, m: 'awake' | 'sleep' | 'wake' | 'working') => cb(m))
  },
  onHiddenDot: (cb) => {
    ipcRenderer.on('hidden', (_e, hidden: boolean) => cb(hidden))
  },
  activity: () => ipcRenderer.send('presence:activity'),
  wake: () => ipcRenderer.send('presence:wake'),
  sleep: () => ipcRenderer.send('presence:sleep'),
  hideDot: () => ipcRenderer.send('presence:hideDot'),
  showDot: () => ipcRenderer.send('presence:showDot'),
  openPanel: (view?: PanelView) => ipcRenderer.send('panel:open', view ?? 'chat'),
  closePanel: () => ipcRenderer.send('panel:close'),
  dragStart: (offsetX, offsetY) => ipcRenderer.send('window:dragStart', offsetX, offsetY),
  dragEnd: () => ipcRenderer.send('window:dragEnd'),
  chibiClick: () => ipcRenderer.send('chibi:click'),
  quit: () => ipcRenderer.send('app:quit'),
  pointLeft: () => ipcRenderer.send('point:left'),
  pointRight: () => ipcRenderer.send('point:right'),
  menuAction: (action) => ipcRenderer.send('menu:action', action),
  openExternal: (url) => {
    void url
  },
  setWorking: (value) => ipcRenderer.send('app:working', value),
  setInteractive: (value) => ipcRenderer.send('chibi:interactive', value)
}

contextBridge.exposeInMainWorld('deepe', api)
