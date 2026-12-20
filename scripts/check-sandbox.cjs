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
