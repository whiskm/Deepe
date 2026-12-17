import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import type { ChangesState } from '../shared/api'
import { plural } from '../shared/plural'

/**
 * Точки отката: прежние версии файлов, которые Дипи меняет инструментами (write_file, edit_file,
 * file_manage, archive, convert).
 *
 * Одна точка на одно сообщение пользователя: первая правка хода создаёт её, следующие правки того же
 * хода дописывают туда же. Для каждого пути хранится состояние до первой правки в этом ходе: копия
 * файла, копия папки, «файла не было» или «переименован в …». Откат точки возвращает её файлы и файлы
 * всех более поздних точек этого чата (новые сначала), а перед этим сохраняет текущее состояние
 * точкой «до отката»: откат можно отменить.
 *
 * Перед откатом каждый путь сверяется с видом, который оставила последняя правка Дипи (after: размер
 * и SHA-256 файла, у папки то же для каждого файла внутри; снимается после каждого вызова инструмента). Файл поменяли вручную или его вид
 * после правки неизвестен: откат останавливается целиком до первой записи и называет файл.
 *
 * Хранение: userData/checkpoints/<id чата>/index.json и копии файлов рядом. Пределы: файл до 25 МБ,
 * папка до 100 МБ, 40 последних точек и 1 ГБ копий на чат. Удаление чата удаляет его точки.
 */

/** Состояние пути до правки. */
export type Before =
  | { kind: 'file'; blob: string; size: number; mtime: number }
  | { kind: 'tree'; blob: string; size: number }
  | { kind: 'absent' }
  /** слишком большой файл или папка: откатить нельзя, но правка в списке есть */
  | { kind: 'big'; size: number }
  /** путь переименован или перемещён в to */
  | { kind: 'moved'; to: string }

/** Один путь без содержимого папки: файл с хешем, ссылка, папка, «нет». */
export type Leaf =
  | { kind: 'file'; size: number; sha256: string }
  | { kind: 'absent' }
  | { kind: 'dir' }
  | { kind: 'link'; target: string }
  | { kind: 'other' }

/**
 * Вид пути после правки Дипи. У папки entries: все вложенные пути (rel от папки) с их видом;
 * нет entries: папка больше LIMITS.treeFiles или LIMITS.tree, её содержимое не сверить.
 */
export type After =
  | Exclude<Leaf, { kind: 'dir' }>
  | { kind: 'dir'; entries?: Array<{ rel: string; state: Leaf }> }

export interface Change {
  path: string
  before: Before
  /**
   * Вид путей этой правки (path, у перемещения ещё before.to) после последнего вызова инструмента,
   * который их менял. Нет поля: правка ещё идёт или вид не сохранён (точки старых версий).
   */
  after?: Array<{ path: string; state: After }>
}

export interface Checkpoint {
  id: string
  /** время сообщения пользователя, к которому относится точка (у точки «до отката»: время отката) */
  turn: number
  /** начало сообщения пользователя или «до отката …» */
  label: string
  createdAt: number
  changes: Change[]
  /** когда точку откатили (её файлы возвращены) */
  restoredAt?: number
  /** id точки «до отката», созданной этим откатом: ею правки возвращаются */
  restoredBy?: string
  /**
   * У точки «до отката», созданной возвратом правок: какие откаченные точки тот возврат вернул и
   * какой точкой. Откат этой точки снова помечает их откаченными, пометки совпадают с файлами.
   */
  reopened?: Array<{ id: string; by: string }>
  /** точка «до отката»: id точки, откат которой она отменяет */
  undoOf?: string
}

export interface RestoreReport {
  ok: boolean
  /** пути, возвращённые к прежнему виду */
  restored: string[]
  /** что не удалось вернуть и почему */
  failed: Array<{ path: string; why: string }>
  /** id точки «до отката»: откат отката */
  undoId?: string
  error?: string
}

export const LIMITS = {
  file: 25 * 1024 * 1024,
  tree: 100 * 1024 * 1024,
  treeFiles: 2000,
  points: 40,
  bytes: 1024 * 1024 * 1024
}

let rootOverride: string | null = null

/** Для тестов: своя папка вместо userData/checkpoints. */
export function setCheckpointsRoot(dir: string | null): void {
  rootOverride = dir
  cache.clear()
}

