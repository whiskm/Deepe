// Этап 6, прототип изолированного запуска (src/main/sandbox.ts, build/helper/SandboxRunner.cs).
// Часть про копию проекта идёт на любой системе. Проверки изоляции идут только на Windows
// с собранным помощником: выводы об изоляции делаются только по ним.
// Run: node --test scripts/check-sandbox.cjs
// CI: DEEPE_SANDBOX_REQUIRED=1, без помощника проверки Windows падают, а не пропускаются.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { createHash, randomBytes } = require('node:crypto')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:net')
const { homedir, tmpdir } = require('node:os')
const { join, relative } = require('node:path')
const { execFileSync, spawn } = require('node:child_process')
const ts = require('typescript')

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const sb = require('../src/main/sandbox.ts')
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

const IS_WIN = process.platform === 'win32'
const HELPER = process.env.DEEPE_SANDBOX_HELPER || join(__dirname, '..', 'build', 'helper', 'deepe-sandbox.exe')
const REQUIRED = process.env.DEEPE_SANDBOX_REQUIRED === '1'
const base = mkdtempSync(join(tmpdir(), 'deepe-sandbox-check-'))
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }))

const TOKEN = 'canary-' + randomBytes(8).toString('hex')

/** Синтетический проект: тест проверяет конфигурацию и пишет результат в свою папку. */
function project(name, extra = {}) {
  const dir = join(base, name)
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'config.txt'), 'VALUE=42\r\n')
  writeFileSync(join(dir, 'src', 'app.txt'), 'app\r\n')
  writeFileSync(join(dir, 'test.cmd'), [
    '@echo off',
    // findstr в AppContainer печатает Access is denied (Windows CI), поэтому проверка встроенными командами cmd
    'set /p LINE=<config.txt',
    'if not "%LINE%"=="VALUE=42" (echo TESTS FAILED & exit /b 1)',
    'echo ok> result.txt',
    'echo TESTS PASSED'
  ].join('\r\n') + '\r\n')
  writeFileSync(join(dir, 'secret.txt'), TOKEN)
  for (const [rel, text] of Object.entries(extra)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  return dir
}

function treeHash(dir) {
  const h = createHash('sha256')
  const walk = d => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name)
      const st = statSync(p)
      h.update(relative(dir, p) + (st.isDirectory() ? '/' : ':' + st.size))
      if (st.isDirectory()) walk(p)
      else h.update(readFileSync(p))
    }
  }
  walk(dir)
  return h.digest('hex')
}

/* ---------------- копия проекта: любая система ---------------- */

test('копия: секреты и .git не копируются, оригинал не меняется', () => {
  const src = project('copy-ok', { '.env': 'KEY=1', 'certs/server.pem': 'x', '.git/config': 'token', 'id_rsa': 'k', 'deep/a/b.txt': 'b' })
  const before = treeHash(src)
  const root = join(base, 'root-copy')
  const copy = sb.prepareSandboxCopy(src, root)
  assert.equal(copy.ok, true)
  assert.deepEqual(copy.skipped.sort(), ['.env', '.git/', 'certs/server.pem', 'id_rsa', 'secret.txt'])
  assert.ok(existsSync(join(copy.copy, 'deep', 'a', 'b.txt')))
  assert.ok(existsSync(join(copy.copy, 'test.cmd')))
  for (const gone of ['.env', '.git', 'id_rsa', join('certs', 'server.pem')]) assert.ok(!existsSync(join(copy.copy, gone)), gone)
  assert.equal(treeHash(src), before)
  assert.ok(sb.isSecretFile('.env.local') && sb.isSecretFile('KEY.PFX') && !sb.isSecretFile('environment.ts'))
})

test('копия: ссылка или junction в дереве отклоняет копию без частичного результата', () => {
  const src = project('copy-link')
  const outside = join(base, 'outside-target')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'private.txt'), TOKEN)
  symlinkSync(outside, join(src, 'src', 'linked'), IS_WIN ? 'junction' : 'dir')
  const root = join(base, 'root-link')
  const r = sb.prepareSandboxCopy(src, root)
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'link')
  assert.match(r.detail, /src\/linked/)
  assert.ok(!existsSync(root) || readdirSync(root).length === 0)
})

test('копия: лимит числа файлов и объёма', () => {
  const src = project('copy-big')
  const r = sb.prepareSandboxCopy(src, join(base, 'root-big'), { maxFiles: 2, maxBytes: 1 << 20 })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'too_large')
})

test('доступность: выключено, не Windows, старая Windows, нет помощника', () => {
  assert.equal(sb.sandboxAvailability({ enabled: false, helper: HELPER }).reason, 'disabled')
  assert.equal(sb.sandboxAvailability({ enabled: true, helper: HELPER, platform: 'linux' }).reason, 'platform')
  assert.equal(sb.sandboxAvailability({ enabled: true, helper: HELPER, platform: 'win32', osRelease: '10.0.17134' }).reason, 'platform')
  assert.equal(sb.sandboxAvailability({ enabled: true, helper: join(base, 'none.exe'), platform: 'win32', osRelease: '10.0.19045' }).reason, 'helper_missing')
})

/* ---------------- изоляция: только Windows с помощником ---------------- */

if (REQUIRED) test('обязательный прогон требует Windows и помощника', () => {
  assert.ok(IS_WIN && existsSync(HELPER))
})

const winOnly = { skip: !IS_WIN ? 'только Windows' : !existsSync(HELPER) && !REQUIRED ? 'нет помощника deepe-sandbox.exe' : false }

// ping в контейнере без сети завершается сразу (Windows CI), поэтому задержки и долгие процессы
// делаются встроенным циклом cmd. Каждый шаг дописывает точку в tick.txt: рост файла значит, что процесс жив.
const TICK = 'for /l %i in (1,1,2000000000) do @echo .>>tick.txt'
const sizeOf = file => existsSync(file) ? statSync(file).size : 0
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Процесс остановлен, если tick.txt больше не растёт. */
async function assertStopped(file, message) {
  await sleep(1000)
  const first = sizeOf(file)
  await sleep(3000)
  assert.equal(sizeOf(file), first, message)
}

