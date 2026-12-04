/**
 * Все анимации персонажа, которые можно показать по просьбе из чата.
 * Имена совпадают с состояниями и эффектами плеера (public/mascot/deepe-mascot.js).
 * Описания читает модель: по ним она находит анимацию даже по примерному описанию.
 */
export type AnimationKind = 'reaction' | 'loop' | 'effect'

export interface AnimationInfo {
  name: string
  kind: AnimationKind
  /** длительность реакции в плеере, мс (для фоновых поз и эффектов задаётся при показе) */
  dur?: number
  ru: string
}

export const ANIMATIONS: AnimationInfo[] = [
  { name: 'happy', kind: 'reaction', dur: 1600, ru: 'радость: улыбается, подпрыгивает, искры' },
  { name: 'laugh', kind: 'reaction', dur: 1900, ru: 'смеётся над шуткой, хихикает' },
  { name: 'celebrate', kind: 'reaction', dur: 2300, ru: 'ликует, празднует победу: руки вверх, три прыжка, много искр' },
  { name: 'love', kind: 'reaction', dur: 2600, ru: 'тронута, влюблена, смущена комплиментом: сердечки' },
  { name: 'surprised', kind: 'reaction', dur: 1500, ru: 'удивление, «ого»: подскок и восклицательный знак' },
  { name: 'scared', kind: 'reaction', dur: 2400, ru: 'испуг, страх: вздрагивает, отскакивает, дрожит, руки вверх, капля пота' },
  { name: 'sad', kind: 'reaction', dur: 2600, ru: 'грусть, расстроена: опускает голову, капля' },
  { name: 'cry', kind: 'reaction', dur: 3800, ru: 'плачет, обиделась до слёз: слёзы, всхлипывает' },
  { name: 'angry', kind: 'reaction', dur: 3600, ru: 'злится: сердито топает, значок злости пульсирует, «хмф!» с паром из ушей, хвост хлещет, отворачивается, потом остывает' },
  { name: 'confused', kind: 'reaction', dur: 2600, ru: 'растерянность, «не поняла»: наклоняет голову, вопросительный знак' },
  { name: 'relieved', kind: 'reaction', dur: 2400, ru: 'облегчение, «фух»: выдыхает, рука на груди' },
  { name: 'yawn', kind: 'reaction', dur: 1900, ru: 'зевает, устала, скучно' },
  { name: 'greet', kind: 'reaction', dur: 2200, ru: 'приветствие: машет рукой, «привет»' },
  { name: 'wave', kind: 'reaction', dur: 2400, ru: 'машет рукой подольше, прощание, «пока»' },
  { name: 'waking', kind: 'reaction', dur: 2000, ru: 'просыпается и потягивается' },
  { name: 'tab-pressed', kind: 'reaction', dur: 1700, ru: 'вздрагивает от неожиданности, «ой»' },
  { name: 'look-left', kind: 'reaction', dur: 1500, ru: 'смотрит влево' },
  { name: 'look-right', kind: 'reaction', dur: 1500, ru: 'смотрит вправо' },
  { name: 'ear-twitch', kind: 'reaction', dur: 700, ru: 'шевелит ушками-плавниками' },
  { name: 'blink', kind: 'reaction', dur: 300, ru: 'моргает' },
  { name: 'idle', kind: 'loop', ru: 'спокойно стоит и дышит, обычная поза' },
  { name: 'listening', kind: 'loop', ru: 'слушает, рука у уха' },
  { name: 'thinking', kind: 'loop', ru: 'думает: рука у подбородка, облачко мыслей' },
  { name: 'read', kind: 'loop', ru: 'читает листок' },
  { name: 'type', kind: 'loop', ru: 'печатает на клавиатуре' },
  { name: 'search', kind: 'loop', ru: 'ищет с лупой, детектив' },
  { name: 'look-screen', kind: 'loop', ru: 'смотрит в ноутбук' },
  { name: 'pilot', kind: 'loop', ru: 'управляет компьютером, уверенный взгляд, указывает рукой' },
  { name: 'permission', kind: 'loop', ru: 'тянет руку, просит разрешения' },
  { name: 'sleep', kind: 'loop', ru: 'спит, летят буквы Z' },
  { name: 'low-limit', kind: 'loop', ru: 'грустно смотрит в пустой кошелёк, кончаются деньги' },
  { name: 'tail-up', kind: 'loop', ru: 'бодрая, хвост поднят' },
  { name: 'tail-low', kind: 'loop', ru: 'хвост опущен' },
  { name: 'dragged', kind: 'loop', ru: 'висит в воздухе, будто её несут' },
  { name: 'consult-left', kind: 'loop', ru: 'слушает собеседника слева, ладонь у уха (советуется)' },
  { name: 'consult-right', kind: 'loop', ru: 'слушает собеседника справа, ладонь у уха (советуется)' },
  { name: 'notes', kind: 'loop', ru: 'пишет в блокноте с галочками, сверяет и проверяет' },
  { name: 'walk', kind: 'loop', ru: 'шагает на месте (чтобы правда пройтись по экрану — app_control walk)' },
  { name: 'run', kind: 'loop', ru: 'бежит на месте (чтобы правда пробежаться по экрану — app_control walk с pace=run)' },
  { name: 'sparkles', kind: 'effect', ru: 'эффект: искры вокруг' },
  { name: 'hearts', kind: 'effect', ru: 'эффект: сердечки' },
  { name: 'tears', kind: 'effect', ru: 'эффект: слёзы' },
  { name: 'sweat', kind: 'effect', ru: 'эффект: капля пота' },
  { name: 'exclamation', kind: 'effect', ru: 'эффект: восклицательный знак' },
  { name: 'question', kind: 'effect', ru: 'эффект: вопросительный знак' },
  { name: 'anger', kind: 'effect', ru: 'эффект: значок злости' },
  { name: 'thought', kind: 'effect', ru: 'эффект: облачко мыслей' },
  { name: 'zzz', kind: 'effect', ru: 'эффект: буквы Z, как во сне' },
  { name: 'steam', kind: 'effect', ru: 'эффект: пар из ушей от злости' },
  { name: 'bubbles', kind: 'effect', ru: 'эффект: всплывают пузырьки, как под водой' },
  { name: 'check', kind: 'effect', ru: 'эффект: галочка, «проверено»' }
]

