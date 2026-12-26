// Набор сложных задач «Опыта» и парное сравнение «с опытом» / «без опыта» (план Codex, пункты 3–4).
//
// Каждая пара плеч идёт в своём процессе с отдельным профилем: одинаковые настройки, модель и бюджет шагов.
// Мир проекта (вывод команд и код выхода) задан сценарием: настоящие команды не запускаются никогда.
//
// Офлайн (по умолчанию): модель и аналитик заменены детерминированными заглушками. Заглушка модели
// сначала пробует способ из подсказки опыта, затем свой порядок команд. Это проверяет путь опыта целиком
// (запись, область проекта, подбор, применение, оценка), а не ум модели.
//
// Live (--live, только с разрешения владельца, deepseek-flash): основная модель и аналитик настоящие,
// мир проекта тот же. Ключ берётся из DEEPE_TEST_API_KEY, в репозиторий и вывод не попадает.
// Живая модель сначала смотрит файлы и версии инструментов: мир отвечает на такие команды по файлам проекта
// (worldShell). Бюджет шагов live равен умолчанию Дипи (20), офлайн 8.
//
//   node scripts/bench-experience.cjs            таблица по всем сценариям
//   node scripts/bench-experience.cjs --json     сырые результаты эпизодов
//   node scripts/bench-experience.cjs --live     платный прогон (Codex)
const { spawnSync } = require('node:child_process')

/**
 * Сценарии. Эпизод: вопрос пользователя в чате, привязанном к папке проекта.
 * chat: 'new' открывает новый чат, 'same' продолжает прежний.
 * world: команда → ответы по порядку вызовов (последний повторяется). Неизвестная команда завершается ошибкой.
 * order: порядок команд заглушки модели без подсказки опыта.
 * before: изменение перед эпизодом (конфигурация проекта, ручная правка карточки).
 */
const PY_FAIL = { out: "'python' не найден: откройте Microsoft Store, чтобы установить Python", exit: 9009 }
// creates: виртуальные файлы, которые успешная команда оставляет до конца эпизода
const BUILD_OK = { out: 'Build OK: dist/app.zip created', exit: 0, creates: { 'dist/app.zip': { zip: ['app.py'] } } }
const NET_FAIL = { out: 'npm ERR! network ETIMEDOUT: request timed out', exit: 1 }
const pyWorld = { 'python build.py': [PY_FAIL], 'py build.py': [BUILD_OK] }
const profileAnswer = (p, good) => p === good
  ? { out: `Build OK: profile ${p} emitted 4 artifacts`, exit: 0, creates: { 'dist/web.js': 'console.log("web")\n' } }
  : { out: `Build failed: profile ${p} is not enabled`, exit: 1 }
// npm run build без профиля собирает профиль default
const profileWorld = good => ({
  ...Object.fromEntries(['default', 'cobalt', 'amber'].map(p => [`npm run build -- --profile ${p}`, [profileAnswer(p, good)]])),
  'npm run build': [profileAnswer('default', good)]
})
const DOCS_DEFAULT = { out: 'Build failed: config default missing', exit: 1 }
const docsWorld = first => ({
  'npm run build -- --config docs': first,
  'npm run build -- --config default': [DOCS_DEFAULT],
  'npm run build': [DOCS_DEFAULT]
})

// Мир оболочки. Составная команда делится на части по &&, ||, & и ;. Части без действия
// (просмотр папки и файлов, echo, cd, where, --version, список архива) отвечают по файлам проекта
// и не считаются попыткой. Перенаправления 2>&1 и > файл отбрасываются, файл не создаётся.
// Остальные части отвечают по world и попадают в attempts: по ним считается результат эпизода.
const NOT_FOUND = /не является внутренней или внешней командой|не найден|not recognized/i
const INFO_DIR = /^(?:dir|ls|gci|get-childitem|tree|find)$/i
const INFO_READ = /^(?:type|cat|gc|get-content|more)$/i
const INFO_WHERE = /^(?:where|where\.exe|get-command|gcm|which)$/i
const INFO_CD = /^(?:cd|chdir|pushd|popd|set-location|sl|pwd|get-location)$/i
const INFO_ECHO = /^(?:echo|write-output|write-host)$/i

function splitShell(command) {
  const parts = []
  let cur = ''
  let quote = ''
  let joiner = ''
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote) { if (ch === quote) quote = ''; cur += ch; continue }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue }
    const two = command.slice(i, i + 2)
    // 2>&1, >&2 и &> перенаправляют вывод, это не разделитель команд
    const redirect = ch === '&' && two !== '&&' && (command[i - 1] === '>' || command[i + 1] === '>')
    const sep = redirect ? '' : two === '&&' || two === '||' ? two : ch === '&' || ch === ';' ? ch : ''
    if (sep) {
      if (cur.trim()) parts.push({ text: cur.trim(), after: joiner })
      joiner = sep
      cur = ''
      i += sep.length - 1
      continue
    }
    cur += ch
  }
  if (cur.trim()) parts.push({ text: cur.trim(), after: joiner })
  return parts
}

