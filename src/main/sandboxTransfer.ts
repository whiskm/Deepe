/**
 * Этап 6, прототип: перенос проверенного набора изменений из копии в оригинал проекта.
 * Выключен вместе с sandbox.ts, приложение его не вызывает. Согласованная архитектура: Deepe-Team #17.
 *
 * - План (planTransfer) строится только после успешной команды и просмотра без конфликтов, пока копия на месте.
 *   Копия просматривается повторно: набор путей и хешей должен совпасть с показанным. Байты новых версий
 *   читаются из копии, сверяются с хешами просмотра и хранятся в памяти процесса вне доступа вызывающего кода.
 *   Отказ: секреты, служебные данные, двоичные файлы, неполный diff, исключённые пути, замена файла папкой.
 * - Подтверждение: digest плана (sha256 от корня оригинала, хешей снимка и новых версий). Применить можно
 *   только этот план, один раз, с тем же digest.
 * - Перед первой записью проверяется весь набор: корень и родители (без ссылок и junction), хеши оригинала
 *   против снимка, отсутствие файлов по новым путям и коллизий регистра, исключения, секреты.
 * - Запись: резервные копии и журнал на диске до первой записи. Каждый файл сначала отодвигается
 *   переименованием и сверяется с хешем снимка: ручная правка не теряется. Новая версия ставится
 *   жёсткой ссылкой на временный файл, без перезаписи существующего пути.
 * - Сбой посередине: откат по журналу (rollbackTransfer, recoverTransfers после падения процесса).
 *   Откат возвращает только файлы, содержимое которых совпадает с записанным переносом. Ручные правки
 *   остаются на месте и перечисляются в kept. Повторный откат ничего не меняет.
 */
import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import {
  DEFAULT_REVIEW_LIMITS, type ManifestEntry, type ReviewLimits, type SandboxChange, type SandboxCopy, type SandboxRefusal,
  type SandboxResult, type SandboxReview, SERVICE_TMP, SKIP_DIR, WIN_BAD_CHAR, WIN_DEVICE, foldName, hasCredential, isSecretFile,
  readPlannedFile, realRoot, redirected, removeTree, reviewSandboxCopy, sandboxRun, separateRoots, sha256, underExcluded
} from './sandbox'

export interface TransferItem {
  path: string
  kind: 'created' | 'modified' | 'deleted'
  /** снимок оригинала: modified, deleted */
  before?: ManifestEntry
  /** новая версия: created, modified */
  after?: ManifestEntry
}

export interface TransferPlan {
  ok: true
  id: string
  /** что подтверждает пользователь: applyTransfer требует тот же digest */
  digest: string
  source: string
  origin: { real: string, dev: number, ino: number }
  excluded: readonly string[]
  /** порядок записи: удаления, изменения, новые файлы */
  items: readonly TransferItem[]
  /** файлы, созданные командой вне заявленного набора: только в сводку, не переносятся */
  artifacts: readonly string[]
}

export interface TransferRollback {
  ok: true, id: string, restored: number,
  /** пути, оставленные как есть: содержимое не совпало с записанным переносом (ручная правка) */
  kept: string[]
}

export interface TransferApplied { ok: true, id: string, applied: number }

export interface TransferFailure extends SandboxRefusal { rollback?: TransferRollback | SandboxRefusal }

type JournalState = 'prepared' | 'applying' | 'committed' | 'rolling_back' | 'rolled_back' | 'rolled_back_partial'

interface Journal {
  v: 1, id: string, digest: string, source: string, origin: TransferPlan['origin'],
  items: TransferItem[], dirs: string[], state: JournalState, kept?: string[]
}

/** Байты новых версий: доступны только этому модулю. */
const planData = new WeakMap<TransferPlan, ReadonlyMap<string, Buffer>>()
const usedPlans = new WeakSet<TransferPlan>()
const TEMP_PREFIX = '.deepe-transfer-'
const ID = /^[0-9a-f]{16}$/
const SHA = /^[0-9a-f]{64}$/
const JOURNAL_MAX = 16 * 1024 * 1024

function refuse(detail: string): SandboxRefusal {
  return { ok: false, reason: 'transfer_rejected', detail }
}

class Abort extends Error {}

function sameEntry(a: ManifestEntry | undefined, b: ManifestEntry | undefined): boolean {
  return !!a && !!b && a.size === b.size && a.sha256 === b.sha256
}