export const ANIMATION_NAMES = ANIMATIONS.map((a) => a.name)

/** Анимации плагинов (host.chibi.addAnimation): имя не может занимать встроенное. CSS играет в окне персонажа. */
const pluginAnimations = new Map<string, AnimationInfo & { css?: string }>()

/** Зарегистрировать анимацию плагина. false — имя занято или неверно. */
export function registerPluginAnimation(info: AnimationInfo & { css?: string }): boolean {
  const name = String(info?.name ?? '').trim().toLowerCase()
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(name) || ANIMATIONS.some((a) => a.name === name) || pluginAnimations.has(name)) return false
  pluginAnimations.set(name, { ...info, name })
  return true
}

export function unregisterPluginAnimation(name: string): void {
  pluginAnimations.delete(String(name).toLowerCase())
}

/** Все анимации: встроенные + плагинов (для показа и каталога). */
export function animationCatalog(): AnimationInfo[] {
  return [...ANIMATIONS, ...pluginAnimations.values()]
}

/** Зарегистрированные анимации плагинов (для окна персонажа). */
export function pluginAnimationsList(): Array<AnimationInfo & { css?: string }> {
  return [...pluginAnimations.values()]
}

/** Сколько держать фоновую позу при показе, если модель не указала. */
export const DEFAULT_LOOP_SECONDS = 3
export const EFFECT_MS = 1800

export interface ShowcaseItem {
  name: string
  kind: AnimationKind
  /** сколько ждать до следующей анимации, мс */
  ms: number
  /** анимация плагина: в окне персонажа играется CSS-оверлеем этого класса */
  css?: string
}

/** Разворачивает имена (и «all») в очередь показа. Неизвестные имена отбрасываются. */
export function buildShowcase(names: string[], loopSeconds = DEFAULT_LOOP_SECONDS): { items: ShowcaseItem[]; unknown: string[] } {
  const seconds = Math.min(15, Math.max(1, Number.isFinite(loopSeconds) ? loopSeconds : DEFAULT_LOOP_SECONDS))
  const catalog = animationCatalog()
  const expanded = names.flatMap((n) => (String(n).trim().toLowerCase() === 'all' ? catalog.map((a) => a.name) : [String(n).trim().toLowerCase()]))
  const items: ShowcaseItem[] = []
  const unknown: string[] = []
  for (const name of expanded) {
    const info = catalog.find((a) => a.name === name)
    if (!info) {
      if (name) unknown.push(name)
      continue
    }
    const plugin = pluginAnimations.get(name)
    const ms = info.kind === 'effect' ? EFFECT_MS : info.kind === 'loop' ? seconds * 1000 : (info.dur ?? 1600) + 250
    items.push({ name, kind: info.kind, ms, css: plugin?.css })
  }
  return { items: items.slice(0, 60), unknown }
}