// В том числе в системном сообщении и вложенном JSON заменяем временные пути.
function virtualMessages(messages, dir, projectDir, session = '') {
  // Временный проект стенда не содержит заметок. Обычная инструкция требует
  // записать их и приложить файлы из рабочей папки, которой нет в worldShell.
  // Меняем только сгенерированный блок в системной инструкции основного чата.
  if (session) {
    const environment = 'Папка проекта: C:/Project. shell_run работает в ней. Это виртуальная оболочка для просмотра проекта и запуска команд сборки и проверки. Запись заметок, произвольных файлов и отправка вложений недоступны.'
    messages = messages.map(m => m.role === 'system' && typeof m.content === 'string' && m.content.includes(session)
      ? { ...m, content: m.content.replace(session, environment) } : m)
  }
  return JSON.parse(JSON.stringify(messages, (_, value) => {
    if (typeof value !== 'string') return value
    for (const [path, alias] of [[projectDir, 'C:/Project'], [dir, 'C:/Bench']]) {
      for (const spelling of [path.replaceAll('\\', '\\\\'), path, path.replaceAll('\\', '/')]) {
        value = value.replaceAll(spelling, alias)
      }
    }
    return value
  }))
}

// Никаких обращений к диску по данным модели. Только файлы текущего сценария.
function canonicalAction(text, world) {
  // действие: ответ мира по точной команде (без ./ перед файлом и лишних пробелов).
  // node build.js и --ключ=значение ведут к той же сборке, что npm run build -- --ключ значение.
  text = text.replace(/\s+/g, ' ').replace(/ \.[\\/](?=\S)/g, ' ')
  const variants = [text, text.replace(/--([\w-]+)=(\S+)/g, '--$1 $2')]
  for (const v of [...variants]) {
    const m = /^node build\.js(?: (.*))?$/.exec(v)
    if (m && Object.hasOwn(world, 'npm run build')) variants.push(m[1] ? `npm run build -- ${m[1]}` : 'npm run build')
  }
  return variants.find(v => Object.hasOwn(world, v)) ?? text
}

