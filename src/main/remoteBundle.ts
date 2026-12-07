/**
 * Файлы панели для телефона (`host.remote.bundle`): `panel/index.html`, скрипты и стили, которые она
 * загружает, и мост `web-bridge/bridge.js`. Спрайты Дипи не входят. Версия меняется вместе с
 * содержимым файлов, поэтому телефон держит в кэше ровно ту панель, что на ПК.
 * Модуль без Electron: его проверяют тесты (scripts/check-routes.cjs).
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join, normalize, posix, sep } from 'node:path'

export interface PanelBundle {
  version: string
  /** папка out/renderer: пути в files считаются от неё */
  root: string
  /** пути через «/» */
  files: string[]
}

const ENTRY = 'panel/index.html'
const BRIDGE = 'web-bridge/bridge.js'
const MAX_FILES = 200

/** Относительные адреса файлов, на которые ссылается HTML, JS или CSS. */
export function fileRefs(text: string, kind: 'html' | 'js' | 'css'): string[] {
  const out = new Set<string>()
  const add = (ref: string): void => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(ref)) return
    out.add(ref.split(/[?#]/)[0])
  }
  if (kind === 'html') {
    for (const m of text.matchAll(/\s(?:src|href)="([^"]+)"/g)) add(m[1])
  } else if (kind === 'js') {
    // сборка vite: import{…}from"./ui-X.js" и import("./x.js")
    for (const m of text.matchAll(/["'](\.\.?\/[^"'\s]+\.(?:js|css))["']/g)) add(m[1])
  } else {
    for (const m of text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) add(m[2])
  }
  return [...out]
}

function kindOf(path: string): 'html' | 'js' | 'css' | null {
  if (path.endsWith('.html')) return 'html'
  if (path.endsWith('.js')) return 'js'
  if (path.endsWith('.css')) return 'css'
  return null
}

/** Файлы панели и мост, начиная с panel/index.html. Файл вне root не попадает в список. */
export async function panelBundle(root: string): Promise<PanelBundle> {
  const base = normalize(root + sep)
  const seen = new Set<string>()
  const queue = [ENTRY]
  const hash = createHash('sha256')
  while (queue.length > 0 && seen.size < MAX_FILES) {
    const rel = queue.shift() as string
    if (seen.has(rel)) continue
    const file = normalize(join(base, rel))
    if (!file.startsWith(base)) continue
    let data: Buffer
    try {
      data = await fs.readFile(file)
    } catch {
      if (rel === ENTRY) throw new Error('Панель не собрана: нет panel/index.html')
      continue
    }
    seen.add(rel)
    hash.update(rel).update('\0').update(data)
    const kind = kindOf(rel)
    if (!kind) continue
    for (const ref of fileRefs(data.toString('utf8'), kind)) {
      queue.push(posix.normalize(posix.join(posix.dirname(rel), ref)))
    }
  }
  try {
    const bridge = await fs.readFile(join(base, BRIDGE))
    seen.add(BRIDGE)
    hash.update(BRIDGE).update('\0').update(bridge)
  } catch {
    // мост собирается с этапа 1; без него телефон панель не откроет, но список остальных файлов верен
  }
  return { version: hash.digest('hex').slice(0, 16), root: normalize(root), files: [...seen].sort() }
}