function entryOf(data: Buffer): ManifestEntry {
  return { size: data.length, sha256: sha256(data) }
}

function abs(root: string, rel: string): string {
  return rel ? join(root, ...rel.split('/')) : root
}

function parentRel(rel: string): string {
  return rel.split('/').slice(0, -1).join('/')
}

/** Относительный путь без особых сегментов: устройства Windows, точка или пробел в конце, .git, служебные имена. */
export function safeRel(rel: unknown): rel is string {
  if (typeof rel !== 'string' || !rel || rel.length > 1024) return false
  const parts = rel.split('/')
  if (parts[0].toLowerCase() === SERVICE_TMP) return false
  return parts.every(p => p !== '' && p !== '.' && p !== '..' && !WIN_DEVICE.test(p) && !WIN_BAD_CHAR.test(p) &&
    !/[. ]$/.test(p) && !SKIP_DIR.test(p) && !p.toLowerCase().startsWith(TEMP_PREFIX))
}

function tempName(id: string, n: number, kind: 'new' | 'old' | 'undo'): string {
  return `${TEMP_PREFIX}${id}-${n}.${kind}`
}

type FileState = { kind: 'missing' } | { kind: 'file', entry: ManifestEntry, data: Buffer } | { kind: 'other' }

/** Файл без ссылок и junction, nlink 1, прочитан через тот же дескриптор, что проверен. */
function fileState(root: string, rootReal: string, rel: string): FileState {
  const path = abs(root, rel)
  let st
  try { st = lstatSync(path, { throwIfNoEntry: false }) } catch { return { kind: 'other' } }
  if (!st) return { kind: 'missing' }
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || redirected(path, rootReal, rel)) return { kind: 'other' }
  const data = readPlannedFile(path, st)
  return data ? { kind: 'file', entry: entryOf(data), data } : { kind: 'other' }
}

function is(state: FileState, entry: ManifestEntry | undefined): boolean {
  return state.kind === 'file' && sameEntry(state.entry, entry)
}

/** Родители пути: отсутствующие папки по порядку или null, если родитель не папка, ссылка или junction. */
function parentState(source: string, sourceReal: string, rel: string): { missing: string[] } | null {
  const missing: string[] = []
  let parent = ''
  for (const part of rel.split('/').slice(0, -1)) {
    parent = parent ? parent + '/' + part : part
    if (missing.length) { missing.push(parent); continue }
    const folder = abs(source, parent)
    let st
    try { st = lstatSync(folder, { throwIfNoEntry: false }) } catch { return null }
    if (!st) { missing.push(parent); continue }
    if (!st.isDirectory() || st.isSymbolicLink() || redirected(folder, sourceReal, parent)) return null
  }
  return { missing }
}

/** В папке уже есть имя, отличающееся только регистром или формой Unicode. Ошибка чтения считается коллизией. */
function foldClash(source: string, rel: string): boolean {
  const dir = abs(source, parentRel(rel))
  const name = basename(rel)
  if (!lstatSync(dir, { throwIfNoEntry: false })) return false
  try {
    return readdirSync(dir).some(n => n !== name && foldName(n) === foldName(name))
  } catch { return true }
}

function checkOrigin(source: string, origin: TransferPlan['origin']): string | null {
  try {
    const st = lstatSync(source)
    const real = realRoot(source)
    if (!st.isDirectory() || st.isSymbolicLink() || real !== origin.real || st.dev !== origin.dev || st.ino !== origin.ino) return null
    return real
  } catch { return null }
}

function planDigest(p: Pick<TransferPlan, 'id' | 'source' | 'origin' | 'excluded' | 'items' | 'artifacts'>): string {
  const e = (x?: ManifestEntry) => x ? [x.size, x.sha256] : null
  return sha256(Buffer.from(JSON.stringify({
    v: 1, id: p.id, source: p.source, origin: [p.origin.real, p.origin.dev, p.origin.ino], excluded: [...p.excluded],
    items: p.items.map(i => [i.path, i.kind, e(i.before), e(i.after)]), artifacts: [...p.artifacts]
  }), 'utf8'))
}