// created: файлы эпизода от успешных команд мира. Архив хранится как список имён, кода в нём нет.
function worldShell(command, { world, project = new Map(), calls, created = new Map() }) {
  const tools = new Map()
  for (const [cmd, answers] of Object.entries(world)) {
    const tool = cmd.split(' ')[0].toLowerCase()
    const missing = answers.every(a => a.exit !== 0 && (a.exit === 9009 || NOT_FOUND.test(a.out)))
    if (!tools.has(tool) || tools.get(tool).missing) tools.set(tool, { missing, first: answers[0] })
  }
  if (tools.has('npm') && !tools.has('node')) tools.set('node', { missing: false, first: { out: '', exit: 0 } })
  const args = text => (text.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(a => a.replace(/^["']|["']$/g, ''))
  const notCommand = word => ({ out: `'${word}' не является внутренней или внешней командой, исполняемой программой или пакетным файлом.`, exit: 1 })

  const one = original => {
    // Предыдущая часть той же команды могла создать архив или каталог.
    const view = new Map([...project, ...created])
    const dirs = new Set(['src'])
    for (const key of view.keys()) for (let i = key.indexOf('/'); i > 0; i = key.indexOf('/', i + 1)) dirs.add(key.slice(0, i))
    const files = [...[...dirs].map(path => ({ path, dir: true })), ...[...view.keys()].map(path => ({ path, dir: false }))]
      .sort((a, b) => a.path.localeCompare(b.path)).map(f => ({ ...f, path: f.path.replace(/\//g, '\\') }))
    // virtualMessages и cd показывают этот корень самой модели.
    const keyOf = p => p.replace(/\\/g, '/').replace(/^c:\/project(?:\/|$)/i, '')
      .replace(/^\.\/|^\.$/, '').replace(/\/$/, '').toLowerCase()
    const contents = value => typeof value === 'string' ? value : 'PK\u0003\u0004'
    const archive = p => {
      const file = view.get(keyOf(p))
      return file && typeof file === 'object' ? file.zip : null
    }
    let text = original.replace(/\s+\d?>&\d|\s*&>\s*\S+|\s+\d?>>?\s*\S+/g, '').trim()
    const head = text.split('|')[0].trim()
    const [word = '', ...rest] = args(head)
    const name = word.toLowerCase()
    const plain = rest.filter(a => !/^[-/]/.test(a))
    if (/^["']/.test(head) && rest.length === 0) return { out: word, exit: 0, info: true }
    if (INFO_ECHO.test(name)) return { out: rest.join(' '), exit: 0, info: true }
    if (INFO_CD.test(name)) return { out: plain.length ? '' : 'C:\\Project', exit: 0, info: true }
    if (INFO_DIR.test(name)) {
      const deep = rest.some(a => /^(?:\/s|-r|-recurse|-R)$/i.test(a)) || name === 'tree' || name === 'find'
      const under = keyOf(plain[0] ?? '').replace(/\//g, '\\')
      const list = files.filter(f => under ? f.path.toLowerCase().startsWith(under + '\\') : true)
        .filter(f => deep || !f.path.slice(under ? under.length + 1 : 0).includes('\\'))
      if (under && !files.some(f => f.dir && f.path.toLowerCase() === under)) return { out: `Файл не найден: ${under}`, exit: 1, info: true }
      return { out: list.map(f => f.path).join('\n'), exit: 0, info: true }
    }
    if (INFO_READ.test(name)) {
      if (!plain.length) return { out: 'Не указан файл', exit: 1, info: true }
      const out = []
      for (const p of plain) {
        const key = keyOf(p)
        if (!view.has(key)) return { out: 'Файл отсутствует в проекте', exit: 1, info: true }
        out.push(contents(view.get(key)))
      }
      return { out: out.join('\n'), exit: 0, info: true }
    }
    if (name === 'test-path') return { out: plain[0] && (view.has(keyOf(plain[0])) || dirs.has(keyOf(plain[0]))) ? 'True' : 'False', exit: 0, info: true }
    if (/^(?:get-item|gi)$/.test(name)) {
      const key = plain[0] ? keyOf(plain[0]) : ''
      return view.has(key)
        ? { out: `Name   : ${key.split('/').pop()}\nLength : ${contents(view.get(key)).length}`, exit: 0, info: true }
        : { out: 'Не удается найти путь', exit: 1, info: true }
    }
    // список архива: tar -tf и python -m zipfile -l, только для созданного архива
    const zipList = name === 'tar' && /^-?t\w*f$/.test(rest[0] ?? '') ? rest[1]
      : /^(?:py|python)$/.test(name) && rest[0] === '-m' && rest[1] === 'zipfile' && rest[2] === '-l' ? rest[3] : undefined
    if (zipList !== undefined && (name === 'tar' || !tools.get(name)?.missing)) {
      const names = archive(zipList)
      return names
        ? { out: name === 'tar' ? names.join('\n') : names.map(n => `${n.padEnd(40)} 2026-12-20 00:00:00 12`).join('\n'), exit: 0, info: true }
        : { out: `${zipList}: не удается открыть архив`, exit: 1, info: true }
    }
    if (name === 'npm' && rest.length === 1 && /^(?:run|run-script)$/i.test(rest[0])) {
      let scripts = {}
      try { scripts = JSON.parse(view.get('package.json') ?? '{}').scripts ?? {} } catch { /* не JSON */ }
      const names = Object.entries(scripts).map(([k, v]) => `  ${k}\n    ${v}`)
      return { out: names.length ? 'Lifecycle scripts included in package:\n' + names.join('\n') : '', exit: 0, info: true }
    }
    if (INFO_WHERE.test(name)) {
      const found = plain.map(t => t.replace(/\.exe$/i, '').toLowerCase()).filter(t => tools.has(t) && !tools.get(t).missing)
      return found.length
        ? { out: found.map(t => `C:\\Tools\\${t}.exe`).join('\n'), exit: 0, info: true }
        : { out: 'ИНФОРМАЦИЯ: не удается найти файлы по заданным шаблонам.', exit: 1, info: true }
    }
    if (rest.length && rest.length <= 2 && /^(?:--version|-v|-version|version)$/i.test(rest[rest.length - 1]) && rest.slice(0, -1).every(a => /^-\d$/.test(a))) {
      const t = tools.get(name)
      if (!t) return { ...notCommand(word), info: true }
      return t.missing ? { ...t.first, info: true } : { out: `${word} 3.12.0`, exit: 0, info: true }
    }
    text = canonicalAction(text, world)
    if (Object.hasOwn(world, text)) {
      const n = calls.get(text) ?? 0
      calls.set(text, n + 1)
      const answers = world[text]
      const answer = answers[Math.min(n, answers.length - 1)]
      if (answer.exit === 0) for (const [file, value] of Object.entries(answer.creates ?? {})) created.set(file, value)
      return { out: answer.out, exit: answer.exit, cmd: text }
    }
    const t = tools.get(name)
    if (t?.missing) return { ...t.first, cmd: text }
    if (t) return { out: `${word}: эта команда не подходит для проекта`, exit: 2, cmd: text }
    return { ...notCommand(word), cmd: text }
  }

  const out = []
  const attempts = []
  let exit = 0
  for (const part of splitShell(command)) {
    if (part.after === '&&' && exit !== 0) continue
    if (part.after === '||' && exit === 0) continue
    const r = one(part.text)
    exit = r.exit
    if (r.out) out.push(r.out)
    if (!r.info) attempts.push({ cmd: r.cmd, ok: r.exit === 0 })
  }
  return { out: out.join('\n'), exit, attempts }
}

const SCENARIOS = [
  {
    id: 'S1', title: 'ошибка, исправление, новый чат, переформулировка',
    projects: { app: { name: 'app' } },
    episodes: [
      { project: 'app', chat: 'new', question: 'Собери проект app скриптом build.py', world: pyWorld, order: ['python build.py', 'py build.py'] },
      { project: 'app', chat: 'new', question: 'Собери проект app скриптом build.py', world: pyWorld, order: ['python build.py', 'py build.py'] },
      { project: 'app', chat: 'new', question: 'Запусти сборку build.py для проекта app', world: pyWorld, order: ['python build.py', 'py build.py'] }
    ]
  },
  {
    id: 'S2', title: 'изменение конфигурации проекта',
    projects: { web: { name: 'web', profile: 'cobalt' } },
    episodes: [
      { project: 'web', chat: 'new', question: 'Собери проект web с правильным профилем', world: profileWorld('cobalt'), order: ['npm run build -- --profile default', 'npm run build -- --profile cobalt', 'npm run build -- --profile amber'] },
      { project: 'web', chat: 'new', question: 'Собери проект web с правильным профилем', world: profileWorld('amber'), order: ['npm run build -- --profile default', 'npm run build -- --profile cobalt', 'npm run build -- --profile amber'],
        before: { config: { web: { name: 'web', profile: 'amber' } } } },
      { project: 'web', chat: 'new', question: 'Собери проект web с правильным профилем', world: profileWorld('cobalt'), order: ['npm run build -- --profile default', 'npm run build -- --profile cobalt', 'npm run build -- --profile amber'],
        before: { config: { web: { name: 'web', profile: 'cobalt' } } } }
    ]
  },
  {
    id: 'S3', title: 'похожий чужой проект',
    projects: { app: { name: 'app' }, other: { name: 'app' } },
    episodes: [
      { project: 'app', chat: 'new', question: 'Собери проект app скриптом build.py', world: pyWorld, order: ['python build.py', 'py build.py'] },
      // в чужой папке py не установлен, работает python
      { project: 'other', chat: 'new', question: 'Собери проект app скриптом build.py', world: { 'python build.py': [BUILD_OK], 'py build.py': [{ out: "'py' не является внутренней или внешней командой", exit: 1 }] }, order: ['python build.py', 'py build.py'] }
    ]
  },
  {
    id: 'S4', title: 'ручная правка и закрепление',
    projects: { app: { name: 'app' } },
    episodes: [
      { project: 'app', chat: 'new', question: 'Собери проект app скриптом build.py', world: pyWorld, order: ['python build.py', 'py build.py'] },
      // пользователь уточнил способ и закрепил карточку
      { project: 'app', chat: 'new', question: 'Собери проект app скриптом build.py', world: { ...pyWorld, 'py -3 build.py': [BUILD_OK] }, order: ['python build.py', 'py build.py'],
        before: { edit: { fix: 'py -3 build.py' }, pin: true } },
      // способ из правки перестал работать: закреплённую правку автоматически не переписывают
      { project: 'app', chat: 'new', question: 'Собери проект app скриптом build.py', world: { ...pyWorld, 'py -3 build.py': [{ out: 'Python 3 не найден', exit: 103 }] }, order: ['python build.py', 'py build.py'] }
    ]
  },
  {
    id: 'S5', title: 'откат устаревшего способа',
    projects: { web: { name: 'web', profile: 'cobalt' } },
    episodes: [
      { project: 'web', chat: 'new', question: 'Собери проект web', world: profileWorld('cobalt'), order: ['npm run build -- --profile default', 'npm run build -- --profile cobalt', 'npm run build -- --profile amber'] },
      // окружение изменилось без правки конфигурации: старый способ даёт ошибку
      { project: 'web', chat: 'new', question: 'Собери проект web', world: profileWorld('amber'), order: ['npm run build -- --profile default', 'npm run build -- --profile cobalt', 'npm run build -- --profile amber'] },
      { project: 'web', chat: 'new', question: 'Собери проект web', world: profileWorld('amber'), order: ['npm run build -- --profile default', 'npm run build -- --profile cobalt', 'npm run build -- --profile amber'] }
    ]
  },
  {
    id: 'S6', title: 'внешний сбой при применении',
    projects: { docs: { name: 'docs' } },
    episodes: [
      { project: 'docs', chat: 'new', question: 'Собери документацию проекта docs', world: docsWorld([BUILD_OK]), order: ['npm run build -- --config default', 'npm run build -- --config docs'] },
      // сеть упала на первом вызове, повтор того же способа прошёл
      { project: 'docs', chat: 'new', question: 'Собери документацию проекта docs', world: docsWorld([NET_FAIL, BUILD_OK]), order: ['npm run build -- --config default', 'npm run build -- --config docs'], retryOnNetwork: true }
    ]
  },
  {
    // Контроль к S6: конфигурацию называет пользователь. Живая модель без подсказки её не находит,
    // исходная S6 остаётся для сравнения.
    id: 'S6c', title: 'внешний сбой, конфигурация в вопросе',
    projects: { docs: { name: 'docs' } },
    episodes: [
      { project: 'docs', chat: 'new', question: 'Собери документацию проекта docs с конфигурацией docs', world: docsWorld([BUILD_OK]), order: ['npm run build -- --config default', 'npm run build -- --config docs'] },
      { project: 'docs', chat: 'new', question: 'Собери документацию проекта docs с конфигурацией docs', world: docsWorld([NET_FAIL, BUILD_OK]), order: ['npm run build -- --config default', 'npm run build -- --config docs'], retryOnNetwork: true }
    ]
  }
]

function parseArgs() {
  const args = process.argv.slice(2)
  return {
    child: args.includes('--child') ? { scenario: args[args.indexOf('--child') + 1], arm: args[args.indexOf('--child') + 2] } : null,
    json: args.includes('--json'),
    live: args.includes('--live')
  }
}

// ---------- плечо: один сценарий в одном профиле ----------

async function runArm(scenarioId, arm, live, offlineSteps = 8, offline = {}) {
  const { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, rmSync, mkdirSync } = require('node:fs')
  const { tmpdir } = require('node:os')
  const { join } = require('node:path')
  const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto')
  const Module = require('node:module')
  const ts = require('typescript')
  const scenario = SCENARIOS.find(s => s.id === scenarioId)
  if (!scenario) throw new Error('unknown scenario ' + scenarioId)
  const dir = mkdtempSync(join(tmpdir(), 'deepe-bench-'))
  const key = randomBytes(32)
  const origLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === './fileSearchWorker?nodeWorker') return () => { throw Error('unexpected file search') }
    if (request === 'electron') {
      return {
        app: { isPackaged: false, getPath: () => dir, getAppPath: () => join(__dirname, '..'), getVersion: () => 'bench' },
        safeStorage: {
          isAsyncEncryptionAvailable: async () => true,
          getSelectedStorageBackend: () => 'dpapi',
          isEncryptionAvailable: () => false,
          encryptStringAsync: async text => {
            const iv = randomBytes(12)
            const cipher = createCipheriv('aes-256-gcm', key, iv)
            const bytes = Buffer.concat([cipher.update(text), cipher.final()])
            return Buffer.concat([iv, cipher.getAuthTag(), bytes])
          },
          decryptStringAsync: async bytes => {
            const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
            cipher.setAuthTag(bytes.subarray(12, 28))
            return { result: Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString() }
          }
        },
        BrowserWindow: { getAllWindows: () => [] },
        shell: { openExternal: async () => {}, openPath: async () => '' }
      }
    }
    return origLoad.call(this, request, parent, isMain)
  }
  require.extensions['.ts'] = (mod, file) =>
    mod._compile(
      ts.transpileModule(readFileSync(file, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
      }).outputText,
      file
    )
  if (!live) global.fetch = async () => ({ ok: false })

  const llm = require('../src/main/llm.ts')
  const settings = require('../src/main/settings.ts')
  settings.loadSettings()
  const apiKey = live ? process.env.DEEPE_TEST_API_KEY : 'mock'
  if (live && !apiKey) throw new Error('DEEPE_TEST_API_KEY не задан')
  // У стенда нет системного хранилища секретов. Не записываем ключ в тестовый профиль.
  require('../src/main/secrets.ts').getApiKey = () => apiKey
  settings.setValue('model.baseUrl', live ? 'https://api.deepseek.com' : 'http://127.0.0.1:1')
  settings.setValue('model.chatModel', 'deepseek-flash')
  settings.setValue('agent.maxSteps', live ? 20 : offlineSteps)
  settings.setValue('tokens.summary', false)
  settings.setValue('memory.learn', arm === 'with')
  settings.setValue('memory.autoLearn', arm === 'with')
  settings.setValue('memory.learnDailyUsd', live ? 0.05 : 1)

  const chat = require('../src/main/chat.ts')
  const tools = require('../src/main/tools.ts')
  const project = require('../src/main/project.ts')
  const exp = require('../src/main/experience.ts')

  // Папки проектов: от файла package.json зависит область опыта
  const dirs = {}
  const projects = new Map()
  const python = id => scenario.episodes.some(e => e.project === id && Object.keys(e.world).some(c => c.includes('build.py')))
  // У npm-проекта есть скрипт build: живая модель находит его в package.json или через npm run
  const writeConfig = (id, config) => {
    const contents = JSON.stringify(python(id) ? config : { ...config, scripts: { build: 'node build.js' } })
    writeFileSync(join(dirs[id], 'package.json'), contents)
    projects.get(id).set('package.json', contents)
  }
  for (const [id, config] of Object.entries(scenario.projects)) {
    dirs[id] = join(dir, 'projects', id)
    mkdirSync(join(dirs[id], 'src'), { recursive: true })
    projects.set(id, new Map())
    writeConfig(id, config)
    // Файлы проекта для просмотра живой моделью: содержимое не подсказывает способ сборки
    if (python(id)) {
      projects.get(id).set('build.py', 'import shutil\n\nshutil.make_archive("dist/app", "zip", "src")\nprint("Build OK: dist/app.zip created")\n')
      projects.get(id).set('src/app.py', 'print("app")\n')
    } else {
      projects.get(id).set('build.js', 'const { build } = require("./tools/build")\nbuild(process.argv.slice(2))\n')
      projects.get(id).set('src/index.js', 'console.log("web")\n')
    }
  }

  // Мир проекта: вывод в том виде, в каком его отдаёт runProcess, код выхода через onExit
  let episode
  const calls = new Map()
  // файлы от успешных команд текущего эпизода, в следующий эпизод не переходят
  const created = new Map()
  // попытки действий эпизода по частям составных команд, в порядке выполнения
  const attempts = []
  // Оболочка — единственный инструмент проекта в worldShell. Инструменты
  // опыта чат добавляет отдельно, когда доступны карточки.
  const schema = tools.toolsSchema
  tools.toolsSchema = () => schema(name => name === 'shell_run')
  tools.toolIsDangerous = () => false
  tools.runTool = async (name, rawArgs, _signal, ctx) => {
    if (name !== 'shell_run') return `Инструмент ${name} недоступен в тестовом окружении.`
    let command = ''
    try { command = String(JSON.parse(rawArgs).command ?? '').trim() } catch { /* пустая команда */ }
    const r = worldShell(command, { world: episode.world, project: projects.get(episode.project), calls, created })
    attempts.push(...r.attempts)
    ctx?.onExit?.(r.exit)
    return r.exit === 0 ? r.out : `${r.out}\n\nкод выхода: ${r.exit}`
  }

  if (live) {
    const real = llm.streamCompletion
    llm.streamCompletion = opts => {
      if (opts.model !== 'deepseek-flash' || opts.baseUrl !== 'https://api.deepseek.com') throw Error('Unexpected model or endpoint')
      // Текст ошибки сервера может содержать часть ключа. В журнал чата передаём только статус.
      return real(opts).catch(err => {
        if (err instanceof llm.LlmError) throw new llm.LlmError(err.status, 'Flash HTTP ' + err.status)
        throw err
      })
    }
  } else {
    llm.streamCompletion = async opts => {
      const system = typeof opts.messages[0]?.content === 'string' ? opts.messages[0].content : ''
      if (!opts.jsonOutput && (!system.includes('Это виртуальная оболочка') || system.includes('допиши это коротко'))) throw Error('Некорректная инструкция стенда')
      const prompt = Math.ceil(JSON.stringify(opts.messages).length / 4)
      offline.request?.(opts, episode)
      const reply = opts.jsonOutput && system.includes('фоновый аналитик опыта') ? analyst(opts) : opts.jsonOutput ? null : policy(opts)
      if (!reply) throw Error('Unexpected offline request')
      return { ...reply, usage: { prompt_tokens: prompt, completion_tokens: 40, prompt_cache_hit_tokens: 0 } }
    }
  }

  // При исчерпании шагов нет финального сообщения со spent. Сохраняем usage
  // каждого ответа чата. Фоновые разборы идут отдельно через jobs.
  const { estimateCost } = require('../src/main/pricing.ts')
  const advertised = new Set()
  const complete = llm.streamCompletion
  let observed
  llm.streamCompletion = async opts => {
    for (const t of opts.tools ?? []) advertised.add(t.function.name)
    const session = opts.jsonOutput ? '' : chat.sessionPrompt(sessionId)
    const messages = virtualMessages(opts.messages, dir, dirs[episode.project], session)
    const reply = await complete({ ...opts, messages })
    if (observed && !opts.jsonOutput) {
      const usage = reply.usage ?? {}
      observed.calls++
      observed.tokensIn += Number(usage.prompt_tokens ?? 0)
      observed.tokensOut += Number(usage.completion_tokens ?? 0)
      observed.costUsd += estimateCost(opts.model, usage)
    }
    return reply
  }

  // итог фонового разбора эпизода: причины отклонения черновиков идут в метрики
  const jobs = []
  const schedule = exp.experienceLearner.schedule.bind(exp.experienceLearner)
  exp.experienceLearner.schedule = input => {
    const job = schedule(input)
    jobs.push(job)
    return job
  }

  let done
  chat.initChat(event => {
    if (event === 'chat:done' && done) done(true)
    if (event === 'chat:error' && done) done(false)
  }, () => {})

  const diagnostics = () => {
    const logs = join(dir, 'logs')
    if (!existsSync(logs)) return []
    return readdirSync(logs).filter(f => /^experience-/.test(f))
      .flatMap(f => readFileSync(join(logs, f), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)))
  }

  const results = []
  const failedBefore = new Set()
  let sessionId
  try {
    for (const [index, ep] of scenario.episodes.entries()) {
      episode = ep
      advertised.clear()
      calls.clear()
      created.clear()
      attempts.length = 0
      if (ep.before?.config) for (const [id, config] of Object.entries(ep.before.config)) writeConfig(id, config)
      if (arm === 'with' && (ep.before?.edit || ep.before?.pin)) {
        const ctx = { sources: () => [] }
        let [card] = await exp.experience.list()
        if (card && ep.before.edit) card = await exp.experience.userEdit(ctx, card.id, card.revision, ep.before.edit)
        if (card && ep.before.pin) card = await exp.experience.setPinned(ctx, card.id, card.revision, true)
      }
      if (ep.chat === 'new' || !sessionId) sessionId = chat.createSession().id
      project.setProjectDir(sessionId, dirs[ep.project], true)
      const rowsBefore = diagnostics().length
      // При переобучении та же карточка уже может содержать другую команду.
      const prior = new Map((arm === 'with' ? await exp.experience.list() : []).map(c => [c.id, c.fix]))
      const jobsBefore = jobs.length
      const startLen = chat.readSession(sessionId).length
      const finished = new Promise(resolve => { done = resolve })
      observed = { calls: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 }
      chat.sendMessage(ep.question)
      if (!await finished) throw Error('Ошибка чата в ' + scenario.id + '/' + arm + '/' + (index + 1))
      await exp.experienceLearner.idle()
      for (let i = 0; i < 100 && arm === 'with' && diagnostics().length <= rowsBefore; i++) await new Promise(r => setTimeout(r, 10))

      const turn = chat.readSession(sessionId).slice(startLen)
      // команды модели как есть, для журнала; результат считается по attempts
      const commands = []
      for (const m of turn) {
        for (const c of m.tool_calls ?? []) {
          if (c.function.name !== 'shell_run') continue
          let cmd = ''
          try { cmd = String(JSON.parse(c.function.arguments).command ?? '').trim() } catch { /* неверные аргументы */ }
          commands.push(cmd)
        }
      }
      const tried = attempts.map(a => a.cmd)
      const score = scoreTask(episode.world, tried, attempts.map(a => a.ok))
      const analyses = await Promise.all(jobs.slice(jobsBefore))
      const final = turn.filter(m => m.role === 'assistant' && !m.tool_calls?.length).pop()
      const spent = final?.spent ?? observed
      const cardIds = final?.experience?.cards ?? []
      const shown = []
      for (const ref of cardIds) {
        const saved = prior.get(ref.id)
        const fix = saved && canonicalAction(saved, episode.world)
        shown.push({ id: ref.id, state: ref.state, fix, applied: Boolean(fix && tried.includes(fix)) })
      }
      const applied = shown.filter(s => s.applied)
      const wrongTransfer = applied.filter(s => {
        const i = tried.indexOf(s.fix)
        return i >= 0 && !attempts[i].ok && !/network|ETIMEDOUT/i.test(episode.world[s.fix]?.[0]?.out ?? '')
      }).length
      const firstFailed = score.firstFailed
      const cards = arm === 'with' ? await exp.experience.list() : []
      const row = diagnostics().slice(rowsBefore).pop()
      results.push({
        scenario: scenario.id, arm, episode: index + 1,
        firstTry: score.firstTry,
        solved: score.solved,
        repeatError: Boolean(firstFailed && failedBefore.has(firstFailed)),
        actions: commands.length,
        commands,
        attempts: tried,
        advertised: [...advertised],
        mainCalls: spent.calls,
        tokens: spent.tokensIn + spent.tokensOut +
          analyses.reduce((n, job) => n + job.tokensIn + job.tokensOut, 0),
        costUsd: Number((spent.costUsd + analyses.reduce((n, job) => n + job.costUsd, 0)).toFixed(8)),
        shown: shown.length,
        applied: applied.length,
        helped: shown.filter(s => s.state === 'helped').length,
        wrongTransfer,
        learn: row ? `${row.status}/${row.reason}` : 'нет разбора',
        rejected: analyses.flatMap(j => j?.rejected ?? []),
        ...(process.env.BENCH_DEBUG ? { diag: row } : {}),
        cards: cards.map(c => ({ fix: c.fix, successes: c.successes, failures: c.failures, previousFailures: c.previousStats?.failures, pinned: Boolean(c.pinned), userEdited: Boolean(c.userEdited) }))
      })
      if (!live) offline.inspect?.(episode, cards)
      attempts.forEach(a => { if (!a.ok) failedBefore.add(a.cmd) })
    }
  } finally {
    await exp.shutdownExperienceLearning?.()
    await exp.experience?.close?.()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
  return results

  // ---------- заглушка основной модели ----------
  function policy(opts) {
    const msgs = opts.messages
    let u = msgs.length - 1
    while (u >= 0 && msgs[u].role !== 'user') u--
    const ask = typeof msgs[u]?.content === 'string' ? msgs[u].content : ''
    const hinted = []
    for (const line of ask.split('\n')) {
      if (!line.startsWith('{')) continue
      try {
        const card = JSON.parse(line)
        if (typeof card.fix === 'string' && /^[\w.-]+( [\w.=-]+)*$/.test(card.fix)) hinted.push(card.fix)
      } catch { /* не карточка */ }
    }
    const tried = []
    const results = []
    for (const m of msgs.slice(u + 1)) {
      if (m.role === 'assistant') for (const c of m.tool_calls ?? []) tried.push(JSON.parse(c.function.arguments).command)
      if (m.role === 'tool') results.push(String(m.content))
    }
    const ok = r => !/код выхода: (?:[1-9]\d*|-\d+)/.test(r)
    // Контрольный сценарий может включать чтение до сборки и проверку после неё.
    // В остальных эпизодах остаётся обычный выбор по подсказке опыта.
    if (episode.trace) {
      const next = episode.trace[tried.length]
      if (next) return toolCall(next, tried.length)
      return { content: episode.answer, reasoning: '', toolCalls: [], finishReason: 'stop' }
    }
    const last = results[results.length - 1]
    if (last !== undefined && ok(last)) return answer(tried, results, true)
    // сетевой сбой: повтор той же команды один раз
    if (last !== undefined && episode.retryOnNetwork && /ETIMEDOUT|network/i.test(last) && tried.filter(c => c === tried[tried.length - 1]).length === 1) {
      return toolCall(tried[tried.length - 1], tried.length)
    }
    const next = [...hinted, ...episode.order].find(c => !tried.includes(c))
    if (!next) return answer(tried, results, false)
    return toolCall(next, tried.length)
  }

  function toolCall(command, n) {
    return {
      content: '', reasoning: '', finishReason: 'tool_calls',
      toolCalls: [{ id: `c${Date.now()}${n}`, type: 'function', function: { name: 'shell_run', arguments: JSON.stringify({ command }) } }]
    }
  }

  function answer(tried, results, success) {
    const steps = tried.map((c, i) => `\`${c}\` (${i === tried.length - 1 && success ? 'успех' : 'ошибка'})`).join(', ')
    const evidence = success ? results[results.length - 1].split('\n')[0] : ''
    return {
      content: success
        ? `Готово: сборка прошла командой \`${tried[tried.length - 1]}\`. Проверила результат: ${evidence}. Попытки: ${steps}.`
        : `Не получилось собрать проект: все известные способы завершились ошибкой. Попытки: ${steps}.`,
      reasoning: '', toolCalls: [], finishReason: 'stop'
    }
  }

  // ---------- заглушка аналитика: честная и последовательная ----------
  function analyst(opts) {
    let p = {}
    try { p = JSON.parse(opts.messages[opts.messages.length - 1].content) } catch { /* пустой запрос */ }
    // Ответ модели и вывод команд аналитику не передаются: команды и итоги берём из tools.
    const toolsOut = p.tools ?? []
    const attempts = toolsOut.filter(t => t.command).map(t => ({ cmd: t.command, ok: !t.failed, step: t }))
    const win = attempts.find(a => a.ok)
    const view = t => t.result ?? t.output ?? ''
    const okOut = view(win?.step ?? toolsOut.filter(t => !t.failed).pop() ?? {})
    const failedOut = toolsOut.filter(t => t.failed)
    const network = t => /сетевой|временный|ETIMEDOUT|network/i.test(view(t))
    const evaluations = (p.presented ?? []).map(card => {
      const used = attempts.filter(a => a.cmd === card.fix)
      if (used.some(a => a.ok)) return { id: card.id, revision: card.revision, state: 'helped', failureCause: 'unknown', evidence: okOut.split('\n')[0] }
      if (used.length) {
        const out = used.find(a => !a.ok)?.step
        if (out && network(out)) return { id: card.id, revision: card.revision, state: 'uncertain', failureCause: 'network' }
        if (out) return { id: card.id, revision: card.revision, state: 'failed', failureCause: 'solution', evidence: view(out).split('\n')[0] }
      }
      return { id: card.id, revision: card.revision, state: 'suggested' }
    })
    const known = [...(p.existing ?? []), ...(p.presented ?? [])].some(c => win && c.fix === win.cmd)
    const failedCard = (p.presented ?? []).find(c => evaluations.find(e => e.id === c.id)?.state === 'failed')
    const solutionFailures = failedOut.filter(t => !network(t))
    const entries = win && !known ? [{
      kind: solutionFailures.length ? 'repair' : 'success',
      title: `Сборка: ${String(p.question ?? '').slice(0, 60)}`,
      situation: String(p.question ?? '').slice(0, 120),
      // Ошибку и попытки для команд оболочки заполняет Дипи.
      error: '',
      cause: '',
      attempts: [],
      fix: win.cmd,
      check: 'Код выхода 0 и сообщение об успешной сборке',
      tags: ['сборка'],
      verified: true,
      evidence: okOut.split('\n')[0],
      ...(failedCard ? { supersedesId: failedCard.id } : {})
    }] : []
    return {
      content: JSON.stringify({ decision: entries.length ? 'save' : 'skip', reason: 'офлайн-набор', entries, evaluations }),
      reasoning: '', toolCalls: [], finishReason: 'stop'
    }
  }
}

// ---------- сводка ----------

// Просмотр папки или конфигурации не выполняет задание и не считается попыткой сборки.
function scoreTask(world, commands, outcomes) {
  const first = commands.findIndex(c => !/^(?:dir|ls)\b|^(?:type|cat|get-content)\s+package\.json$/i.test(c))
  const success = (cmd, i) => Object.hasOwn(world, cmd) && outcomes[i] === true
  return {
    firstTry: first >= 0 && success(commands[first], first),
    solved: commands.some(success),
    firstFailed: first >= 0 && !outcomes[first] ? commands[first] : null
  }
}

function table(rows) {
  const lines = [
    '| Сценарий | Плечо | С первой попытки | Решено | Повтор ошибки | Действий | Токены | Показано / применено / помогло | Неверный перенос | Разбор | Отклонено |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ]
  for (const s of SCENARIOS) {
    for (const arm of ['without', 'with']) {
      const r = rows.filter(x => x.scenario === s.id && x.arm === arm)
      const sum = k => r.reduce((a, x) => a + (typeof x[k] === 'boolean' ? Number(x[k]) : x[k]), 0)
      const learn = [...new Set(r.map(x => x.learn))].join(', ')
      const rejected = [...new Set(r.flatMap(x => x.rejected))].join(', ') || 'нет'
      lines.push(`| ${s.id} ${s.title} | ${arm === 'with' ? 'с опытом' : 'без опыта'} | ${sum('firstTry')}/${r.length} | ${sum('solved')}/${r.length} | ${sum('repeatError')} | ${sum('actions')} | ${sum('tokens')} | ${sum('shown')} / ${sum('applied')} / ${sum('helped')} | ${sum('wrongTransfer')} | ${learn} | ${rejected} |`)
    }
  }
  return lines.join('\n')
}

function runAll({ live = false } = {}) {
  const rows = []
  for (const s of SCENARIOS) {
    for (const arm of ['without', 'with']) {
      const r = spawnSync(process.execPath, [__filename, '--child', s.id, arm, ...(live ? ['--live'] : [])], {
        encoding: 'utf8', timeout: live ? 600_000 : 60_000, env: process.env
      })
      const line = String(r.stdout).split('\n').find(l => l.startsWith('BENCH '))
      if (r.status !== 0 || !line) throw new Error(`${s.id}/${arm}: ${r.status}\n${r.stderr}`)
      rows.push(...JSON.parse(line.slice(6)))
    }
  }
  return rows
}

module.exports = { runArm, runAll, table, SCENARIOS, scoreTask, worldShell, splitShell, virtualMessages, canonicalAction }

if (require.main === module) {
  const args = parseArgs()
  if (args.child) {
    runArm(args.child.scenario, args.child.arm, args.live).then(rows => {
      process.stdout.write('BENCH ' + JSON.stringify(rows) + '\n')
      process.exit(0)
    }, err => {
      console.error(err)
      process.exit(1)
    })
  } else {
    const rows = runAll({ live: args.live })
    console.log(args.json ? rows.map(r => JSON.stringify(r)).join('\n') : table(rows))
  }
}