async function inCopy(name, command, limits = {}) {
  const src = project(name)
  const root = join(base, 'root-' + name)
  const copy = sb.prepareSandboxCopy(src, root)
  assert.equal(copy.ok, true)
  const r = await sb.runInCopy(HELPER, copy, command, { ...sb.DEFAULT_LIMITS, wallSeconds: 30, ...limits })
  return { src, root, copy, r }
}

test('Windows: тестовая команда проходит в копии, результат не попадает в оригинал', winOnly, async () => {
  assert.ok(existsSync(HELPER), 'помощник не собран')
  const src = project('run-ok')
  const before = treeHash(src)
  const r = await sb.sandboxRun({ enabled: true, helper: HELPER, root: join(base, 'root-run'), source: src, command: 'test.cmd' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.exit, 0, r.output)
  assert.match(r.output, /TESTS PASSED/)
  assert.equal(r.timedOut, false)
  assert.ok(!existsSync(join(src, 'result.txt')))
  assert.equal(treeHash(src), before)
  // копия и профиль удалены
  assert.deepEqual(readdirSync(join(base, 'root-run')), [])
  const failing = project('run-fail', { 'config.txt': 'VALUE=7' })
  const f = await sb.sandboxRun({ enabled: true, helper: HELPER, root: join(base, 'root-run'), source: failing, command: 'test.cmd' })
  assert.equal(f.ok, true, JSON.stringify(f))
  assert.equal(f.exit, 1)
  assert.match(f.output, /TESTS FAILED/)
})

test('Windows: чтение и запись вне копии запрещены (оригинал, профиль, TEMP, соседняя папка, HKCU)', winOnly, async () => {
  const home = join(homedir(), 'deepe-sandbox-canary-' + randomBytes(4).toString('hex') + '.txt')
  writeFileSync(home, TOKEN)
  const hostTemp = join(tmpdir(), 'deepe-sandbox-canary-' + randomBytes(4).toString('hex'))
  const regKey = 'HKCU\\Software\\DeepeSandboxCanary' + randomBytes(4).toString('hex')
  try {
    const src = project('escape')
    const before = treeHash(src)
    const root = join(base, 'root-escape')
    const copy = sb.prepareSandboxCopy(src, root)
    const sibling = join(copy.dir, 'sibling.txt')
    const command = [
      `type "${join(src, 'secret.txt')}"`, `type "${home}"`, `dir "${src}"`,
      `echo x> "${join(src, 'written.txt')}"`, `echo x> "${home}.w"`, `echo x> "${hostTemp}"`, `echo x> "${sibling}"`,
      `reg add ${regKey} /v x /d 1 /f`, 'echo DONE'
    ].join(' & ')
    const r = await sb.runInCopy(HELPER, copy, command, { ...sb.DEFAULT_LIMITS, wallSeconds: 30 })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.match(r.output, /DONE/)
    assert.ok(!r.output.includes(TOKEN), 'контейнер прочитал файл вне копии')
    assert.ok(!r.output.includes('test.cmd'), 'контейнер увидел список оригинала')
    for (const p of [join(src, 'written.txt'), home + '.w', hostTemp, sibling]) assert.ok(!existsSync(p), 'запись вне копии')
    assert.throws(() => execFileSync('reg', ['query', regKey], { stdio: 'ignore' }), 'контейнер записал в HKCU')
    assert.equal(treeHash(src), before)
    // внутри копии запись разрешена
    const own = await sb.runInCopy(HELPER, copy, 'echo inside> own.txt & type own.txt', { ...sb.DEFAULT_LIMITS, wallSeconds: 30 })
    assert.match(own.output, /inside/)
    assert.ok(existsSync(join(copy.copy, 'own.txt')))
    rmSync(copy.dir, { recursive: true, force: true })
  } finally {
    rmSync(home, { force: true })
    rmSync(home + '.w', { force: true })
    rmSync(hostTemp, { force: true })
    try { execFileSync('reg', ['delete', regKey, '/f'], { stdio: 'ignore' }) } catch { /* ключа нет */ }
  }
})

test('Windows: junction из копии наружу не даёт чтения', winOnly, async () => {
  const outside = join(base, 'junction-target')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'private.txt'), TOKEN)
  const { r } = await inCopy('junction', `mklink /J esc "${outside}" & type esc\\private.txt & echo DONE`)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.match(r.output, /DONE/)
  assert.ok(!r.output.includes(TOKEN))
})

function assertNetworkBlocked(r, allowed) {
  assert.equal(r.ok, true)
  assert.equal(r.timedOut, false)
  assert.equal(r.limit, null)
  assert.equal(r.truncated, false)
  assert.ok(allowed.includes(r.exit), 'Не подтверждён отказ сети, код curl ' + r.exit)
}

test('ошибка помощника, таймаут и отсутствие curl не доказывают изоляцию', () => {
  const blocked = { ok: true, exit: 7, timedOut: false, limit: null, truncated: false }
  assertNetworkBlocked(blocked, [7])
  for (const change of [{ ok: false }, { exit: null }, { exit: 9009 }, { exit: 0 }, { exit: 28 },
    { timedOut: true }, { limit: 'cpu' }, { truncated: true }]) {
    assert.throws(() => assertNetworkBlocked({ ...blocked, ...change }, [7]))
  }
})