/* ------------------------------ эмоции в ответах ------------------------------ */

/** Эмоции, которые модель ставит тегом [[mood:X]] в начале ответа. none — без реакции. */
export const MOODS: Array<{ name: string; ru: string }> = [
  { name: 'none', ru: 'нет особой реакции: обычный вопрос, просьба, задача, команда (так в большинстве случаев)' },
  { name: 'happy', ru: 'порадовал, хорошая новость, задача успешно сделана' },
  { name: 'laugh', ru: 'смешная шутка' },
  { name: 'celebrate', ru: 'большая победа, праздник, долгожданный успех' },
  { name: 'love', ru: 'комплимент, благодарность, нежность' },
  { name: 'surprised', ru: 'неожиданная новость' },
  { name: 'scared', ru: 'напугал, угроза, страшное, резкий крик' },
  { name: 'sad', ru: 'грустная новость, неудача' },
  { name: 'cry', ru: 'тебя обидели, оскорбили, очень грустно' },
  { name: 'angry', ru: 'грубость, несправедливость, тебя дразнят' },
  { name: 'confused', ru: 'непонятно, о чём речь, странная просьба' },
  { name: 'relieved', ru: 'опасность миновала, проблема решилась' },
  { name: 'greet', ru: 'пользователь поздоровался, пришёл, вернулся' },
  { name: 'wave', ru: 'пользователь прощается, уходит, желает спокойной ночи' },
  { name: 'tired', ru: 'пользователь устал, очень поздно, скука' }
]

const MOOD_ALIASES: Record<string, string> = {
  neutral: 'none',
  calm: 'none',
  joy: 'happy',
  glad: 'happy',
  fun: 'laugh',
  funny: 'laugh',
  shy: 'love',
  touched: 'love',
  thanks: 'love',
  surprise: 'surprised',
  fear: 'scared',
  afraid: 'scared',
  scary: 'scared',
  upset: 'sad',
  crying: 'cry',
  hurt: 'cry',
  mad: 'angry',
  offended: 'angry',
  puzzled: 'confused',
  relief: 'relieved',
  sleepy: 'tired',
  hello: 'greet',
  hi: 'greet',
  bye: 'wave',
  goodbye: 'wave',
  farewell: 'wave',
  // в истории эмоция хранится именем реакции: tired → yawn
  yawn: 'tired',
  bored: 'tired'
}

/** Эмоции плагинов (host.moods.register): имя нельзя занять встроенное; reaction — анимация для показа. */
const pluginMoods = new Map<string, { name: string; ru: string; reaction: string }>()

export function registerPluginMood(mood: { name: string; ru: string; reaction: string }): boolean {
  const name = String(mood?.name ?? '').trim().toLowerCase()
  if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(name) || MOODS.some((m) => m.name === name) || pluginMoods.has(name)) return false
  pluginMoods.set(name, { ...mood, name })
  return true
}

export function unregisterPluginMood(name: string): void {
  pluginMoods.delete(String(name).toLowerCase())
}

/** Все эмоции: встроенные + плагинов (для системного промпта). */
export function moodsCatalog(): Array<{ name: string; ru: string }> {
  return [...MOODS, ...[...pluginMoods.values()].map(({ name, ru }) => ({ name, ru }))]
}

/** Имя эмоции из тега → реакция плеера; 'none' — без реакции; null — тег не распознан. */
export function moodToReaction(raw: string): string | null {
  const lower = raw.toLowerCase()
  const plugin = pluginMoods.get(lower)
  if (plugin) return plugin.reaction
  const name = MOOD_ALIASES[lower] ?? lower
  if (name === 'none') return 'none'
  if (name === 'tired') return 'yawn'
  return MOODS.some((m) => m.name === name) ? name : null
}
