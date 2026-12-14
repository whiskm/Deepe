import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface RuntimeState {
  chibiPos?: { x: number; y: number }
  /** приветствие с просьбой вставить ключ уже показывали (первый запуск) */
  keyGreeted?: boolean
  /** «Знакомство» пройдено или пропущено: мастер при запуске больше не открывается */
  onboarded?: boolean
  /** большое окно: float (окно у Дипи) или app (обычное окно приложения «На весь экран»); последний выбор */
  panelShell?: 'float' | 'app'
  /** окно приложения: обычные границы (без развёртывания) и развёрнуто ли оно */
  appBounds?: { x: number; y: number; width: number; height: number }
  appMaximized?: boolean
}

let state: RuntimeState = {}

function statePath(): string {
  return join(app.getPath('userData'), 'state.json')
}

export function loadState(): RuntimeState {
  try {
    if (existsSync(statePath())) state = JSON.parse(readFileSync(statePath(), 'utf8')) as RuntimeState
  } catch {
    state = {}
  }
  return state
}

export function saveState(patch: Partial<RuntimeState>): RuntimeState {
  state = { ...state, ...patch }
  try {
    mkdirSync(dirname(statePath()), { recursive: true })
    writeFileSync(statePath(), JSON.stringify(state, null, 2), 'utf8')
  } catch (err) {
    console.error('[state] cannot save', err)
  }
  return state
}

export function getState(): RuntimeState {
  return state
}