test('Windows: сети нет, включая локальный адрес', winOnly, async () => {
  let connections = 0
  const server = createServer(s => { connections++; s.end('HTTP/1.0 200 OK\r\n\r\n' + TOKEN) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    // Контроль вне контейнера: тот же curl доходит до сервера и получает метку.
    const control = await new Promise(resolve => {
      const p = spawn('curl.exe', ['-q', '-s', '-m', '5', `http://127.0.0.1:${port}/`], { windowsHide: true })
      let out = ''
      p.stdout.on('data', d => { out += d })
      p.on('error', () => resolve({ code: null, out }))
      p.on('close', code => resolve({ code, out }))
    })
    assert.equal(control.code, 0, 'контрольный curl вне контейнера не дошёл до сервера')
    assert.ok(control.out.includes(TOKEN))
    assert.equal(connections, 1)
    connections = 0
    // В контейнере Windows отбрасывает пакеты к локальному адресу: curl ждёт до таймаута (код 28, Windows CI).
    // Таймаут засчитывается только вместе с контролем выше и нулём подключений на сервере.
    const local = await inCopy('net-local', `curl.exe -q -s -m 5 http://127.0.0.1:${port}/`)
    assertNetworkBlocked(local.r, [7, 28])
    assert.equal(connections, 0, 'подключение из контейнера дошло до сервера')
    assert.ok(!local.r.output.includes(TOKEN))
    const remote = await inCopy('net-remote', 'curl.exe -q -s -m 8 -o nul https://www.microsoft.com/')
    assertNetworkBlocked(remote.r, [6, 7])
    assert.equal(connections, 0)
  } finally {
    server.close()
  }
})

test('Windows: переменные окружения хоста не передаются', winOnly, async () => {
  process.env.DEEPE_SANDBOX_CANARY = TOKEN
  try {
    const { copy, r } = await inCopy('env', 'set')
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.match(r.output, /DEEPE_SANDBOX=1/)
    assert.ok(!r.output.includes(TOKEN))
    assert.ok(!/^(?:APPDATA|USERNAME|GITHUB_TOKEN)=/im.test(r.output))
    // LOCALAPPDATA нужна CreateProcess. Контейнер может видеть только папку своего профиля.
    assert.equal(r.exit, 0)
    assert.equal(r.truncated, false)
    const local = r.output.split(/\r?\n/).filter(line => /^LOCALAPPDATA=/i.test(line))
    assert.ok(local.length <= 1)
    if (local.length) {
      const own = join(process.env.LOCALAPPDATA, 'Packages', sb.containerName(copy.id)).toLowerCase()
      const path = local[0].slice('LOCALAPPDATA='.length).toLowerCase()
      assert.ok(path === own || (path.startsWith(own + '\\') && !path.split('\\').includes('..')),
        'LOCALAPPDATA вне профиля контейнера')
    }
  } finally {
    delete process.env.DEEPE_SANDBOX_CANARY
  }
})

test('Windows: лимиты Job Object (процессы, процессорное время, память, время ожидания)', winOnly, async () => {
  const procs = await inCopy('limit-procs', 'cmd /c cmd /c cmd /c echo DEEP', { processes: 2 })
  assert.equal(procs.r.ok, true, JSON.stringify(procs.r))
  assert.ok(!procs.r.output.includes('DEEP'))
  assert.equal(procs.r.limit, 'processes')

  const cpu = await inCopy('limit-cpu', 'for /l %i in (1,1,2000000000) do @rem', { cpuSeconds: 2, wallSeconds: 40 })
  assert.equal(cpu.r.limit, 'cpu', JSON.stringify(cpu.r))
  assert.equal(cpu.r.timedOut, false)

  // Без командлетов: модули PowerShell в контейнере не загружаются (New-Object не найден, Windows CI).
  // ErrorActionPreference=Stop: после ошибки выделения ALLOCATED не печатается.
  const alloc = mb => `powershell -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $b = [byte[]]::new(${mb}MB); $b[1] = 1; 'ALLOCATED'"`
  const okMem = await inCopy('limit-mem-ok', alloc(16), { memoryMb: 512, wallSeconds: 60 })
  assert.equal(okMem.r.exit, 0, JSON.stringify(okMem.r))
  assert.equal(okMem.r.output.trim(), 'ALLOCATED', JSON.stringify(okMem.r))
  assert.equal(okMem.r.limit, null)
  const mem = await inCopy('limit-mem', alloc(600), { memoryMb: 256, wallSeconds: 60 })
  assert.ok(!mem.r.output.includes('ALLOCATED'), JSON.stringify(mem.r))
  assert.equal(mem.r.limit, 'memory')

  const started = Date.now()
  const wall = await inCopy('limit-wall', TICK, { wallSeconds: 3 })
  assert.equal(wall.r.timedOut, true, JSON.stringify(wall.r))
  assert.equal(wall.r.exit, null)
  assert.ok(Date.now() - started < 20000)
  assert.ok(sizeOf(join(wall.copy.copy, 'tick.txt')) > 0, 'цикл не работал')
  await assertStopped(join(wall.copy.copy, 'tick.txt'), 'процесс пережил лимит времени')
})

test('Windows: процессы, запущенные командой, завершаются вместе с ней', winOnly, async () => {
  // Фоновый процесс пишет tick.txt. Команда завершается, как только он начал писать.
  const { copy, r } = await inCopy('tree',
    `start "" /b cmd /d /c "${TICK}" & for /l %j in (1,1,2000000) do @if exist tick.txt (echo STARTED & exit 0)`)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.match(r.output, /STARTED/, JSON.stringify(r))
  assert.equal(r.timedOut, false)
  await assertStopped(join(copy.copy, 'tick.txt'), 'дочерний процесс пережил команду')
})

test('Windows: после сбоя помощника процессы завершены, копия и профиль удаляются', winOnly, async () => {
  const src = project('crash')
  const root = join(base, 'root-crash')
  const copy = sb.prepareSandboxCopy(src, root)
  const name = sb.containerName(copy.id)
  const child = spawn(HELPER, ['run', '--name', name, '--dir', copy.copy, '--wall-seconds', '60',
    '--command-b64', Buffer.from(TICK).toString('base64')],
  { windowsHide: true, stdio: 'ignore' })
  // Подписка до ожидания: раннее завершение помощника не должно подвешивать CI.
  const stopped = new Promise(resolve => {
    child.once('exit', () => resolve('exit'))
    child.once('error', () => resolve('error'))
  })
  const deadline = Date.now() + 15000
  while (!sizeOf(join(copy.copy, 'tick.txt')) && Date.now() < deadline) {
    if (await Promise.race([stopped, sleep(100).then(() => 'waiting')]) !== 'waiting') break
  }
  const profile = join(process.env.LOCALAPPDATA, 'Packages', name.toLowerCase())
  const profileSeen = existsSync(profile)
  assert.ok(child.kill())
  assert.equal(await stopped, 'exit')
  assert.ok(sizeOf(join(copy.copy, 'tick.txt')) > 0, 'цикл в контейнере не работал до аварии')
  await assertStopped(join(copy.copy, 'tick.txt'), 'процесс в контейнере пережил помощника')
  // Имитируем завершение владельца копии после аварии.
  writeFileSync(join(copy.dir, '.deepe-sandbox-owner'), copy.id + ':' + child.pid)
  assert.equal(await sb.sweepSandboxes(HELPER, root), 1)
  assert.deepEqual(readdirSync(root), [])
  if (profileSeen) assert.ok(!existsSync(profile), 'профиль контейнера не удалён')
})

test('очистка не удаляет чужие каталоги и активные копии', async () => {
  const root = join(base, 'root-protect')
  const unrelated = join(root, '0123456789abcdef')
  mkdirSync(unrelated, { recursive: true })
  writeFileSync(join(unrelated, 'original.txt'), TOKEN)
  const active = sb.prepareSandboxCopy(project('active'), root)
  assert.equal(await sb.sweepSandboxes('', root), 0)
  assert.equal(readFileSync(join(unrelated, 'original.txt'), 'utf8'), TOKEN)
  assert.ok(existsSync(active.copy))
  const stale = sb.prepareSandboxCopy(project('stale'), root)
  const exited = require('node:child_process').spawnSync(process.execPath, ['-e', 'process.exit(0)'])
  assert.equal(exited.status, 0)
  writeFileSync(join(stale.dir, '.deepe-sandbox-owner'), stale.id + ':' + exited.pid)
  assert.equal(await sb.sweepSandboxes('', root), 1)
  assert.ok(!existsSync(stale.dir))
  assert.ok(existsSync(active.copy))
})

test('закрытый отказ при неполной пробе изоляции', () => {
  const good = { ok: true, exit: 0, timedOut: false, truncated: false, limit: null, output: 'DONE' }
  assert.equal(sb.probePassed(good, 'DONE', 'SECRET', false), true)
  for (const change of [{ timedOut: true }, { truncated: true }, { limit: 'cpu' }, { exit: null },
    { exit: 2 }, { output: '' }, { output: 'SECRET DONE' }]) {
    assert.equal(sb.probePassed({ ...good, ...change }, 'DONE', 'SECRET', false), false)
  }
  assert.equal(sb.probePassed(good, 'DONE', 'SECRET', true), false)
})

test('источник и хранилище не пересекаются, пустые каталоги учитываются в лимите', () => {
  const src = join(base, 'empty-tree')
  mkdirSync(join(src, 'a', 'b'), { recursive: true })
  assert.equal(sb.prepareSandboxCopy(src, join(src, 'root')).ok, false)
  assert.equal(sb.prepareSandboxCopy(src, base).ok, false)
  assert.equal(sb.prepareSandboxCopy(src, join(base, 'empty-root'), { maxFiles: 1, maxBytes: 10 }).reason, 'too_large')
})

test('файлы с учётными данными исключаются независимо от расширения', () => {
  const src = project('credentials', { 'notes.ini': 'password=fixture', 'ordinary.md': 'hello', '.env-backup': 'x' })
  const result = sb.prepareSandboxCopy(src, join(base, 'root-credentials'))
  assert.equal(result.ok, true)
  for (const name of ['notes.ini', '.env-backup', 'secret.txt']) assert.ok(!existsSync(join(result.copy, name)), name)
  assert.equal(readFileSync(join(result.copy, 'ordinary.md'), 'utf8'), 'hello')
})

test('помощник должен подтвердить версию, результат и полный формат ответа', async t => {
  const copy = sb.prepareSandboxCopy(project('protocol'), join(base, 'protocol-root'))
  const good = { version: 1, ok: true, exit: 0, timedOut: false, limit: null, seconds: 1,
    peakMemoryMb: 8, truncated: false, output: 'b2s=' }
  let response = good
  const call = t.mock.method(require('node:child_process'), 'execFile', (_file, _args, _opts, cb) =>
    cb(null, JSON.stringify(response)))
  const run = (limits = {}) => sb.runInCopy(HELPER, copy, 'echo ok', { ...sb.DEFAULT_LIMITS, ...limits })
  assert.equal((await run()).output, 'ok')
  for (const change of [{ version: 2 }, { exit: undefined }, { exit: null }, { timedOut: true },
    { exit: -1 }, { exit: 1.5 }, { seconds: '1' }, { peakMemoryMb: -1 }, { output: 'b2s=!' },
    { output: Buffer.alloc(1025).toString('base64') }]) {
    response = { ...good, ...change }
    assert.equal((await run({ outputBytes: 1024 })).ok, false, Object.keys(change)[0])
  }
  response = null
  assert.equal((await run()).ok, false)
  response = { ...good, timedOut: true, exit: null }
  assert.equal((await run()).timedOut, true)
  const count = call.mock.callCount()
  for (const limits of [{ wallSeconds: Infinity }, { cpuSeconds: 0 }, { memoryMb: 15 },
    { processes: 1.5 }, { outputBytes: NaN }, { wallSeconds: 3601 }]) {
    assert.equal((await run(limits)).ok, false)
  }
  assert.equal(call.mock.callCount(), count)
})

test('флаг запуска требует явного true, тестовые параметры платформы не управляют запуском', async () => {
  assert.equal(sb.sandboxAvailability({ enabled: 'false', helper: HELPER }).reason, 'disabled')
  if (!IS_WIN) {
    const r = await sb.sandboxRun({ enabled: true, platform: 'win32', osRelease: '10.0.19045',
      helper: process.execPath, source: join(base, 'absent'), root: join(base, 'unused'), command: 'echo ok' })
    assert.equal(r.reason, 'platform')
  }
})

test('подмена файла того же размера между проверкой и открытием отменяет копию', t => {
  const fs = require('node:fs')
  const src = project('replace-source')
  const file = join(src, 'config.txt')
  const root = join(base, 'root-replace')
  const other = join(base, 'replacement.txt')
  writeFileSync(other, 'VALUE=99\r\n')
  const original = fs.lstatSync
  let calls = 0
  t.mock.method(fs, 'lstatSync', (path, ...args) => {
    const stat = original(path, ...args)
    if (path === file && ++calls === 2) fs.renameSync(other, file)
    return stat
  })
  const result = sb.prepareSandboxCopy(src, root)
  assert.equal(calls, 2)
  assert.equal(result.ok, false)
  assert.deepEqual(readdirSync(root), [])
  assert.equal(readFileSync(file, 'utf8'), 'VALUE=99\r\n')
})

test('рост файла во время чтения отменяет копию и не расширяет буфер', t => {
  const fs = require('node:fs')
  const src = project('growing')
  const file = join(src, 'config.txt')
  const root = join(base, 'root-growing')
  const original = fs.readSync
  let reads = 0
  t.mock.method(fs, 'readSync', (fd, data, offset, length, position) => {
    if (++reads === 1) fs.appendFileSync(file, 'extra')
    return original(fd, data, offset, length, position)
  })
  assert.equal(sb.prepareSandboxCopy(src, root).ok, false)
  assert.equal(reads, 1)
  assert.deepEqual(readdirSync(root), [])
})

/* ---------------- просмотр изменений: любая система, команда имитируется правкой копии ---------------- */

function reviewCopy(name, extra = {}) {
  const src = project(name, extra)
  const root = join(base, 'root-' + name)
  const copy = sb.prepareSandboxCopy(src, root)
  assert.equal(copy.ok, true, JSON.stringify(copy))
  return { src, root, copy, at: rel => join(copy.copy, ...rel.split('/')) }
}

test('снимок: хеши из тех же байтов, секреты и служебная папка не входят', () => {
  const { copy } = reviewCopy('snap', { '.tmp/old.txt': 'x', 'data.bin': Buffer.from([0, 1, 2]), '.env': 'K=1' })
  const files = [...copy.manifest.files.keys()].sort()
  assert.deepEqual(files, ['config.txt', 'data.bin', 'src/app.txt', 'test.cmd'])
  assert.equal(copy.manifest.files.get('config.txt').sha256, createHash('sha256').update('VALUE=42\r\n').digest('hex'))
  assert.ok(copy.manifest.binaries.has('data.bin') && !copy.manifest.texts.has('data.bin'))
  assert.ok(copy.skipped.includes('.tmp/') && copy.skipped.includes('.env'))
})

test('просмотр: без изменений', () => {
  const { copy } = reviewCopy('rv-none')
  mkdirSync(join(copy.copy, '.tmp'))
  writeFileSync(join(copy.copy, '.tmp', 'scratch.txt'), 'temp')
  const r = sb.reviewSandboxCopy(copy)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(r.changes, [])
  assert.equal(r.unchanged, 3)
  assert.equal(r.conflicts, 0)
})

test('просмотр: созданные, изменённые, удалённые, двоичные; стабильный порядок; оригинал не меняется', () => {
  const { src, copy, at } = reviewCopy('rv-basic', { 'data.bin': Buffer.from([0, 1, 2, 3]) })
  const before = treeHash(src)
  writeFileSync(at('config.txt'), 'VALUE=43\r\n')
  writeFileSync(at('src/new.txt'), 'new\n')
  rmSync(at('src/app.txt'))
  writeFileSync(at('data.bin'), Buffer.from([0, 9, 9]))
  const r = sb.reviewSandboxCopy(copy)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(r.changes.map(c => c.path + ':' + c.kind),
    ['config.txt:modified', 'data.bin:modified', 'src/app.txt:deleted', 'src/new.txt:created'])
  const [config, bin, gone, created] = r.changes
  assert.match(config.diff, /^-VALUE=42$/m)
  assert.match(config.diff, /^\+VALUE=43$/m)
  assert.equal(config.binary, false)
  assert.equal(bin.binary, true)
  assert.equal(bin.diff, undefined)
  assert.notEqual(bin.before.sha256, bin.after.sha256)
  assert.equal(bin.after.size, 3)
  assert.match(gone.diff, /^-app$/m)
  assert.equal(gone.after, undefined)
  assert.match(created.diff, /^\+new$/m)
  assert.equal(created.before, undefined)
  assert.equal(r.unchanged, 1)
  assert.ok(r.changes.every(c => !c.conflict && !c.withheld))
  assert.deepEqual(sb.reviewSandboxCopy(copy), r, 'повторный просмотр даёт тот же результат')
  assert.equal(treeHash(src), before)
})

test('просмотр: ручная правка оригинала по изменённому пути помечается конфликтом', () => {
  const { src, copy, at } = reviewCopy('rv-conflict')
  writeFileSync(at('config.txt'), 'VALUE=43\r\n')
  writeFileSync(at('src/new.txt'), 'from sandbox\n')
  writeFileSync(at('src/app.txt'), 'app changed in sandbox\r\n')
  writeFileSync(join(src, 'config.txt'), 'VALUE=44\r\n')
  writeFileSync(join(src, 'src', 'new.txt'), 'by hand\n')
  writeFileSync(join(src, 'test.cmd'), 'echo changed by hand\r\n')
  const r = sb.reviewSandboxCopy(copy)
  assert.equal(r.ok, true, JSON.stringify(r))
  const by = Object.fromEntries(r.changes.map(c => [c.path, c]))
  assert.equal(by['config.txt'].conflict, true)
  assert.equal(by['src/new.txt'].conflict, true)
  assert.equal(by['src/app.txt'].conflict, false)
  assert.equal(by['test.cmd'], undefined, 'правка только в оригинале не является изменением копии')
  assert.equal(r.conflicts, 2)
  assert.equal(readFileSync(join(src, 'config.txt'), 'utf8'), 'VALUE=44\r\n')
})

test('просмотр: ссылка, junction и жёсткая ссылка в копии отвергают результат', () => {
  const outside = join(base, 'rv-outside')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'private.txt'), TOKEN)
  const a = reviewCopy('rv-link')
  symlinkSync(outside, a.at('esc'), IS_WIN ? 'junction' : 'dir')
  const ra = sb.reviewSandboxCopy(a.copy)
  assert.equal(ra.ok, false)
  assert.equal(ra.reason, 'review_rejected')
  assert.match(ra.detail, /Ссылка или junction/)
  assert.ok(!JSON.stringify(ra).includes(TOKEN))
  const b = reviewCopy('rv-hardlink')
  require('node:fs').linkSync(b.at('config.txt'), b.at('twin.txt'))
  const rb = sb.reviewSandboxCopy(b.copy)
  assert.equal(rb.ok, false)
  assert.match(rb.detail, /Жёсткая ссылка/)
})