function root(): string {
  return rootOverride ?? join(app.getPath('userData'), 'checkpoints')
}

function safeId(id: string): string {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, '') || 'chat'
}

function sessionDir(sessionId: string): string {
  return join(root(), safeId(sessionId))
}

/* ------------------------------ индекс ------------------------------ */

const cache = new Map<string, Checkpoint[]>()
const flushTimers = new Map<string, NodeJS.Timeout>()

function load(sessionId: string): Checkpoint[] {
  const hit = cache.get(sessionId)
  if (hit) return hit
  let list: Checkpoint[] = []
  try {
    const file = join(sessionDir(sessionId), 'index.json')
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
      if (Array.isArray(parsed)) list = parsed as Checkpoint[]
    }
  } catch (err) {
    console.error('[checkpoints] bad index', err)
  }
  cache.set(sessionId, list)
  return list
}

function writeNow(sessionId: string): void {
  const timer = flushTimers.get(sessionId)
  if (timer) clearTimeout(timer)
  flushTimers.delete(sessionId)
  const list = cache.get(sessionId)
  if (!list) return
  try {
    const dir = sessionDir(sessionId)
    mkdirSync(dir, { recursive: true })
    const tmp = join(dir, 'index.json.tmp')
    writeFileSync(tmp, JSON.stringify(list), 'utf8')
    renameSync(tmp, join(dir, 'index.json'))
  } catch (err) {
    console.error('[checkpoints] cannot write index', err)
  }
}

/** Распаковка тысяч файлов пишет индекс один раз, а не на каждый файл. */
function save(sessionId: string): void {
  if (flushTimers.has(sessionId)) return
  flushTimers.set(sessionId, setTimeout(() => writeNow(sessionId), 300))
}

/** Записать все отложенные индексы (выход из приложения, тесты). */
export function flushCheckpoints(): void {
  for (const id of [...flushTimers.keys()]) writeNow(id)
}

/* ------------------------------ ход ------------------------------ */

const turns = new Map<string, { ts: number; label: string }>()

/** Начало хода: правки до следующего сообщения пользователя попадут в одну точку. */
export function openTurn(sessionId: string, ts: number, text: string): void {
  const label = text.replace(/\s+/g, ' ').trim().slice(0, 80) || 'сообщение без текста'
  turns.set(sessionId, { ts, label })
}

function currentPoint(sessionId: string): Checkpoint {
  const list = load(sessionId)
  const turn = turns.get(sessionId) ?? { ts: Date.now(), label: 'правки вне сообщения' }
  turns.set(sessionId, turn)
  // точку хода уже откатили (undo посреди хода): новые правки идут в новую точку того же хода
  let point = [...list].reverse().find((p) => p.turn === turn.ts && !p.undoOf)
  if (point?.restoredAt) point = undefined
  if (!point) {
    const id = list.some((p) => p.id === String(turn.ts)) ? `${turn.ts}b${Date.now()}` : String(turn.ts)
    point = { id, turn: turn.ts, label: turn.label, createdAt: Date.now(), changes: [] }
    list.push(point)
    void prune(sessionId)
  }
  return point
}

/* ------------------------------ запись ------------------------------ */

async function blobPath(sessionId: string): Promise<{ name: string; path: string }> {
  const dir = join(sessionDir(sessionId), 'blobs')
  await fs.mkdir(dir, { recursive: true })
  const name = randomBytes(8).toString('hex')
  return { name, path: join(dir, name) }
}

async function treeSize(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0
  let files = 0
  const walk = async (d: string): Promise<void> => {
    for (const entry of await fs.readdir(d, { withFileTypes: true })) {
      if (files > LIMITS.treeFiles || bytes > LIMITS.tree) return
      const abs = join(d, entry.name)
      if (entry.isDirectory()) await walk(abs)
      else if (entry.isFile()) {
        files += 1
        bytes += (await fs.stat(abs)).size
      }
    }
  }
  await walk(dir)
  return { bytes, files }
}