function sameChanges(a: SandboxChange[], b: SandboxChange[]): boolean {
  return a.length === b.length && a.every((x, i) => {
    const y = b[i]
    return x.path === y.path && x.kind === y.kind && x.withheld === y.withheld && x.conflict === y.conflict &&
      (x.before ? sameEntry(x.before, y.before) : !y.before) && (x.after ? sameEntry(x.after, y.after) : !y.after)
  })
}

/**
 * Заявленный набор: путь и ожидаемая версия (null: файл удалён). Остальные изменения копии сделала команда:
 * новые файлы идут в сводку артефактов, изменение или удаление существующего файла отвергает перенос.
 */
function declaredChanges(copy: SandboxCopy, changes: SandboxChange[], declared: ReadonlyMap<string, ManifestEntry | null>): { moved: SandboxChange[], artifacts: string[] } | SandboxRefusal {
  const moved: SandboxChange[] = []
  const artifacts: string[] = []
  const byPath = new Map(changes.map(c => [c.path, c]))
  for (const c of changes) {
    if (declared.has(c.path)) continue
    if (c.kind !== 'created') return refuse(`Тесты изменили или удалили незаявленный файл: ${c.path}`)
    artifacts.push(c.path)
  }
  for (const [path, entry] of declared) {
    const c = byPath.get(path)
    const ok = c
      ? entry === null ? c.kind === 'deleted' : c.kind !== 'deleted' && !c.withheld && sameEntry(c.after, entry)
      : entry === null ? !copy.manifest.files.has(path) : sameEntry(copy.manifest.files.get(path), entry)
    if (!ok) return refuse(`Заявленный файл после команды не совпадает с заявленным содержимым: ${path}`)
    if (c) moved.push(c)
  }
  return { moved, artifacts }
}

/**
 * План переноса из копии, пока она на месте. result и review: тот же запуск, что видел пользователь.
 * limits: те же пределы, что у показанного просмотра. declared: переносится только заявленный набор.
 */