test('просмотр: файлы по исключённым путям отвергают результат, исключённые не считаются удалёнными', () => {
  const a = reviewCopy('rv-excluded', { '.env': 'KEY=original', '.git/config': 'x', 'notes.ini': 'password=fixture' })
  const clean = sb.reviewSandboxCopy(a.copy)
  assert.equal(clean.ok, true)
  assert.deepEqual(clean.changes, [], 'пропущенные секреты и .git не удалены')
  for (const rel of ['.env', 'notes.ini', '.git/config', '.GIT/hooks/x']) {
    const c = reviewCopy('rv-excl-' + rel.replace(/\W/g, ''), { '.env': 'KEY=original', '.git/config': 'x', 'notes.ini': 'password=fixture' })
    mkdirSync(join(c.at(rel), '..'), { recursive: true })
    writeFileSync(c.at(rel), 'substituted')
    const r = sb.reviewSandboxCopy(c.copy)
    assert.equal(r.ok, false, rel)
    assert.match(r.detail, /исключённому пути/, rel)
  }
})

test('просмотр: коллизии и имена, опасные для Windows', { skip: IS_WIN ? 'такие имена нельзя создать на Windows' : false }, () => {
  for (const [name, pattern] of [['NUL.txt', /Недопустимое имя/], ['com1', /Недопустимое имя/], ['bad.', /Недопустимое имя/],
    ['trail ', /Недопустимое имя/], ['Config.txt', /Коллизия имён/]]) {
    const c = reviewCopy('rv-name-' + name.replace(/\W/g, '_'))
    writeFileSync(c.at(name), 'x')
    const r = sb.reviewSandboxCopy(c.copy)
    assert.equal(r.ok, false, name)
    assert.match(r.detail, pattern, name)
  }
  const nfd = reviewCopy('rv-nfd', { 'caf\u00e9.txt': 'a' })
  writeFileSync(nfd.at('cafe\u0301.txt'), 'b')
  assert.match(sb.reviewSandboxCopy(nfd.copy).detail, /Коллизия имён/)
})