/** Отказ в доступе и ошибки диска не означают, что файла нет. */
async function statIfPresent(path: string): Promise<import('node:fs').Stats | null> {
  try {
    return await fs.lstat(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    return null
  }
}

/** Снимок пути как он есть сейчас. */
async function capture(sessionId: string, path: string): Promise<Before> {
  const stat = await statIfPresent(path)
  if (!stat) return { kind: 'absent' }
  if (stat.isDirectory()) {
    const size = await treeSize(path)
    if (size.bytes > LIMITS.tree || size.files > LIMITS.treeFiles) return { kind: 'big', size: size.bytes }
    const blob = await blobPath(sessionId)
    await fs.cp(path, blob.path, { recursive: true, preserveTimestamps: true })
    return { kind: 'tree', blob: blob.name, size: size.bytes }
  }
  if (stat.size > LIMITS.file) return { kind: 'big', size: stat.size }
  const blob = await blobPath(sessionId)
  await fs.copyFile(path, blob.path)
  return { kind: 'file', blob: blob.name, size: stat.size, mtime: stat.mtimeMs }
}

/** Какой путь уже записан в точке: повторные правки того же файла в одном ходе копию не делают. */
function recorded(point: Checkpoint, path: string): boolean {
  const key = norm(path)
  return point.changes.some((c) => norm(c.path) === key)
}

function norm(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

const queues = new Map<string, Promise<unknown>>()

/** Правки одного чата записываются по очереди: две правки одного файла не делают двух копий. */
function serial<T>(sessionId: string, job: () => Promise<T>): Promise<T> {
  const prev = queues.get(sessionId) ?? Promise.resolve()
  const next = prev.then(job, job)
  queues.set(sessionId, next.catch(() => undefined))
  return next
}

/**
 * Перед записью, перезаписью или удалением пути: запомнить, каким он был. sessionId не задан
 * (инструмент вне чата): ничего не делает. Ответ: предупреждение для модели, если откатить нельзя.
 */
export async function beforeChange(sessionId: string | undefined, path: string): Promise<string> {
  if (!sessionId) return ''
  return serial(sessionId, async () => {
    const point = currentPoint(sessionId)
    markPending(point, [path])
    if (recorded(point, path)) return ''
    const before = await capture(sessionId, path)
    point.changes.push({ path, before })
    save(sessionId)
    return before.kind === 'big' ? `Прежнюю версию ${path} не сохранить для отката: ${Math.round(before.size / 1024 / 1024)} МБ.` : ''
  })
}

/** Перед переименованием или перемещением from → to. Если to уже есть, его копию делает beforeChange(to). */
export async function beforeMove(sessionId: string | undefined, from: string, to: string): Promise<void> {
  if (!sessionId) return
  await serial(sessionId, async () => {
    const point = currentPoint(sessionId)
    markPending(point, [from, to])
    if (recorded(point, from)) {
      // путь уже меняли в этом ходе: перемещение откатится через копию, новое место удалится
      if (!recorded(point, to)) point.changes.push({ path: to, before: { kind: 'absent' } })
    } else {
      point.changes.push({ path: from, before: { kind: 'moved', to } })
    }
    save(sessionId)
  })
}

/* ------------------------------ вид после правки ------------------------------ */

function watched(change: Change): string[] {
  return change.before.kind === 'moved' ? [change.path, change.before.to] : [change.path]
}

/** Путь снова меняется: прежний вид после правки устарел, его снимет следующий sealChanges. */
function markPending(point: Checkpoint, paths: string[]): void {
  const keys = new Set(paths.map(norm))
  for (const c of point.changes) if (watched(c).some((p) => keys.has(norm(p)))) delete c.after
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** Вид одного пути: у папки только «папка», содержимое снимает manifest. */
async function leafOf(path: string): Promise<Leaf> {
  const st = await statIfPresent(path)
  if (!st) return { kind: 'absent' }
  if (st.isSymbolicLink()) return { kind: 'link', target: await fs.readlink(path) }
  if (st.isDirectory()) return { kind: 'dir' }
  if (st.isFile()) return { kind: 'file', size: st.size, sha256: await sha256(path) }
  return { kind: 'other' }
}

/** Все пути внутри папки (без перехода по ссылкам). Больше пределов копии папки: undefined. */
async function manifest(dir: string): Promise<Array<{ rel: string; state: Leaf }> | undefined> {
  const out: Array<{ rel: string; state: Leaf }> = []
  let files = 0
  let bytes = 0
  const walk = async (abs: string, rel: string): Promise<boolean> => {
    for (const entry of await fs.readdir(abs, { withFileTypes: true })) {
      const childAbs = join(abs, entry.name)
      const childRel = rel ? join(rel, entry.name) : entry.name
      const state = await leafOf(childAbs)
      if (state.kind === 'file') {
        files += 1
        bytes += state.size
        if (files > LIMITS.treeFiles || bytes > LIMITS.tree) return false
      }
      out.push({ rel: childRel, state })
      if (state.kind === 'dir' && !(await walk(childAbs, childRel))) return false
    }
    return true
  }
  return (await walk(dir, '')) ? out : undefined
}

async function stateOf(path: string): Promise<After> {
  const leaf = await leafOf(path)
  if (leaf.kind !== 'dir') return leaf
  return { kind: 'dir', entries: await manifest(path) }
}

function sameLeaf(a: Leaf, b: Leaf): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'file' && b.kind === 'file') return a.size === b.size && a.sha256 === b.sha256
  if (a.kind === 'link' && b.kind === 'link') return a.target === b.target
  return true
}

async function seal(change: Change): Promise<void> {
  const after: Array<{ path: string; state: After }> = []
  try {
    for (const path of watched(change)) after.push({ path, state: await stateOf(path) })
    change.after = after
  } catch (err) {
    // Пустой список означает неизвестный вид. Следующий вызов без правки не должен
    // принять за результат Дипи то, что пользователь успел поменять после сбоя.
    change.after = []
    console.error('[checkpoints] cannot snapshot', change.path, err)
  }
}

/**
 * После вызова инструмента: запомнить вид путей текущей точки, которые он поменял. Правки прошлых
 * ходов не трогает: их вид снят их инструментами, ручные правки после хода сюда не попадут.
 */
export async function sealChanges(sessionId: string | undefined): Promise<void> {
  if (!sessionId) return
  const turn = turns.get(sessionId)
  if (!turn) return
  await serial(sessionId, async () => {
    const point = [...load(sessionId)].reverse().find((p) => p.turn === turn.ts && !p.undoOf && !p.restoredAt)
    const pending = point?.changes.filter((c) => !c.after) ?? []
    if (pending.length === 0) return
    for (const c of pending) await seal(c)
    save(sessionId)
  })
}

/**
 * Сверка до отката: каждый путь, который откат перезапишет, должен быть в том виде, в каком его
 * оставила последняя правка Дипи среди откатываемых точек. Ответ: первая проблема или null.
 */
async function checkUntouched(points: Checkpoint[]): Promise<{ path: string; why: string } | null> {
  // плоский список: каждый путь и каждый файл внутри папок; поздняя правка пути заменяет его вид,
  // а у папки и всё, что в ней было записано раньше
  const flat = new Map<string, { path: string; leaf: Leaf | null; why?: string }>()
  /** папки, полный список которых известен: лишний файл в них тоже расхождение */
  const listed = new Map<string, string>()
  const put = (path: string, state: After | null): void => {
    const key = norm(path)
    const inside = key.endsWith(sep) ? key : key + sep
    for (const k of [...flat.keys()]) if (k.startsWith(inside)) flat.delete(k)
    for (const k of [...listed.keys()]) if (k === key || k.startsWith(inside)) listed.delete(k)
    if (!state) {
      flat.set(key, { path, leaf: null, why: 'неизвестно, каким его оставила Дипи' })
      return
    }
    if (state.kind !== 'dir') {
      flat.set(key, { path, leaf: state })
      return
    }
    if (!state.entries) {
      flat.set(key, { path, leaf: null, why: `папка больше ${LIMITS.treeFiles} файлов или ${LIMITS.tree / 1024 / 1024} МБ, её содержимое не сверить` })
      return
    }
    flat.set(key, { path, leaf: { kind: 'dir' } })
    listed.set(key, path)
    for (const e of state.entries) flat.set(norm(join(path, e.rel)), { path: join(path, e.rel), leaf: e.state })
  }
  for (const p of points) {
    for (const c of p.changes) {
      for (const path of watched(c)) put(path, c.after?.find((a) => norm(a.path) === norm(path))?.state ?? null)
    }
  }
  for (const { path, leaf, why } of flat.values()) {
    if (!leaf) return { path, why: why ?? 'неизвестно, каким его оставила Дипи' }
    try {
      if (!sameLeaf(leaf, await leafOf(path))) return { path, why: 'изменён после правки Дипи' }
    } catch {
      return { path, why: 'не удалось проверить перед откатом' }
    }
  }
  for (const dir of listed.values()) {
    let now
    try {
      now = await manifest(dir)
    } catch {
      return { path: dir, why: 'не удалось проверить перед откатом' }
    }
    if (!now) return { path: dir, why: 'в папке появились файлы после правки Дипи, их больше пределов сверки' }
    const extra = now.find((e) => !flat.has(norm(join(dir, e.rel))))
    if (extra) return { path: join(dir, extra.rel), why: 'появился после правки Дипи' }
  }
  return null
}

/* ------------------------------ просмотр ------------------------------ */

export interface CheckpointBrief {
  id: string
  turn: number
  label: string
  createdAt: number
  files: number
  restoredAt?: number
  undoOf?: string
}

export function listCheckpoints(sessionId: string): CheckpointBrief[] {
  return load(sessionId).map((p) => ({
    id: p.id,
    turn: p.turn,
    label: p.label,
    createdAt: p.createdAt,
    files: p.changes.length,
    restoredAt: p.restoredAt,
    undoOf: p.undoOf
  }))
}

/** Точка хода (по времени сообщения пользователя), если в нём менялись файлы. */
export function turnCheckpoint(sessionId: string, turn: number): CheckpointBrief | null {
  const p = [...load(sessionId)].reverse().find((x) => x.turn === turn && !x.undoOf && x.changes.length > 0)
  return p ? { id: p.id, turn: p.turn, label: p.label, createdAt: p.createdAt, files: p.changes.length, restoredAt: p.restoredAt } : null
}

/** Точка текущего хода: сколько файлов изменено (для пометки под ответом). */
export function currentTurnChanges(sessionId: string): { checkpoint: string; files: number } | null {
  const turn = turns.get(sessionId)
  if (!turn) return null
  const p = turnCheckpoint(sessionId, turn.ts)
  return p ? { checkpoint: p.id, files: p.files } : null
}

function whenText(ts: number): string {
  return new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

function beforeText(before: Before): string {
  switch (before.kind) {
    case 'file':
      return 'изменён'
    case 'tree':
      return 'папка изменена или удалена'
    case 'absent':
      return 'создан'
    case 'big':
      return 'изменён, без копии (большой)'
    case 'moved':
      return `перемещён в ${before.to}`
  }
}

/** Текст для инструмента undo: точки чата, новые сверху, с путями. */
export function checkpointsText(sessionId: string, limit = 10): string {
  const list = load(sessionId).filter((p) => p.changes.length > 0)
  if (list.length === 0) return 'В этом чате Дипи ещё не меняла файлы: откатывать нечего.'
  const rows = list.slice(-limit).reverse().map((p) => {
    const state = p.restoredAt ? ` · откачена ${whenText(p.restoredAt)}` : ''
    const kind = p.undoOf ? 'до отката' : `«${p.label}»`
    const files = p.changes.slice(0, 8).map((c) => `  ${c.path} (${beforeText(c.before)})`).join('\n')
    const more = p.changes.length > 8 ? `\n  … и ещё ${p.changes.length - 8}` : ''
    return `${p.id} · ${whenText(p.createdAt)} · ${kind} · ${plural(p.changes.length, 'файл', 'файла', 'файлов')}${state}\n${files}${more}`
  })
  return `Точки отката (новые сверху). Откат точки возвращает и все более поздние.\n\n${rows.join('\n\n')}`
}

/* ------------------------------ откат ------------------------------ */

async function removePath(path: string): Promise<void> {
  await fs.rm(path, { recursive: true, force: true })
}

async function applyBefore(sessionId: string, change: Change): Promise<string | null> {
  const { path, before } = change
  const blobs = join(sessionDir(sessionId), 'blobs')
  switch (before.kind) {
    case 'file': {
      await fs.mkdir(dirname(path), { recursive: true })
      const st = await fs.lstat(path).catch(() => null)
      if (st?.isDirectory()) await removePath(path)
      await fs.copyFile(join(blobs, before.blob), path)
      const mtime = new Date(before.mtime)
      await fs.utimes(path, new Date(), mtime).catch(() => undefined)
      return null
    }
    case 'tree':
      await removePath(path)
      await fs.mkdir(dirname(path), { recursive: true })
      await fs.cp(join(blobs, before.blob), path, { recursive: true, preserveTimestamps: true })
      return null
    case 'absent':
      await removePath(path)
      return null
    case 'big':
      return `прежней копии нет: было ${Math.round(before.size / 1024 / 1024)} МБ`
    case 'moved': {
      const there = await fs.lstat(before.to, { bigint: true }).catch(() => null)
      if (!there) return `нет на новом месте ${before.to}`
      const old = await fs.lstat(path, { bigint: true }).catch(() => null)
      if (old && (norm(before.to) !== norm(path) || old.dev !== there.dev || old.ino !== there.ino)) {
        return 'на старом месте уже есть файл с этим именем'
      }
      await fs.mkdir(dirname(path), { recursive: true })
      await fs.rename(before.to, path)
      return null
    }
  }
}

/**
 * Откатить точку id и все более поздние точки чата (кроме уже откаченных). Перед откатом текущее
 * состояние путей сохраняется точкой «до отката»: её откат возвращает правки обратно.
 */
export async function restoreCheckpoint(sessionId: string, id: string): Promise<RestoreReport> {
  return serial(sessionId, async () => {
    writeNow(sessionId)
    const list = load(sessionId)
    const index = list.findIndex((p) => p.id === id)
    if (index < 0) return { ok: false, restored: [], failed: [], error: `Нет точки отката ${id}. Список: undo list.` }
    const target = list[index]
    if (target.restoredAt) return { ok: false, restored: [], failed: [], error: 'Эта точка уже откачена.' }
    // точки «до отката» после цели тоже идут в ход: перемотка по порядку отменяет и откаты между ними
    const points = list.slice(index).filter((p) => !p.restoredAt && p.changes.length > 0)
    if (points.length === 0) return { ok: false, restored: [], failed: [], error: 'В этой точке нет правок.' }
    // ручная правка после Дипи или неизвестный вид: откат не пишет ни одного файла
    const conflict = await checkUntouched(points)
    if (conflict) {
      return {
        ok: false,
        restored: [],
        failed: [conflict],
        error: `Откат остановлен, файлы не тронуты: ${conflict.path} ${conflict.why}.`
      }
    }
    // точка «до отката»: текущее состояние каждого пути, который сейчас поменяется
    const undo: Checkpoint = { id: `u${Date.now()}`, turn: Date.now(), label: `до отката «${target.label}»`, createdAt: Date.now(), changes: [], undoOf: target.id }
    const seen = new Set<string>()
    for (const p of points) {
      for (const c of p.changes) {
        // Windows считает оба написания одним путём. Копия содержимого не
        // восстановит регистр имени при возврате, сохраняем обратный rename.
        if (c.before.kind === 'moved' && norm(c.path) === norm(c.before.to)) {
          if (!seen.has(norm(c.path))) {
            seen.add(norm(c.path))
            undo.changes.push({ path: c.before.to, before: { kind: 'moved', to: c.path } })
          }
          continue
        }
        for (const path of c.before.kind === 'moved' ? [c.path, c.before.to] : [c.path]) {
          if (seen.has(norm(path))) continue
          seen.add(norm(path))
          undo.changes.push({ path, before: await capture(sessionId, path) })
        }
      }
    }
    const restored: string[] = []
    const failed: Array<{ path: string; why: string }> = []
    for (const p of [...points].reverse()) {
      for (const c of [...p.changes].reverse()) {
        try {
          const why = await applyBefore(sessionId, c)
          if (why) failed.push({ path: c.path, why })
          else if (!restored.includes(c.path)) restored.push(c.path)
        } catch (err) {
          failed.push({ path: c.path, why: err instanceof Error ? err.message : String(err) })
        }
      }
      p.restoredAt = Date.now()
      p.restoredBy = undo.id
    }
    // вид после отката: точку «до отката» потом сверяют с ним
    for (const c of undo.changes) await seal(c)
    // откат точки «до отката» отменяет тот откат: его точки снова не откачены, а точки, которые
    // тот откат сам вернул (он был возвратом), снова откачены
    if (target.undoOf) {
      const reopened: Array<{ id: string; by: string }> = []
      for (const p of list) {
        if (p.restoredBy !== target.id) continue
        delete p.restoredAt
        delete p.restoredBy
        reopened.push({ id: p.id, by: target.id })
      }
      for (const back of target.reopened ?? []) {
        const p = list.find((x) => x.id === back.id)
        if (!p || p.restoredAt) continue
        p.restoredAt = Date.now()
        p.restoredBy = back.by
      }
      if (reopened.length > 0) undo.reopened = reopened
    }
    list.push(undo)
    writeNow(sessionId)
    void prune(sessionId)
    for (const cb of restoreListeners) cb(sessionId)
    return { ok: failed.length === 0, restored, failed, undoId: undo.id }
  })
}

const restoreListeners: Array<(sessionId: string) => void> = []

/** Откат прошёл (кнопкой в ленте или инструментом undo): окна обновляют пометки под ответами. */
export function onCheckpointsRestored(cb: (sessionId: string) => void): void {
  restoreListeners.push(cb)
}

/**
 * Состояние каждой точки чата для пометок под ответами. later: сколько более поздних неоткаченных
 * точек откатится вместе с этой. undoId: точка «до отката», которой можно вернуть правки.
 */
export function changesStates(sessionId: string): Record<string, ChangesState> {
  const list = load(sessionId)
  const out: Record<string, ChangesState> = {}
  list.forEach((p, i) => {
    // точки «до отката» откатываются вместе, но это не ответы Дипи: в счёт не идут
    const later = list.slice(i + 1).filter((x) => !x.restoredAt && !x.undoOf && x.changes.length > 0).length
    const undo = p.restoredBy ? list.find((x) => x.id === p.restoredBy && !x.restoredAt) : undefined
    out[p.id] = { restored: Boolean(p.restoredAt), later, ...(undo ? { undoId: undo.id } : {}) }
  })
  return out
}

/** Отчёт об откате для модели и ленты. */
export function restoreText(r: RestoreReport): string {
  if (r.error) return r.error
  const lines = [`Откачено: ${plural(r.restored.length, 'путь', 'пути', 'путей')}.`]
  if (r.restored.length > 0) lines.push(r.restored.slice(0, 20).map((p) => `- ${p}`).join('\n') + (r.restored.length > 20 ? `\n… и ещё ${r.restored.length - 20}` : ''))
  if (r.failed.length > 0) lines.push(`Не удалось (${r.failed.length}):\n${r.failed.slice(0, 20).map((f) => `- ${f.path}: ${f.why}`).join('\n')}`)
  if (r.undoId) lines.push(`Вернуть как было до отката: undo restore id=${r.undoId}.`)
  return lines.join('\n')
}

/* ------------------------------ уборка ------------------------------ */

function blobsOf(p: Checkpoint): string[] {
  return p.changes.flatMap((c) => (c.before.kind === 'file' || c.before.kind === 'tree' ? [c.before.blob] : []))
}

function bytesOf(p: Checkpoint): number {
  return p.changes.reduce((s, c) => s + (c.before.kind === 'file' || c.before.kind === 'tree' ? c.before.size : 0), 0)
}

/** Старые точки сверх предела удаляются вместе с копиями. Текущая точка хода не удаляется. */
async function prune(sessionId: string): Promise<void> {
  const list = load(sessionId)
  const current = turns.get(sessionId)
  const drop: Checkpoint[] = []
  let total = list.reduce((s, p) => s + bytesOf(p), 0)
  while (list.length - drop.length > LIMITS.points || total > LIMITS.bytes) {
    const victim = list.find((p) => !drop.includes(p) && p.turn !== current?.ts)
    if (!victim) break
    drop.push(victim)
    total -= bytesOf(victim)
  }
  if (drop.length === 0) return
  const keep = list.filter((p) => !drop.includes(p))
  cache.set(sessionId, keep)
  save(sessionId)
  const blobs = join(sessionDir(sessionId), 'blobs')
  for (const name of drop.flatMap(blobsOf)) await removePath(join(blobs, name)).catch(() => undefined)
}

export async function removeCheckpoints(sessionId: string): Promise<void> {
  const timer = flushTimers.get(sessionId)
  if (timer) clearTimeout(timer)
  flushTimers.delete(sessionId)
  cache.delete(sessionId)
  turns.delete(sessionId)
  await removePath(sessionDir(sessionId)).catch((err) => console.error('[checkpoints] remove failed', err))
}
