/**
 * «Любопытство» — плагин Deepe.
 * Если к Дипи давно не обращались, она сама спрашивает, как дела и чем занят пользователь:
 * вопрос из списка (бесплатно), свой вопрос по контексту разговора и памяти (1 запрос)
 * или вопрос по снимку экрана (1 запрос модели зрения, только если пользователь включил «Смотреть на экран»).
 * Вопрос пишется в текущий чат как её сообщение и открывается маленький диалог.
 *
 * Настройки — на карточке плагина (вкладка «Плагины» → Настройки). Старые настройки приложения
 * (curiosity.*) переносятся при первом запуске плагина.
 */
import { definePlugin, type DeepeHost, type PluginValue } from '../../sdk'

const RETRY_MS = 60_000

/** Переменная окружения: есть только у официального плагина в главном процессе, в песочнице пусто. */
function env(name: string): string {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  return proc?.env?.[name] ?? ''
}

interface Config {
  afterMin: number
  afterMax: number
  activeMin: number
  perDay: number
  skipFullscreen: boolean
  quietHours: string
  questions: string[]
  compose: boolean
  screen: boolean
  screenShare: number
  stopWords: string
}

function lines(text: unknown): string[] {
  return String(text ?? '')
    .split(/\r?\n/)
    .map(q => q.trim())
    .filter(Boolean)
}

function inQuietHours(spec: string, now = new Date()): boolean {
  const m = /^\s*(\d{1,2}):(\d{2})\s*[-–…]\s*(\d{1,2}):(\d{2})\s*$/.exec(spec)
  if (!m) return false
  const from = Number(m[1]) * 60 + Number(m[2])
  const to = Number(m[3]) * 60 + Number(m[4])
  const t = now.getHours() * 60 + now.getMinutes()
  if (from === to) return false
  return from < to ? t >= from && t < to : t >= from || t < to
}

function hasStopWord(title: string, words: string): boolean {
  const t = title.toLowerCase()
  return words
    .split(/\r?\n|,/)
    .map(w => w.trim().toLowerCase())
    .filter(Boolean)
    .some(w => t.includes(w))
}

function pickQuestion(list: string[], last: string[]): string | null {
  if (list.length === 0) return null
  const fresh = list.filter(q => !last.includes(q))
  const pool = fresh.length > 0 ? fresh : list
  return pool[Math.floor(Math.random() * pool.length)] ?? null
}

function dayKey(now = new Date()): string {
  return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
}

const ASK_RULES =
  'Ты Дипи, дружелюбный персонаж-помощник на экране пользователя. Задай пользователю один короткий живой вопрос (до 15 слов), ' +
  'как друг, которому интересно, как у него дела. Без советов, оценок и приветствий. Только сам вопрос, по-русски, без кавычек. ' +
  'Если в контексте есть недавние сообщения разговора — вопрос должен быть по их теме, а не общий «чем занят». ' +
  'Не задавай вопрос, похожий на тот, на который в разговоре только что отвечали.'