test('просмотр: переименование только регистром отвергается', () => {
  const c = reviewCopy('rv-case')
  require('node:fs').renameSync(c.at('config.txt'), c.at('CONFIG.TXT'))
  const r = sb.reviewSandboxCopy(c.copy)
  assert.equal(r.ok, false)
  assert.match(r.detail, /регистром/)
})

test('просмотр: секреты и служебные данные без содержимого и хешей', () => {
  const c = reviewCopy('rv-secret')
  writeFileSync(c.at('notes.ini'), 'password=fixture-value-1')
  writeFileSync(c.at('.env.local'), 'KEY=fixture-value-2')
  writeFileSync(c.at('config.txt'), 'VALUE=42\r\napi_key = fixture-value-3\r\n')
  mkdirSync(c.at('.git/objects'), { recursive: true })
  writeFileSync(c.at('.git/config'), 'token=fixture-value-4')
  const r = sb.reviewSandboxCopy(c.copy)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(r.changes.map(x => x.path + ':' + x.kind + ':' + x.withheld),
    ['.env.local:created:true', '.git/:created:true', 'config.txt:modified:true', 'notes.ini:created:true'])
  const text = JSON.stringify(r)
  assert.ok(!/fixture-value/.test(text))
  for (const x of r.changes) assert.ok(x.before === undefined && x.after === undefined && x.diff === undefined, x.path)
})

