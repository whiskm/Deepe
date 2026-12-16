/**
 * Опасно ли действие агента. Режим «Подтверждения → Только для опасных действий» спрашивает
 * только про рискованные вызовы, а не про любой вызов shell_run или write_file.
 *
 * Рискованно (спросить):
 * - скачать из интернета или установить программу (curl, Invoke-WebRequest, git clone, pip/npm/winget install…);
 * - запустить программу или скрипт (setup.exe, start, Start-Process, python script.py, msiexec…);
 * - выполнить произвольный код (Invoke-Expression, -EncodedCommand, powershell -Command);
 * - удалить, перезаписать или переместить файлы (>, Set-Content, move, ren, robocopy /mir…);
 * - изменить систему (реестр, службы, планировщик, брандмауэр, права, переменные среды, завершить процесс);
 * - создать файл, который можно запустить (.bat, .ps1, .exe…), перезаписать или изменить существующий файл (edit_file);
 * - нажать опасное сочетание клавиш (Win+R, Alt+F4, Ctrl+Shift+Esc, Shift+Delete).
 *
 * Безопасно (не спрашивать): чтение и просмотр (dir, type, git status, ipconfig, ping…), создание
 * новых текстовых файлов и папок, копирование, движение мыши, клики, ввод текста и прокрутка.
 *
 * Модуль без Electron: проверяется юнит-тестами.
 */
import { parseKey } from './keyNames'
import { plural } from './plural'

export interface Risk {
  risky: boolean
  /** почему спрашиваем: показывается в карточке подтверждения */
  reason?: string
}

const SAFE: Risk = { risky: false }
const risky = (reason: string): Risk => ({ risky: true, reason })

/** Файлы, которые Windows может запустить. */
const RUNNABLE_EXT = /\.(exe|msi|msix|appx|bat|cmd|com|scr|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|jar|reg|lnk|cpl|pif|application|gadget|inf|dll)$/i

interface Rule {
  re: RegExp
  reason: string
}