export function planTransfer(copy: SandboxCopy, review: SandboxReview, result: SandboxResult, limits: ReviewLimits = DEFAULT_REVIEW_LIMITS,
  opts: { declared?: ReadonlyMap<string, ManifestEntry | null> } = {}): TransferPlan | SandboxRefusal {
  if (!result || result.ok !== true || result.exit !== 0 || result.timedOut !== false || result.limit !== null || result.truncated !== false) {
    return refuse('Перенос только после успешных тестов: команда завершилась с ошибкой, по лимиту или с обрезанным выводом')
  }
  if (!review || review.ok !== true) return refuse('Нет успешного просмотра изменений')
  let changes = review.changes
  let artifacts: string[] = []
  if (opts.declared) {
    const split = declaredChanges(copy, review.changes, opts.declared)
    if ('reason' in split) return split
    changes = split.moved
    artifacts = split.artifacts
  }
  if (changes.some(c => c.conflict)) return refuse('Оригинал изменён вручную по путям из набора: перенос не выполняется')
  if (!opts.declared && review.conflicts !== 0) return refuse('Оригинал изменён вручную по путям из набора: перенос не выполняется')
  if (!changes.length) return refuse('Нет изменений для переноса')
  const folded = new Map<string, string>()
  for (const c of changes) {
    if (c.withheld || c.path.endsWith('/')) return refuse(`Секрет или служебные данные не переносятся: ${c.path}`)
    if (c.binary) return refuse(`Двоичный файл не переносится: ${c.path}`)
    if (c.diffTruncated || c.diff === undefined) return refuse(`Diff показан не полностью: ${c.path}`)
    if (!safeRel(c.path) || isSecretFile(basename(c.path)) || underExcluded(c.path, copy.skipped)) return refuse(`Путь не переносится: ${c.path}`)
    if (c.kind === 'created' ? !c.after || c.before : c.kind === 'modified' ? !c.after || !c.before : !c.before || c.after) return refuse(`Неполная запись просмотра: ${c.path}`)
    if (c.kind !== 'created' && !sameEntry(c.before, copy.manifest.files.get(c.path))) return refuse(`Просмотр не совпадает со снимком: ${c.path}`)
    const key = foldName(c.path)
    if (folded.has(key)) return refuse(`Коллизия имён: ${c.path}`)
    folded.set(key, c.path)
  }
  // Файл, заменённый папкой, или папка, заменённая файлом: порядок записи неоднозначен.
  for (const key of folded.keys()) {
    const parts = key.split('/')
    for (let i = 1; i < parts.length; i++) {
      if (folded.has(parts.slice(0, i).join('/'))) return refuse(`Замена файла папкой или папки файлом не переносится: ${folded.get(key)}`)
    }
  }
  const again = reviewSandboxCopy(copy, limits)
  if (!again.ok) return refuse('Повторный просмотр копии: ' + again.detail)
  if ((!opts.declared && again.conflicts !== 0) || !sameChanges(review.changes, again.changes)) return refuse('Копия или оригинал изменились после просмотра')
  const copyReal = realRoot(copy.copy)
  if (copyReal === null) return refuse('Копия недоступна')
  const data = new Map<string, Buffer>()
  for (const c of changes) {
    if (c.kind === 'deleted') continue
    const st = fileState(copy.copy, copyReal, c.path)
    if (st.kind !== 'file' || !sameEntry(st.entry, c.after)) return refuse(`Файл копии изменился после просмотра: ${c.path}`)
    if (hasCredential(st.data)) return refuse(`Секрет не переносится: ${c.path}`)
    data.set(c.path, Buffer.from(st.data))
  }
  const order = { deleted: 0, modified: 1, created: 2 }
  const items = changes
    .map(c => Object.freeze({ path: c.path, kind: c.kind, ...(c.before ? { before: Object.freeze({ ...c.before }) } : {}), ...(c.after ? { after: Object.freeze({ ...c.after }) } : {}) }))
    .sort((a, b) => order[a.kind] - order[b.kind] || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const base = {
    id: randomBytes(8).toString('hex'), source: copy.source, origin: Object.freeze({ ...copy.origin }),
    excluded: Object.freeze([...copy.skipped]), items: Object.freeze(items), artifacts: Object.freeze([...artifacts].sort())
  }
  const plan: TransferPlan = Object.freeze({ ok: true as const, ...base, digest: planDigest(base) })
  planData.set(plan, data)
  return plan
}

/** Полный цикл sandboxRun с планом переноса. План есть только при успешных тестах и просмотре без отказов. */
export async function sandboxRunForTransfer(opts: Omit<Parameters<typeof sandboxRun>[0], 'onReviewed'>) {
  const box: { plan: TransferPlan | SandboxRefusal } = { plan: refuse('Просмотр не выполнен') }
  const r = await sandboxRun({ ...opts, onReviewed: (copy, result, review, limits) => { box.plan = planTransfer(copy, review, result, limits) } })
  if (!r.ok) return r
  return { ...r, plan: box.plan }
}

function writeDurable(path: string, data: Buffer, flag: 'wx' | 'w' = 'wx'): void {
  const fd = openSync(path, flag, 0o600)
  try {
    let offset = 0
    while (offset < data.length) offset += writeSync(fd, data, offset, data.length - offset)
    fsyncSync(fd)
  } finally { closeSync(fd) }
}

// На Windows папку нельзя открыть для fsync: там это не выполняется.
function syncDir(path: string): void {
  try {
    const fd = openSync(path, 'r')
    try { fsyncSync(fd) } finally { closeSync(fd) }
  } catch { /* недоступно на этой системе */ }
}

function writeJournal(dir: string, journal: Journal): void {
  const tmp = join(dir, 'journal-' + randomBytes(8).toString('hex') + '.tmp')
  writeDurable(tmp, Buffer.from(JSON.stringify(journal), 'utf8'))
  renameSync(tmp, join(dir, 'journal.json'))
  syncDir(dir)
}

/** Возвращает отодвинутый файл на место без перезаписи. false: путь уже занят, файл оставлен рядом. */
function restoreAside(source: string, aside: string, rel: string): boolean {
  try {
    linkSync(abs(source, aside), abs(source, rel))
    unlinkSync(abs(source, aside))
    return true
  } catch { return false }
}

function code(err: unknown): string {
  if (err instanceof Abort) return err.message
  return 'Ошибка файловой системы: ' + String((err as NodeJS.ErrnoException)?.code ?? 'неизвестно')
}

/**
 * Применяет подтверждённый план. approval.digest: digest, показанный пользователю вместе с diff.
 * journalRoot: каталог журналов Дипи вне проекта. Любой отказ до записи оставляет оригинал нетронутым,
 * сбой при записи откатывается по журналу.
 */
export function applyTransfer(plan: TransferPlan, approval: { digest: string }, opts: { journalRoot: string, afterItem?: (index: number) => void }): TransferApplied | TransferFailure {
  const data = planData.get(plan)
  if (!data) return refuse('План переноса создан не planTransfer')
  if (usedPlans.has(plan)) return refuse('План уже применялся')
  if (typeof approval?.digest !== 'string' || approval.digest !== plan.digest || planDigest(plan) !== plan.digest) return refuse('Подтверждение не совпадает с планом')
  usedPlans.add(plan)
  let journalOk = false
  try { journalOk = separateRoots(plan.source, opts.journalRoot) } catch { /* оригинал недоступен */ }
  if (!journalOk) return refuse('Журнал переноса должен быть вне проекта')

  // Проверка всего набора до первой записи.
  const sourceReal = checkOrigin(plan.source, plan.origin)
  if (sourceReal === null) return refuse('Папка оригинала заменена или недоступна')
  const backups = new Map<number, Buffer>()
  const dirs: string[] = []
  const dirKeys = new Set<string>()
  for (const [n, item] of plan.items.entries()) {
    if (!safeRel(item.path) || isSecretFile(basename(item.path)) || underExcluded(item.path, plan.excluded)) return refuse(`Путь не переносится: ${item.path}`)
    if (item.after) {
      const buf = data.get(item.path)
      if (!buf || !sameEntry(entryOf(buf), item.after) || hasCredential(buf)) return refuse(`Содержимое плана не совпадает с подтверждённым: ${item.path}`)
    }
    const parents = parentState(plan.source, sourceReal, item.path)
    if (!parents) return refuse(`Родительская папка заменена ссылкой или файлом: ${item.path}`)
    if (item.kind !== 'created' && parents.missing.length) return refuse(`Файл оригинала изменился после просмотра: ${item.path}`)
    for (const d of parents.missing) {
      if (dirKeys.has(foldName(d))) continue
      if (foldClash(plan.source, d)) return refuse(`Коллизия регистра в оригинале: ${d}`)
      dirKeys.add(foldName(d))
      dirs.push(d)
    }
    const target = fileState(plan.source, sourceReal, item.path)
    if (item.kind === 'created') {
      if (target.kind !== 'missing' || foldClash(plan.source, item.path)) return refuse(`В оригинале появился файл по новому пути: ${item.path}`)
    } else {
      if (target.kind !== 'file' || !sameEntry(target.entry, item.before)) return refuse(`Файл оригинала изменился после просмотра: ${item.path}`)
      backups.set(n, target.data)
    }
    for (const kind of ['new', 'old', 'undo'] as const) {
      const p = parentRel(item.path)
      if (lstatSync(abs(plan.source, (p ? p + '/' : '') + tempName(plan.id, n, kind)), { throwIfNoEntry: false })) return refuse(`Занято служебное имя переноса: ${item.path}`)
    }
  }

  // Журнал и резервные копии до первой записи в оригинал.
  const dir = join(opts.journalRoot, plan.id)
  const journal: Journal = {
    v: 1, id: plan.id, digest: plan.digest, source: plan.source, origin: { ...plan.origin },
    items: plan.items.map(i => ({ ...i })), dirs, state: 'prepared'
  }
  let created = false
  try {
    mkdirSync(opts.journalRoot, { recursive: true })
    const rootSt = lstatSync(opts.journalRoot)
    if (!rootSt.isDirectory() || rootSt.isSymbolicLink()) return refuse('Каталог журнала заменён ссылкой')
    mkdirSync(dir, { mode: 0o700 })
    created = true
    mkdirSync(join(dir, 'backup'))
    for (const [n, buf] of backups) {
      const path = join(dir, 'backup', String(n))
      writeDurable(path, buf)
      if (!sameEntry(entryOf(readFileSync(path)), plan.items[n].before)) throw new Abort('Резервная копия не совпала с оригиналом')
    }
    syncDir(join(dir, 'backup'))
    writeJournal(dir, journal)
  } catch (err) {
    if (created) removeTree(dir)
    return refuse('Журнал переноса не записан: ' + code(err))
  }

  let applied = 0
  try {
    writeJournal(dir, { ...journal, state: 'applying' })
    const madeDirs = new Set<string>()
    for (const [n, item] of plan.items.entries()) {
      // Повторная проверка корня и родителей непосредственно перед записью.
      if (checkOrigin(plan.source, plan.origin) !== sourceReal) throw new Abort('Папка оригинала заменена во время переноса')
      const parents = parentState(plan.source, sourceReal, item.path)
      if (!parents) throw new Abort(`Родительская папка заменена во время переноса: ${item.path}`)
      for (const d of parents.missing) {
        if (!dirKeys.has(foldName(d)) || madeDirs.has(d)) throw new Abort(`Папка изменилась во время переноса: ${d}`)
        mkdirSync(abs(plan.source, d))
        madeDirs.add(d)
      }
      const p = parentRel(item.path)
      const tmp = (p ? p + '/' : '') + tempName(plan.id, n, 'new')
      const aside = (p ? p + '/' : '') + tempName(plan.id, n, 'old')
      if (item.after) writeDurable(abs(plan.source, tmp), data.get(item.path)!)
      if (item.kind !== 'created') {
        // Отодвигаем и сверяем именно отодвинутый файл: правка между проверкой и записью не теряется.
        if (fileState(plan.source, sourceReal, aside).kind !== 'missing') throw new Abort('Занят путь временной копии')
        renameSync(abs(plan.source, item.path), abs(plan.source, aside))
        if (!is(fileState(plan.source, sourceReal, aside), item.before)) {
          restoreAside(plan.source, aside, item.path)
          throw new Abort(`Файл оригинала изменился во время переноса: ${item.path}`)
        }
      }
      if (item.after) {
        linkSync(abs(plan.source, tmp), abs(plan.source, item.path))
        unlinkSync(abs(plan.source, tmp))
      }
      if (item.kind !== 'created') unlinkSync(abs(plan.source, aside))
      syncDir(abs(plan.source, p))
      const now = fileState(plan.source, sourceReal, item.path)
      if (item.after ? !is(now, item.after) : now.kind !== 'missing') throw new Abort(`Запись не подтвердилась: ${item.path}`)
      applied++
      opts.afterItem?.(n)
    }
    writeJournal(dir, { ...journal, state: 'committed' })
    return { ok: true, id: plan.id, applied }
  } catch (err) {
    const rollback = rollbackTransfer(opts.journalRoot, plan.id)
    const kept = rollback.ok ? rollback.kept : []
    return { ...refuse(`${code(err)}. Откат выполнен${kept.length ? ', оставлены ручные правки: ' + kept.join(', ') : ''}`), rollback }
  }
}

function validEntry(x: unknown): x is ManifestEntry {
  const e = x as ManifestEntry
  return !!e && typeof e === 'object' && Number.isSafeInteger(e.size) && e.size >= 0 && typeof e.sha256 === 'string' && SHA.test(e.sha256)
}

function readJournal(journalRoot: string, id: string): Journal | null {
  if (!ID.test(id)) return null
  try {
    const dir = join(journalRoot, id)
    const st = lstatSync(dir)
    if (!st.isDirectory() || st.isSymbolicLink()) return null
    const file = join(dir, 'journal.json')
    const fst = lstatSync(file)
    if (!fst.isFile() || fst.isSymbolicLink() || fst.size > JOURNAL_MAX) return null
    const j = JSON.parse(readFileSync(file, 'utf8')) as Journal
    const states: JournalState[] = ['prepared', 'applying', 'committed', 'rolling_back', 'rolled_back', 'rolled_back_partial']
    if (j?.v !== 1 || j.id !== id || typeof j.digest !== 'string' || typeof j.source !== 'string' || !isAbsolute(j.source) ||
        !j.origin || typeof j.origin.real !== 'string' || !Number.isFinite(j.origin.dev) || !Number.isFinite(j.origin.ino) ||
        !states.includes(j.state) || !Array.isArray(j.items) || !Array.isArray(j.dirs) || !j.dirs.every(safeRel)) return null
    for (const i of j.items) {
      if (!safeRel(i?.path)) return null
      const ok = i.kind === 'created' ? validEntry(i.after) && i.before === undefined
        : i.kind === 'modified' ? validEntry(i.after) && validEntry(i.before)
          : i.kind === 'deleted' ? validEntry(i.before) && i.after === undefined : false
      if (!ok) return null
    }
    return j
  } catch { return null }
}

/**
 * Откат по журналу: после сбоя посередине, после падения процесса или по просьбе пользователя после переноса.
 * Возвращается только то, что совпадает с записанным переносом по хешу. Остальное перечисляется в kept.
 */
export function rollbackTransfer(journalRoot: string, id: string, hooks: { afterItem?: (index: number) => void } = {}): TransferRollback | SandboxRefusal {
  const journal = readJournal(journalRoot, id)
  if (!journal) return refuse('Журнал переноса не найден или повреждён')
  const dir = join(journalRoot, id)
  if (journal.state === 'rolled_back' || journal.state === 'rolled_back_partial') {
    return { ok: true, id, restored: 0, kept: journal.kept ?? [] }
  }
  const { source } = journal
  const sourceReal = checkOrigin(source, journal.origin)
  if (sourceReal === null) return refuse('Папка оригинала заменена или недоступна: откат не выполняется')
  try { writeJournal(dir, { ...journal, state: 'rolling_back' }) } catch (err) { return refuse('Журнал переноса не записан: ' + code(err)) }
  const kept: string[] = []
  let restored = 0
  const backup = (n: number, entry: ManifestEntry): Buffer => {
    const path = join(dir, 'backup', String(n))
    const st = lstatSync(path)
    if (!st.isFile() || st.isSymbolicLink()) throw new Abort('Резервная копия повреждена')
    const buf = readPlannedFile(path, st)
    if (!buf || !sameEntry(entryOf(buf), entry)) throw new Abort('Резервная копия повреждена')
    return buf
  }
  for (let n = journal.items.length - 1; n >= 0; n--) {
    const item = journal.items[n]
    const rel = item.path
    try {
      const parents = parentState(source, sourceReal, rel)
      if (!parents) { kept.push(rel); continue }
      if (parents.missing.length) {
        // Папки нет: новый файл и так отсутствует, для старого это ручное удаление папки.
        if (item.kind !== 'created') kept.push(rel)
        continue
      }
      const p = parentRel(rel)
      const name = (kind: 'new' | 'old' | 'undo') => (p ? p + '/' : '') + tempName(id, n, kind)
      const tmp = name('new')
      const tmpSt = lstatSync(abs(source, tmp), { throwIfNoEntry: false })
      if (tmpSt) {
        // После сбоя между link и unlink обе записи могут указывать на один файл.
        const dest = lstatSync(abs(source, rel), { throwIfNoEntry: false })
        const linked = tmpSt.isFile() && tmpSt.nlink === 2 && dest?.isFile() &&
          tmpSt.dev === dest.dev && tmpSt.ino === dest.ino
        const stage = fileState(source, sourceReal, tmp)
        if (!linked && !is(stage, item.before) && !is(stage, item.after)) { kept.push(tmp, rel); continue }
        unlinkSync(abs(source, tmp))
      }
      // Резервная копия проверяется до того, как версия переноса убрана: без неё файл не трогается.
      const saved = item.before ? backup(n, item.before) : null
      const putBackup = () => {
        writeDurable(abs(source, tmp), saved!)
        try { linkSync(abs(source, tmp), abs(source, rel)) } finally { unlinkSync(abs(source, tmp)) }
      }
      // Убирает версию переноса: отодвигает и сверяет отодвинутый файл, чужое содержимое возвращает на место.
      const takeOurs = (entry: ManifestEntry): boolean => {
        if (fileState(source, sourceReal, name('undo')).kind !== 'missing') return false
        renameSync(abs(source, rel), abs(source, name('undo')))
        if (is(fileState(source, sourceReal, name('undo')), entry)) return true
        restoreAside(source, name('undo'), rel)
        return false
      }
      const target = fileState(source, sourceReal, rel)
      const old = fileState(source, sourceReal, name('old'))
      const undo = fileState(source, sourceReal, name('undo'))
      let done = false
      if (item.kind === 'created') {
        if (target.kind === 'missing') done = true
        else if (is(target, item.after) && takeOurs(item.after!)) { restored++; done = true }
      } else if (is(target, item.before)) {
        done = true
      } else if (item.kind === 'modified' && is(target, item.after)) {
        if (takeOurs(item.after!)) {
          try { putBackup() } catch (err) { restoreAside(source, name('undo'), rel); throw err }
          restored++
          done = true
        }
      } else if (target.kind === 'missing') {
        if (is(old, item.before)) done = restoreAside(source, name('old'), rel)
        else if (item.kind === 'deleted' || is(undo, item.after)) { putBackup(); done = true }
        if (done) restored++
      }
      if (!done) kept.push(rel)
      // Служебные файлы с известным содержимым удаляются: снимок есть в журнале, новая версия не нужна.
      for (const kind of ['old', 'undo'] as const) {
        const st = fileState(source, sourceReal, name(kind))
        if (st.kind === 'missing') continue
        if (is(st, item.before) || is(st, item.after)) unlinkSync(abs(source, name(kind)))
        else kept.push(name(kind))
      }
      syncDir(abs(source, p))
    } catch {
      kept.push(rel)
    } finally {
      hooks.afterItem?.(n)
    }
  }
  // Созданные папки удаляются, только если пусты.
  for (const d of [...journal.dirs].reverse()) {
    const path = abs(source, d)
    try {
      const st = lstatSync(path, { throwIfNoEntry: false })
      if (st && st.isDirectory() && !st.isSymbolicLink() && !redirected(path, sourceReal, d)) rmdirSync(path)
    } catch { /* в папке есть файлы: остаётся */ }
  }
  const unique = [...new Set(kept)]
  try {
    writeJournal(dir, { ...journal, state: unique.length ? 'rolled_back_partial' : 'rolled_back', kept: unique })
  } catch (err) { return refuse('Журнал переноса не записан: ' + code(err)) }
  return { ok: true, id, restored, kept: unique }
}

/** После перезапуска: откат переносов, прерванных сбоем. Завершённые и откатанные не трогаются. */
export function recoverTransfers(journalRoot: string): { recovered: string[], failed: string[] } {
  const recovered: string[] = []
  const failed: string[] = []
  const st = lstatSync(journalRoot, { throwIfNoEntry: false })
  if (!st || !st.isDirectory() || st.isSymbolicLink()) return { recovered, failed }
  for (const id of readdirSync(journalRoot).sort()) {
    if (!ID.test(id)) continue
    // Сбой до записи журнала: оригинал ещё не менялся.
    if (!lstatSync(join(journalRoot, id, 'journal.json'), { throwIfNoEntry: false })) continue
    const journal = readJournal(journalRoot, id)
    if (!journal) { failed.push(id); continue }
    if (journal.state !== 'prepared' && journal.state !== 'applying' && journal.state !== 'rolling_back') continue
    const r = rollbackTransfer(journalRoot, id)
    if (r.ok && !r.kept.length) recovered.push(id)
    else failed.push(id)
  }
  return { recovered, failed }
}

/** Состояние журнала для интерфейса и проверок. */
export function transferState(journalRoot: string, id: string): { state: JournalState, kept: string[] } | null {
  const j = readJournal(journalRoot, id)
  return j ? { state: j.state, kept: j.kept ?? [] } : null
}

/**
 * Хранение журналов: завершённые (committed, rolled_back) живут 7 дней, но 40 самых новых остаются всегда.
 * Незавершённые, частично откатанные и нечитаемые журналы не удаляются: в них данные для восстановления.
 * Возвращает число удалённых журналов.
 */
export function pruneTransfers(journalRoot: string, now = Date.now(), opts: { maxAgeMs?: number, keep?: number } = {}): number {
  const maxAge = opts.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000
  const keep = opts.keep ?? 40
  const st = lstatSync(journalRoot, { throwIfNoEntry: false })
  if (!st || !st.isDirectory() || st.isSymbolicLink()) return 0
  const done: Array<{ id: string, at: number }> = []
  for (const id of readdirSync(journalRoot)) {
    if (!ID.test(id)) continue
    const journal = readJournal(journalRoot, id)
    if (!journal || (journal.state !== 'committed' && journal.state !== 'rolled_back')) continue
    const at = lstatSync(join(journalRoot, id, 'journal.json'), { throwIfNoEntry: false })?.mtimeMs
    if (at !== undefined) done.push({ id, at })
  }
  done.sort((a, b) => b.at - a.at)
  let removed = 0
  for (const [i, { id, at }] of done.entries()) {
    if (i < keep || now - at <= maxAge) continue
    if (removeTree(join(journalRoot, id))) removed++
  }
  return removed
}