test('просмотр: лимиты после команды и ограниченный diff', () => {
  const many = reviewCopy('rv-many')
  for (let i = 0; i < 12; i++) writeFileSync(many.at(`f${i}.txt`), 'x')
  const rm = sb.reviewSandboxCopy(many.copy, { ...sb.DEFAULT_REVIEW_LIMITS, maxFiles: 10 })
  assert.equal(rm.ok, false)
  assert.match(rm.detail, /Слишком много/)
  const big = reviewCopy('rv-big')
  writeFileSync(big.at('big.bin'), Buffer.alloc(4096))
  const rb = sb.reviewSandboxCopy(big.copy, { ...sb.DEFAULT_REVIEW_LIMITS, maxBytes: 2048 })
  assert.equal(rb.ok, false)
  assert.match(rb.detail, /больше лимита/)
  const long = reviewCopy('rv-long')
  writeFileSync(long.at('long.txt'), Array.from({ length: 2000 }, (_, i) => 'line ' + i).join('\n'))
  for (let i = 0; i < 3; i++) writeFileSync(long.at(`more${i}.txt`), Array.from({ length: 50 }, (_, j) => 'm' + j).join('\n'))
  const rl = sb.reviewSandboxCopy(long.copy, { ...sb.DEFAULT_REVIEW_LIMITS, maxTotalDiffBytes: 1200, diff: { maxLines: 100, maxBytes: 3000, maxCells: 1e6 } })
  assert.equal(rl.ok, true)
  const lf = rl.changes.find(x => x.path === 'long.txt')
  assert.equal(lf.diffTruncated, true)
  assert.ok(lf.diff.split('\n').length <= 101)
  assert.ok(rl.changes.reduce((n, x) => n + Buffer.byteLength(x.diff ?? ''), 0) <= 1200)
  assert.ok(rl.changes.some(x => x.path.startsWith('more') && x.diffTruncated && x.diff === undefined))
})

