/**
 * «Любопытство» — внешний плагин Deepe.
 * Если к Дипи давно не обращались, она сама спрашивает, как дела и чем занят пользователь:
 * вопрос из списка (бесплатно), свой вопрос по контексту разговора и памяти (1 запрос)
 * или вопрос по снимку экрана (1 запрос модели зрения, только если пользователь включил «Смотреть на экран»).
 * Вопрос пишется в текущий чат как её сообщение и открывается маленький диалог.
 *
 * Настройки — на карточке плагина (вкладка «Плагины» → Настройки). Старые настройки приложения
 * (curiosity.*) переносятся при первом запуске плагина.
 */
module.exports = function (host) {
  const { powerMonitor } = require('electron')

  const RETRY_MS = 60_000

  let active = true
  let timer = null
  let asking = false
  /** вопрос задан, ответа ещё нет: следующий не задаём, пока пользователь не напишет или не кликнет */
  let waitingReply = false
  /** когда к Дипи обращались в последний раз (сообщение, клик) */
  let lastContact = Date.now()
  /** сколько раз спросила сегодня: день и счёт */
  let today = { day: '', count: 0 }
  /** прошлый ответ пользователя был очень коротким («да», «норм»): следующую паузу удваиваем */
  let doublePause = false
  const recent = []

  const debug = (...args) => {
    if (process.env.DEEPE_DEBUG_CURIOSITY) console.log('[curiosity]', ...args)
  }

  /* ------------------------------ настройки ------------------------------ */

  const num = (key, fallback, min, max) => {
    let n = Number(host.settings.get(key))
    if (!Number.isFinite(n)) n = fallback
    return Math.max(min, Math.min(max, Math.round(n)))
  }

  const cfg = () => {
    const afterMin = num('afterMin', 20, 1, 1440)
    return {
      afterMin,
      afterMax: Math.max(afterMin, num('afterMax', 60, 1, 1440)),
      activeMin: num('activeMin', 5, 1, 120),
      perDay: num('perDay', 5, 1, 50),
      skipFullscreen: host.settings.get('skipFullscreen') !== false,
      quietHours: String(host.settings.get('quietHours') ?? '23:00-09:00'),
      questions: String(host.settings.get('questions') ?? '')
        .split(/\r?\n/)
        .map((q) => q.trim())
        .filter(Boolean),
      compose: host.settings.get('compose') === true,
      screen: host.settings.get('screen') === true,
      screenShare: num('screenShare', 30, 0, 100),
      stopWords: String(host.settings.get('stopWords') ?? '')
    }
  }

  /* -------------------- миграция старых настроек приложения -------------------- */

  function migrate() {
    try {
      if (host.settings.get('_migrated') === true) return
      const old = (key) => host.app.getStoredSetting(key)
      // старая «Пауза без общения» хранилась строкой в секундах: «1200-3600» или «600»
      const after = String(old('curiosity.after') ?? '')
      const m = /^(\d+)(?:-(\d+))?$/.exec(after)
      if (m) {
        const a = Math.round(Number(m[1]) / 60)
        const b = Math.round(Number(m[2] ?? m[1]) / 60)
        if (a > 0 && b > 0) {
          host.settings.set('afterMin', Math.min(a, b))
          host.settings.set('afterMax', Math.max(a, b))
        }
      }
      const copy = (from, to, type) => {
        const v = old(from)
        if (v === undefined || v === null || v === '') return
        if (type === 'number') {
          const n = Number(v)
          if (Number.isFinite(n)) host.settings.set(to, n)
        } else {
          host.settings.set(to, v)
        }
      }
      copy('curiosity.activeMin', 'activeMin', 'number')
      copy('curiosity.perDay', 'perDay', 'number')
      copy('curiosity.screenShare', 'screenShare', 'number')
      copy('curiosity.skipFullscreen', 'skipFullscreen')
      copy('curiosity.quietHours', 'quietHours')
      copy('curiosity.questions', 'questions')
      copy('curiosity.compose', 'compose')
      copy('curiosity.screen', 'screen')
      copy('curiosity.stopWords', 'stopWords')
      if (old('curiosity.enabled') === true) host.log('старое «Любопытство» было включено — плагин уже включён установкой')
      host.settings.set('_migrated', true)
      host.log('старые настройки перенесены')
    } catch (err) {
      host.log('миграция настроек не удалась:', String(err))
    }
  }

  /* ------------------------------ помощники ------------------------------ */

  function inQuietHours(spec, now = new Date()) {
    const m = /^\s*(\d{1,2}):(\d{2})\s*[-–…]\s*(\d{1,2}):(\d{2})\s*$/.exec(spec)
    if (!m) return false
    const from = Number(m[1]) * 60 + Number(m[2])
    const to = Number(m[3]) * 60 + Number(m[4])
    const t = now.getHours() * 60 + now.getMinutes()
    if (from === to) return false
    return from < to ? t >= from && t < to : t >= from || t < to
  }

  function hasStopWord(title, words) {
    const t = String(title).toLowerCase()
    return words
      .split(/\r?\n|,/)
      .map((w) => w.trim().toLowerCase())
      .filter(Boolean)
      .some((w) => t.includes(w))
  }

  function pickQuestion(list, last) {
    if (list.length === 0) return null
    const fresh = list.filter((q) => !last.includes(q))
    const pool = fresh.length > 0 ? fresh : list
    return pool[Math.floor(Math.random() * pool.length)] ?? null
  }

  function dayKey(now = new Date()) {
    return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
  }

  function reasonNotToAsk() {
    if (!host.chat.canAsk()) return 'занята или открыт диалог'
    if (asking) return 'занята'
    if (waitingReply) return 'ждёт ответа на прошлый вопрос'
    const c = cfg()
    // DEEPE_CURIOSITY_IGNORE_IDLE=1 — для проверок: пропустить гейт «пользователь за ПК»
    if (!process.env.DEEPE_CURIOSITY_IGNORE_IDLE && powerMonitor.getSystemIdleTime() > c.activeMin * 60) return 'пользователь не за ПК'
    if (c.skipFullscreen) {
      const fg = host.windows.foreground()
      if (fg && fg.fullscreen) return 'полноэкранная программа'
    }
    if (inQuietHours(c.quietHours)) return 'тихие часы'
    const day = dayKey()
    if (today.day !== day) today = { day, count: 0 }
    if (today.count >= c.perDay) return `уже ${today.count} раз сегодня`
    return null
  }

  const ASK_RULES =
    'Ты Дипи, дружелюбный персонаж-помощник на экране пользователя. Задай пользователю один короткий живой вопрос (до 15 слов), ' +
    'как друг, которому интересно, как у него дела. Без советов, оценок и приветствий. Только сам вопрос, по-русски, без кавычек. ' +
    'Если в контексте есть недавние сообщения разговора — вопрос должен быть по их теме, а не общий «чем занят». ' +
    'Не задавай вопрос, похожий на тот, на который в разговоре только что отвечали.'

  /** Один запрос к модели: свой вопрос или вопрос по снимку. Бюджет и журнал трат — на стороне приложения. */
  async function askModel(system, user, image, model, label, kind) {
    const answer = await host.llm.complete({ system, user, image, model, maxTokens: 120, temperature: 0.9, thinking: false, label, kind })
    return answer?.replace(/\[\[mood:[^\]]*\]\]/g, '').trim().replace(/^["«]|["»]$/g, '').slice(0, 300) || null
  }

  async function ownQuestion() {
    const chat = host.chat.recent(4)
    const facts = host.memory.facts(12)
    const now = new Date().toLocaleString('ru-RU', { weekday: 'long', hour: '2-digit', minute: '2-digit' })
    const lines = [`Сейчас ${now}.`]
    if (chat.length > 0) {
      lines.push('Недавние сообщения текущего разговора (роль: текст):')
      for (const m of chat) lines.push(`- ${m.role}: ${m.text.slice(0, 200)}`)
      lines.push('Разговор только что шёл — спроси по его теме.')
    }
    if (facts.length > 0) {
      lines.push(`Что ты знаешь о пользователе (давние факты из памяти, текущий разговор может быть о другом): ${facts.join(' ')}`)
    }
    debug('own: recent=' + chat.length + ' facts=' + facts.length)
    return askModel(ASK_RULES, lines.join('\n'), undefined, undefined, 'curiosity', 'chat')
  }

  async function screenQuestion() {
    const c = cfg()
    const fg = host.windows.foreground()
    if (fg && hasStopWord(fg.title, c.stopWords)) {
      debug('стоп-слово в заголовке окна, на экран не смотрю')
      return null
    }
    const shot = await host.screen.capture()
    if (!shot) return null
    return askModel(
      `${ASK_RULES} Перед тобой снимок экрана пользователя: спроси, чем он занят, по тому, что видно. Не пересказывай снимок и не называй личные данные с него.`,
      'Снимок экрана пользователя (не сохраняется).',
      { data: shot.data.toString('base64'), mime: shot.mime },
      undefined,
      'curiosity-screen',
      'vision'
    )
  }

  async function ask() {
    const why = reasonNotToAsk()
    if (why) {
      debug('не спрашиваю:', why)
      // пауза прошла, но сейчас нельзя (тихие часы, открыт диалог): следующая проверка через минуту
      schedule(RETRY_MS)
      return
    }
    asking = true
    try {
      const c = cfg()
      let question = null
      let how = 'list'
      if (c.screen && Math.random() < c.screenShare / 100) {
        question = await screenQuestion().catch(() => null)
        how = 'screen'
      }
      if (active && !question && c.compose) {
        question = await ownQuestion().catch(() => null)
        how = 'own'
      }
      if (!question) {
        question = pickQuestion(c.questions, recent)
        how = 'list'
      }
      // пока сочинялся вопрос, пользователь мог начать задачу: тогда вопрос не задан и не считается
      if (!active || !question || !host.chat.canAsk() || !host.chat.send(question)) return
      recent.push(question)
      if (recent.length > 3) recent.shift()
      today.count += 1
      waitingReply = true
      debug('спрашиваю', how, question)
    } finally {
      asking = false
      lastContact = Date.now()
      schedule()
    }
  }

  /** Следующий вопрос: через «Паузу без общения» после последнего обращения (случайное время из диапазона). */
  function schedule(minDelay = 5000) {
    if (timer) clearTimeout(timer)
    timer = null
    if (!active || waitingReply) return
    const dev = Number(process.env.DEEPE_CURIOSITY_SEC) || 0
    const c = cfg()
    let waitMs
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

  const onContact = (payload) => {
    lastContact = Date.now()
    waitingReply = false
    const text = payload && typeof payload.text === 'string' ? payload.text.trim() : ''
    doublePause = text.length > 0 && text.length < 15
    debug('контакт', JSON.stringify(text).slice(0, 40), 'double=', doublePause)
    schedule()
  }
  host.events.on('contact', onContact)
  // настройки плагина поменялись (вкладка «Плагины», инструмент или plugin_control): пересчитать паузу
  host.events.on('plugin:settings', event => { if (event?.id === host.id) schedule() })

  /* ------------------------------ инструмент ------------------------------ */

  host.tools.register(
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
    async (args) => {
      const action = String(args.action ?? '')
      const text = String(args.text ?? '').trim()
      const list = String(host.settings.get('questions') ?? '')
        .split(/\r?\n/)
        .map((q) => q.trim())
        .filter(Boolean)
      if (action === 'list') {
        return list.length ? `Вопросы «Любопытства» (${list.length}):\n${list.map((x, i) => `${i + 1}. ${x}`).join('\n')}` : 'Список вопросов пуст.'
      }
      if (!text) return 'Нужен text: вопрос или его часть.'
      if (action === 'add') {
        if (list.some((x) => x.toLowerCase() === text.toLowerCase())) return `«${text}» уже в списке.`
        if (list.length >= 100) return 'В списке уже 100 вопросов.'
        host.settings.set('questions', [...list, text.slice(0, 200)].join('\n'))
        return `Добавила вопрос «${text}». Всего ${list.length + 1}.`
      }
      if (action === 'remove') {
        const needle = text.toLowerCase()
        const kept = list.filter((x) => !x.toLowerCase().includes(needle))
        if (kept.length === list.length) return `Вопроса с «${text}» в списке нет.`
        host.settings.set('questions', kept.join('\n'))
        return `Убрала ${list.length - kept.length} из списка. Осталось ${kept.length}.`
      }
      return 'action: list, add или remove.'
    }
  )

  /* ------------------------------ запуск ------------------------------ */

  migrate()
  lastContact = Date.now()
  schedule()
  host.log('«Любопытство» активно (пауза ' + cfg().afterMin + '–' + cfg().afterMax + ' мин, до ' + cfg().perDay + ' раз в день)')

  return {
    deactivate: () => {
      active = false
      if (timer) clearTimeout(timer)
      timer = null
      host.log('«Любопытство» выключено')
    }
  }
}