/** Правила для всей команды: ищутся в любом месте строки. */
const COMMAND_RULES: Rule[] = [
  // скачивание
  { re: /(^|[\s;&|(])(curl|wget|aria2c)(\.exe)?(\s|$)/i, reason: 'скачивает из интернета' },
  { re: /\b(invoke-webrequest|iwr|invoke-restmethod|irm|start-bitstransfer|bitsadmin)\b/i, reason: 'скачивает из интернета' },
  { re: /\bcertutil\b[^\n]*-urlcache/i, reason: 'скачивает из интернета' },
  { re: /\b(net\.webclient|download(file|string|data)(async)?)\b/i, reason: 'скачивает из интернета' },
  { re: /\bgit\s+(clone|pull|fetch|submodule)\b/i, reason: 'скачивает из интернета' },
  // установка
  { re: /\b(pip3?|py\s+-m\s+pip|python\s+-m\s+pip|npm|pnpm|yarn|npx|gem|cargo|go|dotnet)\s+(install|i|add|get|tool\s+install|exec|dlx)\b/i, reason: 'устанавливает программу или пакет' },
  { re: /\b(winget|choco|scoop)\s+(install|upgrade|uninstall|remove|import)\b/i, reason: 'устанавливает или удаляет программу' },
  { re: /\b(install|uninstall|update)-(module|package|script)\b/i, reason: 'устанавливает программу или пакет' },
  { re: /\b(add|remove)-appxpackage\b/i, reason: 'устанавливает или удаляет программу' },
  { re: /\bmsiexec\b/i, reason: 'устанавливает программу' },
  // произвольный код
  { re: /\b(invoke-expression|iex)\b/i, reason: 'выполняет произвольный код' },
  { re: /(^|\s)-(enc|encodedcommand|e)\s+[a-z0-9+/=]{16,}/i, reason: 'выполняет закодированную команду' },
  { re: /\b(powershell|pwsh)(\.exe)?\b[^\n]*\s-(c|command|file|f)\b/i, reason: 'запускает вложенную команду PowerShell' },
  { re: /\bcmd(\.exe)?\s+\/[ck]\b/i, reason: 'запускает вложенную команду' },
  { re: /\b(rundll32|regsvr32|mshta|wscript|cscript|installutil|regasm|regsvcs)\b/i, reason: 'запускает программу или скрипт' },
  { re: /\b(start-process|saps|invoke-item)\b/i, reason: 'запускает программу' },
  { re: /\b(runas|sudo|gsudo)\b|-verb\s+runas/i, reason: 'просит права администратора' },
  // удаление, перезапись, перемещение
  { re: /\b(del|erase|rd|rmdir|remove-item|clear-content|clear-recyclebin|clear-item)\b/i, reason: 'удаляет файлы' },
  { re: /(^|[\s;&|])(rm|ri)\s/i, reason: 'удаляет файлы' },
  { re: /\b(move|move-item|mv|ren|rename|rename-item)\b/i, reason: 'перемещает или переименовывает файлы' },
  { re: /\brobocopy\b[^\n]*\/(mir|purge|move|mov)\b/i, reason: 'может удалить файлы (robocopy /mir)' },
  { re: /\b(set-content|out-file|sc\.exe\s+config)\b/i, reason: 'перезаписывает файл' },
  // перенаправление в файл: > и >>, но не 2>&1 и не >nul
  { re: /(^|[^0-9>])>{1,2}\s*(?!nul\b|\$null\b|&)[^\s&|;]/i, reason: 'записывает в файл' },
  // система
  { re: /\breg(\.exe)?\s+(add|delete|import|copy|restore|load|unload)\b/i, reason: 'меняет реестр' },
  { re: /\b(set|new|remove|rename|clear)-itemproperty\b/i, reason: 'меняет реестр' },
  { re: /\bsc(\.exe)?\s+(config|stop|start|delete|create|failure)\b/i, reason: 'меняет службы Windows' },
  { re: /\b(stop|start|restart|set|new|remove|suspend)-service\b/i, reason: 'меняет службы Windows' },
  { re: /\bnet\s+(user|localgroup|share|stop|start|use|accounts)\b/i, reason: 'меняет пользователей, общий доступ или службы' },
  { re: /\bschtasks\b[^\n]*\/(create|delete|change|run)\b|\b(register|unregister|set|start)-scheduledtask\b/i, reason: 'меняет планировщик заданий' },
  // netsh … show — только просмотр
  { re: /\bnetsh\b(?![^\n]*\bshow\b)|\b(new|set|remove|enable|disable)-netfirewall/i, reason: 'меняет сеть или брандмауэр' },
  { re: /\bset-executionpolicy\b/i, reason: 'меняет политику запуска скриптов' },
  { re: /\b(set|add|remove)-mppreference\b/i, reason: 'меняет настройки антивируса' },
  { re: /\b(setx|icacls|cacls|takeown|attrib)\b/i, reason: 'меняет права, атрибуты или переменные среды' },
  { re: /\b(set-item|new-item)\s+(-path\s+)?['"]?env:/i, reason: 'меняет переменные среды' },
  { re: /\bwmic\b[^\n]*\b(call|delete|set|create)\b/i, reason: 'меняет систему через WMI' },
  { re: /\b(invoke-cimmethod|invoke-wmimethod|remove-ciminstance|set-ciminstance)\b/i, reason: 'меняет систему через WMI' },
  { re: /\bpowercfg\b[^\n]*-(change|setactive|setacvalueindex|setdcvalueindex|h)\b/i, reason: 'меняет электропитание' },
  { re: /\b(disable|enable)-(windowsoptionalfeature|computerrestore|netadapter|pnpdevice|bitlocker)\b/i, reason: 'включает или выключает компоненты Windows' },
  { re: /\b(set-date|w32tm|bcdedit|vssadmin|diskpart|format-volume|clear-disk|initialize-disk)\b/i, reason: 'меняет систему' },
  { re: /\b(shutdown|restart-computer|stop-computer|logoff)\b/i, reason: 'выключает или перезагружает компьютер' },
  { re: /\b(taskkill|stop-process|kill|pkill|killall)\b/i, reason: 'завершает программу' }
]

/** Интерпретаторы: «python script.py» запускает код, «python --version» — нет. */
const INTERPRETER = /^(python3?|py|pythonw|node|deno|bun|ruby|perl|php|java|javaw|bash|sh|wsl|lua|Rscript)(\.exe)?$/i
const VERSION_ARGS = /^(-v|-V|--version|version|-version|--help|-h|\/\?)$/

/** Первое слово каждой команды в цепочке (a && b; c | d). */
function commandHeads(command: string): string[][] {
  return command
    .split(/&&|\|\||[;&|\r\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const words = part.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
      // «& 'C:\x.exe'», «call x.bat», «. .\x.ps1» — вызов файла
      while (words.length > 0 && /^(&|call|\.|start|invoke-item|ii)$/i.test(words[0] ?? '')) words.shift()
      return words.map((w) => w.replace(/^["']|["']$/g, ''))
    })
}

/** Риск команды shell_run. */
export function shellRisk(command: string): Risk {
  const text = String(command ?? '').trim()
  if (!text) return SAFE
  for (const rule of COMMAND_RULES) if (rule.re.test(text)) return risky(rule.reason)
  // «start x» и «start "" x»: открывает программу, документ или сайт
  if (/(^|[\s;&|(])start(\s|$)/i.test(text)) return risky('запускает программу')
  for (const words of commandHeads(text)) {
    const head = words[0] ?? ''
    const name = head.split(/[\\/]/).pop() ?? head
    if (RUNNABLE_EXT.test(name)) return risky(`запускает ${name}`)
    if (/^\.[\\/]/.test(head) || /^[a-z]:[\\/]/i.test(head)) {
      // путь к файлу без расширения или с неизвестным: Windows всё равно может его запустить
      return risky(`запускает ${name || head}`)
    }
    if (INTERPRETER.test(name)) {
      const rest = words.slice(1)
      if (rest.length > 0 && !rest.every((w) => VERSION_ARGS.test(w))) return risky(`запускает код через ${name.replace(/\.exe$/i, '')}`)
    }
  }
  return SAFE
}

/** Риск write_file: запускаемые файлы и перезапись существующего. */
export function writeRisk(path: string, exists: boolean, append: boolean): Risk {
  const name = String(path ?? '').split(/[\\/]/).pop() ?? ''
  if (RUNNABLE_EXT.test(name)) return risky(`создаёт файл, который можно запустить (${name})`)
  if (/(^|[\\/])(startup|автозагрузка)([\\/]|$)/i.test(path)) return risky('пишет в автозагрузку')
  if (exists && !append) return risky(`перезаписывает существующий файл ${name}`)
  return SAFE
}

/** Риск edit_file: правка существующего файла спрашивается, как его перезапись в write_file. */
export function editRisk(path: string): Risk {
  const name = String(path ?? '').split(/[\\/]/).pop() ?? ''
  if (RUNNABLE_EXT.test(name)) return risky(`меняет файл, который можно запустить (${name})`)
  if (/(^|[\\/])(startup|автозагрузка)([\\/]|$)/i.test(path)) return risky('меняет файл в автозагрузке')
  return risky(`меняет существующий файл ${name}`)
}

/** Виртуальные коды клавиш Windows. */
const VK = { R: 0x52, X: 0x58, ESC: 0x1b, DELETE: 0x2e, F4: 0x73, L: 0x4c }

/** Риск ui_key: сочетания, которые открывают «Выполнить», закрывают окна или удаляют мимо корзины. */
export function keyRisk(vk: number, modifiers: string[]): Risk {
  const mods = new Set(modifiers.map((m) => String(m).toLowerCase()))
  if (mods.has('win') && vk === VK.R) return risky('открывает «Выполнить» (Win+R)')
  if (mods.has('win') && vk === VK.X) return risky('открывает меню администрирования (Win+X)')
  if (mods.has('ctrl') && mods.has('shift') && vk === VK.ESC) return risky('открывает диспетчер задач')
  if (mods.has('ctrl') && mods.has('alt') && vk === VK.DELETE) return risky('Ctrl+Alt+Delete')
  if (mods.has('alt') && vk === VK.F4) return risky('закрывает окно (Alt+F4)')
  if (mods.has('shift') && vk === VK.DELETE) return risky('удаляет мимо корзины (Shift+Delete)')
  return SAFE
}

/** Причина карточки при входе в управление ПК (первый ui_* или клик Пилот+ в задаче). */
export const TAKE_CONTROL = 'Дипи возьмёт управление мышью и клавиатурой (вернуть: TAB)'

/**
 * Спросить ли перед инструментом плагина. null: не спрашивать, строка: причина карточки.
 * policy: настройка «Подтверждения» (always, dangerous, never). Флаг dangerous плагина ей подчиняется:
 * при «Не спрашивать» карточек нет. Инструмент, который берёт мышь и клавиатуру (controls), спрашивает
 * как ui_*: один раз при входе в режим управления ПК, внутри режима без вопросов.
 */
export function pluginToolAsk(o: { policy: string; inPilot: boolean; controls: boolean; dangerous: boolean }): string | null {
  if (o.policy === 'never') return null
  if (o.controls) return o.inPilot ? null : TAKE_CONTROL
  if (o.policy === 'always') return ''
  return o.dangerous ? 'плагин запрашивает подтверждение этого действия' : null
}

/**
 * Риск инструмента open. Сайт, документ, картинка и папка открываются как двойным кликом: без вопроса.
 * Программа по имени или запускаемый файл (.exe, .bat, .lnk…) спрашиваются.
 */
export function openRisk(target: string): Risk {
  const t = target.trim()
  if (/^https?:\/\//i.test(t)) return SAFE
  if (/^ms-settings:/i.test(t)) return SAFE
  if (/^[a-z][a-z0-9+.-]*:(?![\\/])/i.test(t)) return risky(`открывает ссылку «${t.slice(0, 60)}» в программе`)
  const path = /^[a-z]:[\\/]|^\\\\|^\//i.test(t)
  if (!path) return risky(`запускает программу «${t.slice(0, 60)}»`)
  if (RUNNABLE_EXT.test(t)) return risky('запускает программу или скрипт')
  return SAFE
}

/** Что main знает о диске для решения о вопросе. */
export interface RiskContext {
  /** путь в рабочей папке чата: там копии вложений и результаты Дипи, правки без вопросов */
  scratch?: (path: string) => boolean
  /** есть ли путь на диске */
  exists?: (path: string) => boolean
  /** run_code: JavaScript запускается в песочнице (писать только в рабочую папку, без программ) */
  sandbox?: boolean
}

function strings(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean)
  const one = String(v ?? '').trim()
  return one ? [one] : []
}

/** Риск file_manage: в рабочей папке ничего не спрашивается; копия и новая папка спрашиваются, только если что-то заменяют. */
export function fileManageRisk(args: Record<string, unknown>, ctx: RiskContext): Risk {
  const action = String(args.action ?? '')
  const paths = [...strings(args.paths), ...strings(args.path)]
  const to = String(args.to ?? '').trim()
  const scratch = (p: string): boolean => Boolean(ctx.scratch?.(p))
  const all = (list: string[]): boolean => list.length > 0 && list.every(scratch)
  if (action === 'mkdir') return SAFE
  if (action === 'delete') return all(paths) ? SAFE : risky(`удаляет в Корзину: ${paths.map((p) => p.split(/[\\/]/).pop()).slice(0, 3).join(', ')}${paths.length > 3 ? ' …' : ''}`)
  if (action === 'copy') return args.overwrite === true && !scratch(to) ? risky('копирует с заменой существующих файлов') : SAFE
  if (action === 'rename') return all(paths) ? SAFE : risky(`переименовывает ${paths[0]?.split(/[\\/]/).pop() ?? ''} в ${to}`)
  if (action === 'move') return all(paths) && scratch(to) ? SAFE : risky(`перемещает ${plural(paths.length, 'путь', 'пути', 'путей')} в ${to}`)
  return SAFE
}

/** Риск archive: чтение и распаковка новых файлов без вопросов; замена файлов и изменение чужого архива спрашиваются. */
export function archiveRisk(args: Record<string, unknown>, ctx: RiskContext): Risk {
  const action = String(args.action ?? '')
  const path = String(args.path ?? '').trim()
  const scratch = (p: string): boolean => Boolean(ctx.scratch?.(p))
  if (action === 'extract') {
    const dest = String(args.dest ?? '').trim()
    return args.overwrite === true && !(dest ? scratch(dest) : scratch(path)) ? risky('распаковывает с заменой существующих файлов') : SAFE
  }
  if (action === 'create') return args.overwrite === true && !scratch(path) && Boolean(ctx.exists?.(path)) ? risky(`заменяет архив ${path.split(/[\\/]/).pop()}`) : SAFE
  if (action === 'add') return scratch(path) ? SAFE : risky(`дописывает файлы в архив ${path.split(/[\\/]/).pop()}`)
  return SAFE
}

/** Риск convert: новый файл без вопросов, замена существующего вне рабочей папки спрашивается. */
export function convertRisk(args: Record<string, unknown>, ctx: RiskContext): Risk {
  const output = String(args.output ?? '').trim()
  if (!output || args.overwrite !== true || ctx.scratch?.(output)) return SAFE
  return ctx.exists?.(output) ? risky(`заменяет файл ${output.split(/[\\/]/).pop()}`) : SAFE
}

/** Риск run_code: JavaScript в песочнице без вопросов, Python и PowerShell это запуск программ. */
export function runCodeRisk(args: Record<string, unknown>, ctx: RiskContext): Risk {
  const language = String(args.language ?? 'javascript')
  if (language === 'javascript' && ctx.sandbox && strings(args.write).length === 0) return SAFE
  if (language === 'javascript') return strings(args.write).length > 0 ? risky(`скрипт пишет в ${strings(args.write).join(', ')}`) : risky('запускает код JavaScript без песочницы')
  return risky(`запускает код ${language === 'python' ? 'Python' : 'PowerShell'}`)
}

/**
 * Риск вызова инструмента. exists — есть ли уже файл (для write_file; main проверяет диск).
 * Инструменты не из списка (чтение, поиск, снимок экрана, память) безопасны.
 */
export function toolRisk(name: string, args: Record<string, unknown>, exists = false, ctx: RiskContext = {}): Risk {
  const path = String(args.path ?? '')
  switch (name) {
    case 'shell_run':
      return shellRisk(String(args.command ?? ''))
    case 'write_file':
      return ctx.scratch?.(path) ? SAFE : writeRisk(path, exists, Boolean(args.append))
    case 'office_edit':
    case 'edit_file':
      return ctx.scratch?.(path) ? SAFE : editRisk(path)
    case 'file_manage':
      return fileManageRisk(args, ctx)
    case 'archive':
      return archiveRisk(args, ctx)
    case 'convert':
      return convertRisk(args, ctx)
    case 'run_code':
      return runCodeRisk(args, ctx)
    case 'undo':
      return String(args.action ?? '') === 'restore' ? risky('возвращает файлы к прежним версиям') : SAFE
    case 'ui_key': {
      // клавиша по имени («alt+f4») проверяется так же, как по коду
      const named = typeof args.key === 'string' && args.key.trim() ? parseKey(args.key) : null
      if (named && typeof named !== 'string') return keyRisk(named.vk, named.modifiers)
      return keyRisk(Number(args.vk), Array.isArray(args.modifiers) ? args.modifiers.map(String) : [])
    }
    case 'open':
      return openRisk(String(args.target ?? ''))
    default:
      return SAFE
  }
}