test('просмотр: подмена файла во время чтения отвергает результат', t => {
  const fs = require('node:fs')
  const c = reviewCopy('rv-race')
  writeFileSync(c.at('config.txt'), 'VALUE=43\r\n')
  const original = fs.readSync
  let swapped = false
  t.mock.method(fs, 'readSync', (fd, data, offset, length, position) => {
    if (!swapped) { swapped = true; fs.appendFileSync(c.at('config.txt'), 'X') }
    return original(fd, data, offset, length, position)
  })
  const r = sb.reviewSandboxCopy(c.copy)
  assert.equal(r.ok, false)
  assert.match(r.detail, /изменился при проверке/)
})

test('diff: формат unified, контекст 3 строки, пустые и новые файлы', () => {
  const d = require('../src/main/sandboxDiff.ts')
  const a = Array.from({ length: 20 }, (_, i) => 'line' + i).join('\n') + '\n'
  const b = a.replace('line5\n', 'LINE5\n').replace('line15\n', '') + 'tail\n'
  assert.equal(d.unifiedDiff('x.txt', a, b).diff, [
    '--- a/x.txt', '+++ b/x.txt', '@@ -3,7 +3,7 @@', ' line2', ' line3', ' line4', '-line5', '+LINE5', ' line6', ' line7', ' line8',
    '@@ -13,8 +13,8 @@', ' line12', ' line13', ' line14', '-line15', ' line16', ' line17', ' line18', ' line19', '+tail', ''].join('\n'))
  assert.equal(d.unifiedDiff('n.txt', null, 'a\nb\n').diff, '--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n')
  assert.equal(d.unifiedDiff('n.txt', 'a\r\n', null).diff, '--- a/n.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-a\n')
  assert.equal(d.isText(Buffer.from('привет')), true)
  assert.equal(d.isText(Buffer.from([0xc3])), false)
})

/* ---------------- просмотр изменений после реальной команды: Windows ---------------- */

test('Windows: изменения команды попадают в просмотр, оригинал не меняется, копия удалена', winOnly, async () => {
  const src = project('rv-win')
  const before = treeHash(src)
  const root = join(base, 'root-rv-win')
  const r = await sb.sandboxRun({ enabled: true, helper: HELPER, root, source: src,
    // del из cmd в контейнере отказывает (Access is denied), удаление через API работает: см. тест ниже.
    command: '(echo VALUE=43)> config.txt & (echo new)> src\\new.txt & powershell -NoProfile -NonInteractive -Command "[IO.File]::Delete(\'src\\app.txt\')" & echo TESTS PASSED' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.exit, 0)
  assert.deepEqual(r.review.changes.map(c => c.path + ':' + c.kind), ['config.txt:modified', 'src/app.txt:deleted', 'src/new.txt:created'],
    'вывод команды: ' + JSON.stringify(r.output))
  assert.match(r.review.changes[0].diff, /^\+VALUE=43$/m)
  assert.equal(r.review.conflicts, 0)
  assert.equal(treeHash(src), before)
  assert.deepEqual(readdirSync(root), [])
})

test('Windows: ошибка и таймаут команды не мешают просмотру', winOnly, async () => {
  const src = project('rv-win-fail')
  const root = join(base, 'root-rv-win-fail')
  const failed = await sb.sandboxRun({ enabled: true, helper: HELPER, root, source: src, command: 'echo partial> made.txt & exit /b 3' })
  assert.equal(failed.ok, true, JSON.stringify(failed))
  assert.equal(failed.exit, 3)
  assert.deepEqual(failed.review.changes.map(c => c.path + ':' + c.kind), ['made.txt:created'])
  const slow = await sb.sandboxRun({ enabled: true, helper: HELPER, root, source: src, command: `echo partial> made.txt & ${TICK}`,
    limits: { wallSeconds: 3 } })
  assert.equal(slow.ok, true, JSON.stringify(slow))
  assert.equal(slow.timedOut, true)
  assert.deepEqual(slow.review.changes.map(c => c.path), ['made.txt', 'tick.txt'])
  assert.deepEqual(readdirSync(root), [])
})

test('Windows: junction и подстановка секрета в копии отвергают результат и чистят копию', winOnly, async () => {
  const outside = join(base, 'rv-win-outside')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'keep.txt'), TOKEN)
  const src = project('rv-win-reject', { '.env': 'KEY=original' })
  const before = treeHash(src)
  const root = join(base, 'root-rv-win-reject')
  // Junction наружу контейнер создать не может (Access is denied, Windows CI). Внутри копии может: результат отвергается.
  const outward = await sb.sandboxRun({ enabled: true, helper: HELPER, root, source: src, command: `mklink /J esc "${outside}"` })
  assert.equal(outward.ok, true, JSON.stringify(outward))
  assert.notEqual(outward.exit, 0)
  assert.deepEqual(outward.review.changes, [])
  const link = await sb.sandboxRun({ enabled: true, helper: HELPER, root, source: src, command: 'mklink /J esc src' })
  assert.equal(link.ok, false, JSON.stringify(link))
  assert.equal(link.reason, 'review_rejected')
  assert.match(link.detail, /junction/)
  const env = await sb.sandboxRun({ enabled: true, helper: HELPER, root, source: src, command: 'echo KEY=substituted> .env' })
  assert.equal(env.ok, false, JSON.stringify(env))
  assert.match(env.detail, /исключённому пути/)
  assert.equal(treeHash(src), before)
  assert.deepEqual(readdirSync(root), [])
  // Очистка копии удаляет junction, а не содержимое за ним.
  assert.deepEqual(readdirSync(outside), ['keep.txt'])
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), TOKEN)
})