export default definePlugin(async (host: DeepeHost) => {
  let active = true
  let timer: ReturnType<typeof setTimeout> | null = null
  let asking = false
  /** вопрос задан, ответа ещё нет: следующий не задаём, пока пользователь не напишет или не кликнет */
  let waitingReply = false
  /** когда к Дипи обращались в последний раз (сообщение, клик) */
  let lastContact = Date.now()
  /** сколько раз спросила сегодня: день и счёт */
  let today = { day: '', count: 0 }
  /** прошлый ответ пользователя был очень коротким («да», «норм»): следующую паузу удваиваем */
  let doublePause = false
  const recent: string[] = []

  const debug = (...args: unknown[]): void => {
    if (env('DEEPE_DEBUG_CURIOSITY')) host.log('[curiosity]', ...args)
  }

  /* ------------------------------ настройки ------------------------------ */

  const num = (key: string, fallback: number, min: number, max: number): number => {
    let n = Number(host.settings.get(key))
    if (!Number.isFinite(n)) n = fallback
    return Math.max(min, Math.min(max, Math.round(n)))
  }

  const cfg = (): Config => {
    const afterMin = num('afterMin', 20, 1, 1440)
    return {
      afterMin,
      afterMax: Math.max(afterMin, num('afterMax', 60, 1, 1440)),
      activeMin: num('activeMin', 5, 1, 120),
      perDay: num('perDay', 5, 1, 50),
      skipFullscreen: host.settings.get('skipFullscreen') !== false,
      quietHours: String(host.settings.get('quietHours') ?? '23:00-09:00'),
      questions: lines(host.settings.get('questions')),
      compose: host.settings.get('compose') === true,
      screen: host.settings.get('screen') === true,
      screenShare: num('screenShare', 30, 0, 100),
      stopWords: String(host.settings.get('stopWords') ?? '')
    }
  }

  /* -------------------- миграция старых настроек приложения -------------------- */

  async function migrate(): Promise<void> {
    if (host.settings.get('_migrated') === true) return
    // старые ключи curiosity.* читаются только с разрешением app.settings
    if (!host.has('app.settings')) {
      await host.settings.set('_migrated', true)
      return
    }
    try {
      const old = (key: string): Promise<PluginValue | undefined> => host.app.storedSetting(key)
      // старая «Пауза без общения» хранилась строкой в секундах: «1200-3600» или «600»
      const m = /^(\d+)(?:-(\d+))?$/.exec(String((await old('curiosity.after')) ?? ''))
      if (m) {
        const a = Math.round(Number(m[1]) / 60)
        const b = Math.round(Number(m[2] ?? m[1]) / 60)
        if (a > 0 && b > 0) {
          await host.settings.set('afterMin', Math.min(a, b))
          await host.settings.set('afterMax', Math.max(a, b))
        }
      }
      const copy = async (from: string, to: string, type?: 'number'): Promise<void> => {
        const v = await old(from)
        if (v === undefined || v === null || v === '') return
        if (type === 'number') {
          const n = Number(v)
          if (Number.isFinite(n)) await host.settings.set(to, n)
        } else {
          await host.settings.set(to, v)
        }
      }
      await copy('curiosity.activeMin', 'activeMin', 'number')
      await copy('curiosity.perDay', 'perDay', 'number')
      await copy('curiosity.screenShare', 'screenShare', 'number')
      await copy('curiosity.skipFullscreen', 'skipFullscreen')
      await copy('curiosity.quietHours', 'quietHours')
      await copy('curiosity.questions', 'questions')
      await copy('curiosity.compose', 'compose')
      await copy('curiosity.screen', 'screen')
      await copy('curiosity.stopWords', 'stopWords')
      await host.settings.set('_migrated', true)
      host.log('старые настройки перенесены')
    } catch (err) {
      host.log('миграция настроек не удалась:', String(err))
    }
  }

  /* ------------------------------ помощники ------------------------------ */

  async function reasonNotToAsk(): Promise<string | null> {
    if (!(await host.chat.canAsk())) return 'занята или открыт диалог'
    if (asking) return 'занята'
    if (waitingReply) return 'ждёт ответа на прошлый вопрос'
    const c = cfg()
    // DEEPE_CURIOSITY_IGNORE_IDLE=1 — для проверок: пропустить гейт «пользователь за ПК»
    if (!env('DEEPE_CURIOSITY_IGNORE_IDLE') && (await host.system.idleSeconds()) > c.activeMin * 60) return 'пользователь не за ПК'
    if (c.skipFullscreen && host.has('windows')) {
      const fg = await host.windows.foreground()
      if (fg?.fullscreen) return 'полноэкранная программа'
    }
    if (inQuietHours(c.quietHours)) return 'тихие часы'
    const day = dayKey()
    if (today.day !== day) today = { day, count: 0 }
    if (today.count >= c.perDay) return `уже ${today.count} раз сегодня`
    return null
  }

  /** Один запрос к модели: свой вопрос или вопрос по снимку. Бюджет и журнал трат — на стороне приложения. */
  async function askModel(system: string, user: string, image: { data: string; mime: string } | undefined, label: string, kind: 'chat' | 'vision'): Promise<string | null> {
    const answer = await host.llm.complete({ system, user, image, maxTokens: 120, temperature: 0.9, thinking: false, label, kind })
    return (
      answer
        ?.replace(/\[\[mood:[^\]]*\]\]/g, '')
        .trim()
        .replace(/^["«]|["»]$/g, '')
        .slice(0, 300) || null
    )
  }

  async function ownQuestion(): Promise<string | null> {
    const chat = await host.chat.recent(4)
    const facts = host.has('memory') ? await host.memory.facts(12) : []
    const now = new Date().toLocaleString('ru-RU', { weekday: 'long', hour: '2-digit', minute: '2-digit' })
    const prompt = [`Сейчас ${now}.`]
    if (chat.length > 0) {
      prompt.push('Недавние сообщения текущего разговора (роль: текст):')
      for (const m of chat) prompt.push(`- ${m.role}: ${m.text.slice(0, 200)}`)
      prompt.push('Разговор только что шёл — спроси по его теме.')
    }
    if (facts.length > 0) {
      prompt.push(`Что ты знаешь о пользователе (давние факты из памяти, текущий разговор может быть о другом): ${facts.join(' ')}`)
    }
    debug('own: recent=' + chat.length + ' facts=' + facts.length)
    return askModel(ASK_RULES, prompt.join('\n'), undefined, 'curiosity', 'chat')
  }

  async function screenQuestion(): Promise<string | null> {
    const c = cfg()
    // без заголовка окна стоп-слова не проверить: на экран не смотрим
    if (!host.has('windows')) return null
    const fg = await host.windows.foreground()
    if (fg && hasStopWord(fg.title, c.stopWords)) {
      debug('стоп-слово в заголовке окна, на экран не смотрю')
      return null
    }
    const shot = await host.screen.capture()
    if (!shot) return null
    return askModel(
      `${ASK_RULES} Перед тобой снимок экрана пользователя: спроси, чем он занят, по тому, что видно. Не пересказывай снимок и не называй личные данные с него.`,
      'Снимок экрана пользователя (не сохраняется).',
      { data: shot.data, mime: shot.mime },
      'curiosity-screen',
      'vision'
    )
  }

  async function ask(): Promise<void> {
    const why = await reasonNotToAsk().catch(err => `ошибка: ${String(err)}`)
    if (why) {
      debug('не спрашиваю:', why)
      // пауза прошла, но сейчас нельзя (тихие часы, открыт диалог): следующая проверка через минуту
      schedule(RETRY_MS)
      return
    }
    asking = true
    try {
      const c = cfg()
      let question: string | null = null
      let how = 'list'
      if (c.screen && host.has('screen') && Math.random() < c.screenShare / 100) {
        question = await screenQuestion().catch(() => null)
        how = 'screen'
      }
      if (active && !question && c.compose && host.has('llm')) {
        question = await ownQuestion().catch(() => null)
        how = 'own'
      }
      if (!question) {
        question = pickQuestion(c.questions, recent)
        how = 'list'
      }
      // пока сочинялся вопрос, пользователь мог начать задачу: тогда вопрос не задан и не считается
      if (!active || !question || !(await host.chat.canAsk()) || !(await host.chat.send(question))) return
      recent.push(question)
      if (recent.length > 3) recent.shift()
      today.count += 1
      waitingReply = true
      debug('спрашиваю', how, question)
    } catch (err) {
      host.log('вопрос не задан:', String(err))
    } finally {
      asking = false
      lastContact = Date.now()
      schedule()
    }
  }

  /** Следующий вопрос: через «Паузу без общения» после последнего обращения (случайное время из диапазона). */
  function schedule(minDelay = 5000): void {
    if (timer) clearTimeout(timer)
    timer = null
    if (!active || waitingReply) return
    const dev = Number(env('DEEPE_CURIOSITY_SEC')) || 0
    const c = cfg()
    let waitMs: number
    if (dev > 0) {
      waitMs = dev * 1000
    } else {
      const mins = c.afterMin + Math.random() * Math.max(0, c.afterMax - c.afterMin)
      waitMs = mins * 60 * 1000
      // короткий ответ пользователя — не частить: пауза вдвое (в отладочном режиме не мешаем)
      if (doublePause) waitMs *= 2
    }
    doublePause = false
    const due = Math.max(dev > 0 ? 5000 : minDelay, lastContact + waitMs - Date.now())
    timer = setTimeout(() => void ask(), due)
    debug('следующий вопрос через', Math.round(due / 1000), 'с')
  }

  /* ------------------------------ события ------------------------------ */

  host.events.on('contact', payload => {
    lastContact = Date.now()
    waitingReply = false
    const text = typeof payload?.text === 'string' ? payload.text.trim() : ''
    doublePause = text.length > 0 && text.length < 15
    debug('контакт', JSON.stringify(text).slice(0, 40), 'double=', doublePause)
    schedule()
  })
  // настройки плагина поменялись (вкладка «Плагины», инструмент или plugin_control): пересчитать паузу
  host.events.on('plugin:settings', event => {
    if (event?.id === host.id) schedule()
  })

  /* ------------------------------ инструмент ------------------------------ */

  await host.tools.register(
    {
      name: 'curiosity',
      description:
        'Список вопросов «Любопытства»: их ты задаёшь сама, когда с тобой давно не говорили (плагин «Любопытство» включён). ' +
        'list — показать, add — добавить вопрос text, remove — убрать вопросы, где есть text. ' +
        'Меняй список, когда пользователь просит или рассказал, о чём его спрашивать.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'remove'] },
          text: { type: 'string', description: 'add: вопрос; remove: вопрос или его часть' }
        },
        required: ['action'],
        additionalProperties: false
      }
    },
    async args => {
      const action = String(args['action'] ?? '')
      const text = String(args['text'] ?? '').trim()
      const list = lines(host.settings.get('questions'))
      if (action === 'list') {
        return list.length ? `Вопросы «Любопытства» (${list.length}):\n${list.map((x, i) => `${i + 1}. ${x}`).join('\n')}` : 'Список вопросов пуст.'
      }
      if (!text) return 'Нужен text: вопрос или его часть.'
      if (action === 'add') {
        if (list.some(x => x.toLowerCase() === text.toLowerCase())) return `«${text}» уже в списке.`
        if (list.length >= 100) return 'В списке уже 100 вопросов.'
        await host.settings.set('questions', [...list, text.slice(0, 200)].join('\n'))
        return `Добавила вопрос «${text}». Всего ${list.length + 1}.`
      }
      if (action === 'remove') {
        const needle = text.toLowerCase()
        const kept = list.filter(x => !x.toLowerCase().includes(needle))
        if (kept.length === list.length) return `Вопроса с «${text}» в списке нет.`
        await host.settings.set('questions', kept.join('\n'))
        return `Убрала ${list.length - kept.length} из списка. Осталось ${kept.length}.`
      }
      return 'action: list, add или remove.'
    }
  )

  /* ------------------------------ запуск ------------------------------ */

  await migrate()
  lastContact = Date.now()
  schedule()
  const c = cfg()
  host.log(`«Любопытство» активно (пауза ${c.afterMin}–${c.afterMax} мин, до ${c.perDay} раз в день)`)

  return {
    deactivate: () => {
      active = false
      if (timer) clearTimeout(timer)
      timer = null
      host.log('«Любопытство» выключено')
    }
  }
})
