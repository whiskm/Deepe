// Unit tests for undo points (src/main/checkpoints.ts) and the risk rules of the file tools
// (src/shared/risk.ts: file_manage, archive, convert, run_code, undo).
// Run: node --test scripts/check-checkpoints.cjs
const { test, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const ts = require('typescript')

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const cp = require('../src/main/checkpoints.ts')
const risk = require('../src/shared/risk.ts')
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

const tmp = mkdtempSync(join(tmpdir(), 'deepe-checkpoints-'))
after(() => {
  cp.setCheckpointsRoot(null)
  rmSync(tmp, { recursive: true, force: true })
})

let n = 0
let files
let sid
let ts0 = 1_700_000_000_000
beforeEach(() => {
  n += 1
  files = join(tmp, `files-${n}`)
  mkdirSync(files, { recursive: true })
  cp.setCheckpointsRoot(join(tmp, `store-${n}`))
  sid = `chat${n}`
})

const read = (p) => readFileSync(p, 'utf8')
// вызов инструмента кончается sealChanges: новый ход и откат идут после него
const turn = async (text) => {
  await cp.sealChanges(sid)
  ts0 += 1000
  cp.openTurn(sid, ts0, text)
  return ts0
}
const restore = async (id) => {
  await cp.sealChanges(sid)
  return cp.restoreCheckpoint(sid, id)
}

test('one point per turn: the first version of a file is kept, repeated edits add no copies', async () => {
  const f = join(files, 'a.txt')
  writeFileSync(f, 'v0')
  await turn('поправь a.txt')
  assert.equal(await cp.beforeChange(sid, f), '')
  writeFileSync(f, 'v1')
  await cp.beforeChange(sid, f)
  writeFileSync(f, 'v2')
  const list = cp.listCheckpoints(sid)
  assert.equal(list.length, 1)
  assert.equal(list[0].files, 1)
  assert.deepEqual(cp.currentTurnChanges(sid), { checkpoint: list[0].id, files: 1 })

  const report = await restore(list[0].id)
  assert.equal(report.ok, true)
  assert.deepEqual(report.restored, [f])
  assert.equal(read(f), 'v0')
  assert.match(report.undoId, /^u\d/)
  assert.match(cp.restoreText(report), /Откачено: 1 путь/)
})

test('no chat means no point: tools outside a chat are not recorded', async () => {
  assert.equal(await cp.beforeChange(undefined, join(files, 'x.txt')), '')
  assert.equal(cp.listCheckpoints(sid).length, 0)
})

test('created files are deleted, moved files return, deleted folders come back', async () => {
  const created = join(files, 'new.txt')
  const from = join(files, 'old-name.txt')
  const to = join(files, 'new-name.txt')
  const folder = join(files, 'dir')
  writeFileSync(from, 'moved')
  mkdirSync(join(folder, 'sub'), { recursive: true })
  writeFileSync(join(folder, 'sub', 'deep.txt'), 'deep')
  await turn('разбери папку')

  await cp.beforeChange(sid, created)
  writeFileSync(created, 'hi')
  await cp.beforeMove(sid, from, to)
  renameSync(from, to)
  await cp.beforeChange(sid, folder)
  rmSync(folder, { recursive: true })

  const [point] = cp.listCheckpoints(sid)
  assert.equal(point.files, 3)
  const report = await restore(point.id)
  assert.equal(report.ok, true, JSON.stringify(report.failed))
  assert.equal(existsSync(created), false)
  assert.equal(read(from), 'moved')
  assert.equal(existsSync(to), false)
  assert.equal(read(join(folder, 'sub', 'deep.txt')), 'deep')
})

test('a move onto an existing file restores both files', async () => {
  const from = join(files, 'draft.txt')
  const to = join(files, 'final.txt')
  writeFileSync(from, 'draft')
  writeFileSync(to, 'final')
  await turn('замени final черновиком')
  await cp.beforeChange(sid, to)
  await cp.beforeMove(sid, from, to)
  rmSync(to)
  renameSync(from, to)
  const report = await restore(cp.listCheckpoints(sid)[0].id)
  assert.equal(report.ok, true, JSON.stringify(report.failed))
  assert.equal(read(from), 'draft')
  assert.equal(read(to), 'final')
})

test('откат и возврат смены регистра расширения сохраняют имя и содержимое', async () => {
  const from = join(files, 'photo.JPG')
  const to = join(files, 'photo.jpg')
  writeFileSync(from, 'original')
  await turn('смени регистр расширения')
  await cp.beforeMove(sid, from, to)
  renameSync(from, to)
  const report = await restore(cp.listCheckpoints(sid)[0].id)
  assert.equal(report.ok, true, JSON.stringify(report.failed))
  assert.deepEqual(readdirSync(files), ['photo.JPG'])
  assert.equal(read(from), 'original')
  const redo = await restore(report.undoId)
  assert.equal(redo.ok, true, JSON.stringify(redo.failed))
  assert.deepEqual(readdirSync(files), ['photo.jpg'])
  assert.equal(read(to), 'original')
})

test('restoring an older point also rewinds the later ones, newest first', async () => {
  const f = join(files, 'story.txt')
  writeFileSync(f, 'v0')
  await turn('первая правка')
  await cp.beforeChange(sid, f)
  writeFileSync(f, 'v1')
  await turn('вторая правка')
  await cp.beforeChange(sid, f)
  writeFileSync(f, 'v2')
  const [first, second] = cp.listCheckpoints(sid)
  const states = cp.changesStates(sid)
  assert.deepEqual(states[first.id], { restored: false, later: 1 })
  assert.deepEqual(states[second.id], { restored: false, later: 0 })

  const report = await restore(first.id)
  assert.equal(read(f), 'v0')
  const after = cp.changesStates(sid)
  assert.equal(after[first.id].restored, true)
  assert.equal(after[second.id].restored, true)
  assert.equal(after[first.id].undoId, report.undoId)
  assert.equal(after[second.id].undoId, report.undoId)

  const again = await restore(first.id)
  assert.equal(again.ok, false)
  assert.match(again.error, /уже откачена/)
  assert.match((await restore('nope')).error, /Нет точки отката/)
})

test('the undo point brings the edits back and the marks follow the files', async () => {
  const f = join(files, 'f.txt')
  const g = join(files, 'g.txt')
  writeFileSync(f, 'f0')
  writeFileSync(g, 'g0')
  await turn('ответ A меняет f')
  await cp.beforeChange(sid, f)
  writeFileSync(f, 'fA')
  const a = cp.listCheckpoints(sid)[0].id

  // откат A, потом ответ B меняет g
  const r1 = await restore(a)
  assert.equal(read(f), 'f0')
  await turn('ответ B меняет g')
  await cp.beforeChange(sid, g)
  writeFileSync(g, 'gB')
  const b = cp.currentTurnChanges(sid).checkpoint
  assert.equal(cp.changesStates(sid)[r1.undoId].later, 1, 'возврат A откатит и B')

  // «Вернуть» у A: правки A на месте, B откачен
  const r2 = await restore(r1.undoId)
  assert.equal(read(f), 'fA')
  assert.equal(read(g), 'g0')
  let s = cp.changesStates(sid)
  assert.equal(s[a].restored, false)
  assert.equal(s[b].restored, true)
  assert.equal(s[b].undoId, r2.undoId)

  // «Вернуть» у B: g снова gB, а f снова откачен, как было до возврата A, и пометка A это показывает
  await restore(r2.undoId)
  assert.equal(read(g), 'gB')
  assert.equal(read(f), 'f0')
  s = cp.changesStates(sid)
  assert.equal(s[b].restored, false)
  assert.equal(s[a].restored, true)
  assert.equal(s[a].undoId, r1.undoId)
})

test('a point restored mid-turn does not swallow later edits of the same turn', async () => {
  const f = join(files, 'mid.txt')
  writeFileSync(f, 'm0')
  const t = await turn('правь и откатывай')
  await cp.beforeChange(sid, f)
  writeFileSync(f, 'm1')
  await restore(cp.listCheckpoints(sid)[0].id)
  await cp.beforeChange(sid, f)
  writeFileSync(f, 'm2')
  const current = cp.currentTurnChanges(sid)
  assert.match(current.checkpoint, new RegExp(`^${t}b\\d+$`))
  const report = await restore(current.checkpoint)
  assert.equal(report.ok, true)
  assert.equal(read(f), 'm0')
})

test('files over the limit are listed but cannot be restored', async () => {
  const f = join(files, 'big.bin')
  writeFileSync(f, Buffer.alloc(64))
  const saved = cp.LIMITS.file
  cp.LIMITS.file = 16
  try {
    await turn('большой файл')
    assert.match(await cp.beforeChange(sid, f), /не сохранить для отката/)
  } finally {
    cp.LIMITS.file = saved
  }
  writeFileSync(f, 'small')
  const report = await restore(cp.listCheckpoints(sid)[0].id)
  assert.equal(report.ok, false)
  assert.match(report.failed[0].why, /прежней копии нет/)
  assert.equal(read(f), 'small')
})

test('the index survives a restart and the chat removal deletes everything', async () => {
  const f = join(files, 'keep.txt')
  writeFileSync(f, 'k0')
  await turn('запомни')
  await cp.beforeChange(sid, f)
  writeFileSync(f, 'k1')
  cp.flushCheckpoints()
  const store = join(tmp, `store-${n}`)
  cp.setCheckpointsRoot(store)
  const list = cp.listCheckpoints(sid)
  assert.equal(list.length, 1)
  assert.match(cp.checkpointsText(sid), /keep\.txt \(изменён\)/)
  await restore(list[0].id)
  assert.equal(read(f), 'k0')

  await cp.removeCheckpoints(sid)
  assert.equal(existsSync(join(store, sid)), false)
  assert.equal(cp.listCheckpoints(sid).length, 0)
  assert.match(cp.checkpointsText(sid), /откатывать нечего/)
})

test('listeners hear every restore', async () => {
  const heard = []
  cp.onCheckpointsRestored((id) => heard.push(id))
  const f = join(files, 'l.txt')
  writeFileSync(f, 'l0')
  await turn('слушатель')
  await cp.beforeChange(sid, f)
  await restore(cp.listCheckpoints(sid)[0].id)
  assert.deepEqual(heard, [sid])
})

/* ------------------------------ риск ------------------------------ */

const scratchCtx = { scratch: (p) => p.startsWith('W:\\ws'), exists: (p) => p.endsWith('exists.zip') || p.endsWith('exists.pdf') }

test('a manual edit after Дипи stops the whole restore before any write', async () => {
  const f = join(files, 'f.txt')
  const g = join(files, 'g.txt')
  writeFileSync(f, 'f0')
  writeFileSync(g, 'g0')
  await turn('правь f')
  await cp.beforeChange(sid, f)
  writeFileSync(f, 'f1')
  await turn('правь g')
  await cp.beforeChange(sid, g)
  writeFileSync(g, 'g1')
  await cp.sealChanges(sid)
  writeFileSync(g, 'g1 вручную')
  const first = cp.listCheckpoints(sid)[0]
  const report = await cp.restoreCheckpoint(sid, first.id)
  assert.equal(report.ok, false)
  assert.deepEqual(report.restored, [])
  assert.equal(report.failed[0].path, g)
  assert.match(report.error, /Откат остановлен, файлы не тронуты: .*g\.txt изменён после правки Дипи/)
  assert.equal(read(f), 'f1')
  assert.equal(read(g), 'g1 вручную')
  assert.equal(cp.listCheckpoints(sid).length, 2, 'остановленный откат не создаёт точку «до отката»')
  assert.ok(cp.listCheckpoints(sid).every((p) => !p.restoredAt))
})

test('an unknown state after the edit stops the restore and names the file', async () => {
  const f = join(files, 'f.txt')
  writeFileSync(f, 'f0')
  await turn('правь f')
  await cp.beforeChange(sid, f)
  writeFileSync(f, 'f1')
  // ход сменился до конца вызова инструмента: вида после правки нет
  ts0 += 1000
  cp.openTurn(sid, ts0, 'следующий ход')
  const report = await cp.restoreCheckpoint(sid, cp.listCheckpoints(sid)[0].id)
  assert.equal(report.ok, false)
  assert.match(report.error, /f\.txt неизвестно, каким его оставила Дипи/)
  assert.equal(read(f), 'f1')
})

function denyStat(t, f) {
  const fs = require('node:fs').promises
  const lstat = fs.lstat
  return t.mock.method(fs, 'lstat', async (path, ...args) => {
    if (path === f) throw Object.assign(new Error('locked'), { code: 'EACCES' })
    return lstat(path, ...args)
  })
}

test('a failed snapshot cannot adopt a manual deletion on the next tool call', async (t) => {
  const f = join(files, 'locked.txt')
  writeFileSync(f, 'old')
  await turn('измени файл')
  await cp.beforeChange(sid, f)
  writeFileSync(f, 'new')
  const lock = denyStat(t, f)
  await cp.sealChanges(sid)
  lock.mock.restore()
  rmSync(f)
  await cp.sealChanges(sid) // другой инструмент в том же ходе
  const report = await cp.restoreCheckpoint(sid, cp.listCheckpoints(sid)[0].id)
  assert.equal(report.ok, false)
  assert.match(report.error, /locked\.txt неизвестно/)
  assert.equal(existsSync(f), false)
})

test('access denied during restore is not proof of deletion and blocks all writes', async (t) => {
  const f = join(files, 'removed.txt')
  const g = join(files, 'other.txt')
  writeFileSync(f, 'old')
  await turn('удали файл и создай другой')
  await cp.beforeChange(sid, f)
  rmSync(f)
  await cp.beforeChange(sid, g)
  writeFileSync(g, 'new')
  await cp.sealChanges(sid)
  writeFileSync(f, 'manual')
  denyStat(t, f)
  const report = await cp.restoreCheckpoint(sid, cp.listCheckpoints(sid)[0].id)
  assert.equal(report.ok, false)
  assert.equal(report.failed[0].path, f)
  assert.deepEqual(report.restored, [])
  assert.equal(read(f), 'manual')
  assert.equal(read(g), 'new')
})

test('folders: an added or changed file inside stops the restore, tracked later edits do not', async () => {
  const dir = join(files, 'made')
  await turn('создай папку')
  await cp.beforeChange(sid, dir)
  mkdirSync(join(dir, 'sub'), { recursive: true })
  writeFileSync(join(dir, 'a.txt'), 'a1')
  writeFileSync(join(dir, 'sub', 'b.txt'), 'b1')
  await turn('поправь b')
  await cp.beforeChange(sid, join(dir, 'sub', 'b.txt'))
  writeFileSync(join(dir, 'sub', 'b.txt'), 'b2')
  await turn('добавь c')
  await cp.beforeChange(sid, join(dir, 'c.txt'))
  writeFileSync(join(dir, 'c.txt'), 'c1')
  await cp.sealChanges(sid)
  const first = cp.listCheckpoints(sid)[0].id

  // свой файл внутри папки Дипи
  const mine = join(dir, 'sub', 'mine.txt')
  writeFileSync(mine, 'моё')
  let report = await cp.restoreCheckpoint(sid, first)
  assert.equal(report.ok, false)
  assert.equal(report.failed[0].path, mine)
  assert.match(report.error, /mine\.txt появился после правки Дипи/)
  assert.equal(read(mine), 'моё')
  assert.equal(read(join(dir, 'a.txt')), 'a1')
  rmSync(mine)

  // изменённый файл внутри папки
  writeFileSync(join(dir, 'a.txt'), 'a1 вручную')
  report = await cp.restoreCheckpoint(sid, first)
  assert.equal(report.failed[0].path, join(dir, 'a.txt'))
  assert.match(report.error, /a\.txt изменён после правки Дипи/)
  assert.equal(read(join(dir, 'c.txt')), 'c1')
  writeFileSync(join(dir, 'a.txt'), 'a1')

  // правки Дипи в более поздних точках не мешают: папка удаляется целиком
  report = await cp.restoreCheckpoint(sid, first)
  assert.equal(report.ok, true, JSON.stringify(report))
  assert.equal(existsSync(dir), false)
})

test('folders over the check limits stop the restore', async () => {
  const dir = join(files, 'many')
  await turn('много файлов')
  await cp.beforeChange(sid, dir)
  mkdirSync(dir)
  for (let i = 0; i < 4; i += 1) writeFileSync(join(dir, `${i}.txt`), String(i))
  const saved = cp.LIMITS.treeFiles
  cp.LIMITS.treeFiles = 3
  try {
    await cp.sealChanges(sid)
    const report = await cp.restoreCheckpoint(sid, cp.listCheckpoints(sid)[0].id)
    assert.equal(report.ok, false)
    assert.match(report.error, /many папка больше 3 файлов/)
    assert.equal(readdirSync(dir).length, 4)
  } finally {
    cp.LIMITS.treeFiles = saved
  }
})

test('risk: changes inside the chat workspace never ask', () => {
  assert.equal(risk.toolRisk('write_file', { path: 'W:\\ws\\a.txt' }, true, scratchCtx).risky, false)
  assert.equal(risk.toolRisk('edit_file', { path: 'W:\\ws\\run.bat' }, true, scratchCtx).risky, false)
  assert.equal(risk.toolRisk('file_manage', { action: 'delete', paths: ['W:\\ws\\a', 'W:\\ws\\b'] }, false, scratchCtx).risky, false)
  assert.equal(risk.toolRisk('file_manage', { action: 'move', paths: ['W:\\ws\\a'], to: 'W:\\ws\\b' }, false, scratchCtx).risky, false)
  assert.equal(risk.toolRisk('archive', { action: 'add', path: 'W:\\ws\\x.zip' }, false, scratchCtx).risky, false)
  assert.equal(risk.toolRisk('archive', { action: 'extract', path: 'W:\\ws\\x.zip', overwrite: true }, false, scratchCtx).risky, false)
  assert.equal(risk.toolRisk('convert', { output: 'W:\\ws\\exists.pdf', overwrite: true }, false, scratchCtx).risky, false)
})

test('risk: user folders ask before replacing, deleting, moving or renaming', () => {
  const del = risk.toolRisk('file_manage', { action: 'delete', paths: ['C:\\Users\\me\\Docs\\report.docx'] }, false, scratchCtx)
  assert.equal(del.risky, true)
  assert.match(del.reason, /Корзину: report\.docx/)
  const ren = risk.toolRisk('file_manage', { action: 'rename', path: 'C:\\Users\\me\\a.txt', to: 'b.txt' }, false, scratchCtx)
  assert.match(ren.reason, /переименовывает a\.txt в b\.txt/)
  assert.match(risk.toolRisk('file_manage', { action: 'move', paths: ['C:\\a', 'C:\\b'], to: 'D:\\x' }, false, scratchCtx).reason, /2 пути/)
  assert.equal(risk.toolRisk('file_manage', { action: 'copy', paths: ['C:\\a'], to: 'D:\\x' }, false, scratchCtx).risky, false)
  assert.equal(risk.toolRisk('file_manage', { action: 'copy', paths: ['C:\\a'], to: 'D:\\x', overwrite: true }, false, scratchCtx).risky, true)
  assert.equal(risk.toolRisk('file_manage', { action: 'mkdir', path: 'C:\\new' }, false, scratchCtx).risky, false)
  assert.match(risk.toolRisk('archive', { action: 'add', path: 'C:\\Users\\me\\pack.zip' }, false, scratchCtx).reason, /pack\.zip/)
  assert.match(risk.toolRisk('archive', { action: 'create', path: 'C:\\exists.zip', overwrite: true }, false, scratchCtx).reason, /exists\.zip/)
  assert.equal(risk.toolRisk('archive', { action: 'create', path: 'C:\\fresh.zip', overwrite: true }, false, scratchCtx).risky, false)
  assert.equal(risk.toolRisk('archive', { action: 'extract', path: 'C:\\a.zip' }, false, scratchCtx).risky, false)
  assert.match(risk.toolRisk('convert', { output: 'C:\\exists.pdf', overwrite: true }, false, scratchCtx).reason, /exists\.pdf/)
  assert.equal(risk.toolRisk('convert', { output: 'C:\\exists.pdf' }, false, scratchCtx).risky, false)
})

test('risk: run_code asks unless JavaScript runs in the sandbox without extra write folders', () => {
  assert.equal(risk.toolRisk('run_code', { language: 'javascript', code: '1' }, false, { sandbox: true }).risky, false)
  assert.equal(risk.toolRisk('run_code', { code: '1' }, false, { sandbox: true }).risky, false)
  assert.match(risk.toolRisk('run_code', { language: 'javascript', code: '1', write: ['C:\\out'] }, false, { sandbox: true }).reason, /пишет в C:\\out/)
  assert.match(risk.toolRisk('run_code', { language: 'javascript', code: '1' }, false, { sandbox: false }).reason, /без песочницы/)
  assert.match(risk.toolRisk('run_code', { language: 'python', code: '1' }, false, { sandbox: true }).reason, /Python/)
  assert.match(risk.toolRisk('run_code', { language: 'powershell', code: '1' }, false, { sandbox: true }).reason, /PowerShell/)
})

test('risk: undo list is free, undo restore asks', () => {
  assert.equal(risk.toolRisk('undo', { action: 'list' }).risky, false)
  assert.equal(risk.toolRisk('undo', { action: 'restore' }).risky, true)
  assert.equal(risk.toolRisk('project', { action: 'set', path: 'C:\\p' }).risky, false)
})