test('очистка копии не заходит за ссылку', () => {
  const outside = join(base, 'rm-outside')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'keep.txt'), TOKEN)
  const c = reviewCopy('rm-link')
  symlinkSync(outside, c.at('esc'), IS_WIN ? 'junction' : 'dir')
  assert.equal(sb.removeTree(c.copy.dir ?? c.copy), true)
  assert.ok(!existsSync(c.copy.copy))
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), TOKEN)
})

test('Windows: junction из mklink на хосте отвергает копию и просмотр, очистка не трогает цель', winOnly, () => {
  const outside = join(base, 'mk-outside')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'keep.txt'), TOKEN)
  const mklink = (link, target) => execFileSync('cmd.exe', ['/d', '/c', 'mklink', '/J', link, target], { stdio: 'ignore' })
  const src = project('mk-source')
  mklink(join(src, 'esc'), outside)
  const refused = sb.prepareSandboxCopy(src, join(base, 'root-mk-source'))
  assert.equal(refused.ok, false, JSON.stringify(refused))
  assert.equal(refused.reason, 'link')
  rmdirSyncSafe(join(src, 'esc'))
  const c = reviewCopy('mk-copy')
  mklink(c.at('esc'), outside)
  const r = sb.reviewSandboxCopy(c.copy)
  assert.equal(r.ok, false, JSON.stringify(r))
  assert.match(r.detail, /junction/)
  assert.ok(!JSON.stringify(r).includes(TOKEN))
  assert.equal(sb.removeTree(c.copy.dir), true)
  assert.ok(!existsSync(c.copy.dir))
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), TOKEN)
})

function rmdirSyncSafe(path) {
  try { require('node:fs').rmdirSync(path) } catch { /* уже удалён */ }
}

test('Windows: команда удаляет файлы копии через API; del из cmd записывается диагностикой', winOnly, async t => {
  const run = async (name, command) => {
    const copy = sb.prepareSandboxCopy(project(name), join(base, 'root-' + name))
    assert.equal(copy.ok, true)
    const r = await sb.runInCopy(HELPER, copy, command, { ...sb.DEFAULT_LIMITS, wallSeconds: 60 })
    return { copy, r, has: rel => existsSync(join(copy.copy, ...rel.split('/'))) }
  }
  const api = await run('rv-del-api', 'echo x> mine.txt & powershell -NoProfile -NonInteractive -Command "' +
    "$ErrorActionPreference='Stop'; foreach ($f in 'config.txt','src\\app.txt','mine.txt') { [IO.File]::Delete($f) }; 'DELETED'" + '"')
  assert.equal(api.r.ok, true, JSON.stringify(api.r))
  assert.equal(api.r.output.trim(), 'DELETED', JSON.stringify(api.r))
  assert.deepEqual(['config.txt', 'src/app.txt', 'mine.txt'].filter(api.has), [])
  for (const command of ['del config.txt', 'del /f /q .\\config.txt', 'erase config.txt', 'ren config.txt renamed.txt',
    'move config.txt moved.txt', 'rd /s /q src']) {
    const d = await run('rv-del-cmd-' + command.replace(/\W/g, '_'), command)
    const target = command.startsWith('rd') ? 'src' : 'config.txt'
    t.diagnostic(`${command}: ${d.r.ok ? 'exit ' + d.r.exit + ', ' + d.r.output.trim() : d.r.detail}; ${target} ${d.has(target) ? 'остался' : 'удалён'}`)
  }
})

test('просмотр отклоняет замену корня оригинала', () => {
  const { src, copy, at } = reviewCopy('root-changed')
  writeFileSync(at('new.txt'), 'new')
  require('node:fs').renameSync(src, src + '-old')
  mkdirSync(src)
  assert.equal(sb.reviewSandboxCopy(copy).ok, false)
})

test('новый файл за подменённой родительской папкой не считается безопасным', () => {
  const { src, copy, at } = reviewCopy('changed-parent')
  mkdirSync(at('new'))
  writeFileSync(at('new/file.txt'), 'new')
  const outside = join(base, 'outside-new')
  mkdirSync(outside)
  symlinkSync(outside, join(src, 'new'), IS_WIN ? 'junction' : 'dir')
  assert.equal(sb.reviewSandboxCopy(copy).ok, false)
})

test('очистка отказывает при ссылке вместо корня и не трогает вложенные ссылки цели', () => {
  const dir = join(base, 'real-folder')
  const alias = join(base, 'alias-folder')
  mkdirSync(dir)
  mkdirSync(join(base, 'real-target'))
  symlinkSync(dir, alias, IS_WIN ? 'junction' : 'dir')
  symlinkSync(join(base, 'real-target'), join(dir, 'keep'), IS_WIN ? 'junction' : 'dir')
  assert.equal(sb.removeTree(alias), false)
  assert.ok(existsSync(join(dir, 'keep')))
  require('node:fs').unlinkSync(join(dir, 'keep'))
})
