import type { VoiceAction, VoicePhase, VoiceSettings, VoiceStatus, VoiceTestResult } from './voice'
import type { LimitId, LimitInfo } from './limits'
import type { SectionDef } from './schema'
import type { ExperienceDraft } from './experience'
import type { ExperienceProposal, ProposalStatus } from './experienceReview'
import type {
  ChatExperienceMeta,
  ExperienceCardDetail,
  ExperienceEditResult,
  ExperienceExportResult,
  ExperienceFeedbackInput,
  ExperienceFeedbackResult,
  ExperienceImportPreview,
  ExperienceImportResult,
  ExperienceImportStrategy,
  ExperienceListPage,
  ExperienceListQuery,
  ExperienceOverview,
  ExperienceProposalView,
  ExperienceReportsView,
  ExperienceReviewProgress
} from './experienceUi'
import type { ShowcaseItem } from './animations'
import type { ImmerseOp, ImmersionConfig, ImmersionLimits, ImmersionStatus, ModelInfo, ProfileOp, ProfileResult, RoleOp, RoleResult } from './immersion'
import type { PluginOpResult, PluginUiView, PluginsView, PluginValue } from './plugins'
import type { ScheduleDraft, SchedulePatch, ScheduleResult, ScheduleTask } from './schedule'
import type { McpConfigSource, McpImportInput, McpImportItem, McpImportResult, McpOpResult, McpPatch, McpServerDraft, McpView } from './mcp'
import type { ChatOp, ExtendedReply, ExtendedState, TemplateCall } from './extended'
import type { JsonValue } from './plugin-api'
import type { TourEvent, TourMark, TourMode, TourOp, WelcomeKeyResult, WelcomeMode, WelcomeView } from './welcome'
import type { ClickCounterState, ClickMods, ClicksCatalog } from './clicks'

export type { ShowcaseItem }
export type { PluginsView, PluginOpResult } from './plugins'

/** На сколько Дипи меняет настройку: выбирает пользователь в карточке. */
export type SettingDuration = 'permanent' | 'task' | 'minutes' | 'restart'

/** Ответ пользователя в карточке изменения настройки. */
export interface ConfirmChoice {
  duration: SettingDuration
  minutes?: number
}

/** Запись журнала: что Дипи поменяла в настройках. */
export interface SettingChangeInfo {
  id: string
  key: string
  label: string
  section: string
  /** значения словами, как в настройках */
  before: string
  after: string
  at: number
  /** agent — модель, chat — быстрая команда пользователя */
  by: 'agent' | 'chat'
  duration: SettingDuration
  /** до какого времени (для duration = minutes) */
  until?: number
  reason?: string
  revertedAt?: number
  revertNote?: string
}

/** Карточка «Дипи хочет изменить настройку». */
export interface SettingRequest {
  key: string
  label: string
  section: string
  before: string
  after: string
  guarded: boolean
  duration: SettingDuration
  minutes?: number
  reason?: string
  /** что Дипи прочитала в этом чате до просьбы: сайты, файлы, вывод команд */
  sources: string[]
}

export interface WalkState {
  active: boolean
  pace?: 'walk' | 'run'
  /** -1 влево, 1 вправо */
  dir?: -1 | 1
  /** множитель скорости шага (1 — обычный) */
  rate?: number
  /** длина пути окна в px: по ней Дипи заранее начинает тормозить и встаёт ровно в точке */
  distance?: number
  /** active=true посреди прогулки: начать торможение сейчас (окно едет, пока Дипи не встанет) */
  brake?: boolean
  /** active=false: остановиться сразу, без торможения на месте (окно дальше не едет) */
  halt?: boolean
}

export type Presence = 'awake' | 'asleep' | 'hidden'

/** Пункт меню правого клика по модельке (окно menu в стиле диалогов). */
export type ChibiMenuIcon = 'quick' | 'chat' | 'window' | 'settings' | 'stats' | 'plugins' | 'sleep' | 'wake' | 'hide' | 'stop'
export type ChibiMenuEntry = { id: string; label: string; icon: ChibiMenuIcon; danger?: boolean } | { separator: true }

export interface SettingsBundle {
  sections: SectionDef[]
  values: Record<string, string | number | boolean>
  version: string
}

/** Итог импорта полного файла настроек: обычные настройки и отдельные хранилища. */
export interface AllSettingsImportResult {
  ok: boolean
  count?: number
  skipped?: number
  bundle?: SettingsBundle
  parts?: {
    schedules: number
    mcpServers: number
    plugins: number
    profiles: number
    wallpaper: boolean
  }
  warnings?: string[]
  error?: string
  canceled?: boolean
}

/** Режим управления ПК: active во время ввода, paused после TAB посреди задачи. */
export interface PilotStatus {
  active: boolean
  paused?: boolean
}

export interface AppStatus {
  presence: Presence
  version: string
  display: { width: number; height: number }
  busy: boolean
  pilot: boolean
  /** пауза управления ПК по TAB: задача ждёт «Продолжить» */
  pilotPaused: boolean
}

export interface HeatmapData {
  requests: { cells: number[][]; costs: number[][]; max: number; days: number }
  /** среднее время на экране по часам суток, мс */
  awake: number[]
}

export interface ChatView {
  meta: ChatSessionMeta | null
  messages: StoredChatMessage[]
  busy: boolean
  /** посреди задачи этого чата: её события с начала (messages — история до начала задачи) */
  live?: ChatEvent[]
  /** точки отката чата по id: пометки «Изменено N файлов · Откатить» под ответами */
  changes?: Record<string, ChangesState>
  /** папка проекта чата */
  project?: ChatProject
}

export type PanelView = 'chat' | 'settings' | 'stats' | 'plugins'

/**
 * Файл для скачивания на телефон. Его возвращают каналы сохранения и экспорта, когда вызов пришёл
 * с телефона (src/main/apiRoutes.ts): out это файл Дипи по id, download это файл по токену на 10 минут.
 */
export type RemoteDownloadRef = { kind: 'out'; id: string } | { kind: 'download'; token: string }

export interface ChatSessionMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  count: number
  /** папка чатов; null — чат в общем списке */
  folderId?: string | null
}

/** Папка чатов: папка проекта (parentId нет) или папка внутри неё. */
export interface ChatFolder {
  id: string
  name: string
  parentId?: string | null
  collapsed?: boolean
}

/** Ответ изменения папок и имён чатов: ok и текст ошибки, если нельзя */
export interface ChatFolderResult {
  ok: boolean
  error?: string
  folder?: ChatFolder
}

/** Вложение в окне чата и в ленте: подпись, миниатюра картинки. */
export interface ChatAttachmentInfo {
  name: string
  /** image: картинка; text: текст в сообщении; file: любой другой файл; archive: zip и tar; folder: папка */
  kind: 'image' | 'text' | 'file' | 'archive' | 'folder'
  note: string
  thumb?: string
}

/**
 * Файл, который Дипи отправила в чат: только id, имя, размер и вид.
 * Абсолютного пути здесь нет и быть не может — файл открывается кнопкой через IPC по id.
 */
export interface OutFileInfo {
  id: string
  name: string
  size: number
  kind: 'image' | 'text' | 'binary'
}

/** Расход хода обычного чата: все запросы к модели до итогового ответа (строка «Расход под ответом»). */
export interface TurnSpent {
  tokensIn: number
  tokensOut: number
  /** токены запроса, взятые из кэша DeepSeek */
  cacheHit: number
  costUsd: number
  /** сколько запросов к модели было в ходе */
  calls: number
}

interface StoredChatMessageBase {
  content: string
  reasoning?: string
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
  tool_call_id?: string
  name?: string
  image?: boolean
  files?: ChatAttachmentInfo[]
  mood?: string
  immersion?: { taskId: string; number: number; kind: 'ask' | 'question' | 'reply' | 'final' }
  notice?: boolean
  /** у итогового ответа хода: сколько он стоил */
  spent?: TurnSpent
  /** Источник сообщения вне обычного чата на ПК. */
  origin?: 'phone' | 'schedule'
  /** ответ прошёл самопроверку (плагин «Расширенные возможности»): ok или исправлен по замечаниям */
  check?: 'ok' | 'fixed'
  /** у итогового ответа хода: Дипи меняла файлы, точка отката и число путей */
  changes?: { checkpoint: string; files: number }
  /** у итогового ответа хода: переносы из изолированной копии в проект (этап 6) */
  transfers?: Array<{ id: string; files: number }>
  /** компактные метаданные использованного опыта (без текста карточек) */
  experience?: ChatExperienceMeta
  ts: number
}

/** Точка отката под ответом Дипи: откачена ли, чем вернуть, сколько более поздних точек откатится с ней. */
export interface ChangesState {
  restored: boolean
  /** точка «до отката», которой правки возвращаются (её нет, если копию уже убрали или ею уже вернули) */
  undoId?: string
  later: number
}

/** Папка проекта чата: команды и код идут в ней, её DEEPE.md в инструкции Дипи. */
export interface ChatProject {
  dir: string
  /** имя папки для кнопки */
  name: string
  /** папку выбрал пользователь: она разрешена Дипи */
  byUser: boolean
  /** файл заметок проекта (DEEPE.md, AGENTS.md или CLAUDE.md), если есть */
  notes?: string
}

/** Карточка переноса из изолированной копии в проект (этап 6): уходит одному окну ПК. */
export interface SandboxTransferCard {
  planId: string
  /** полный digest плана: окно возвращает его при подтверждении */
  digest: string
  sessionId: string
  command: string
  verdict: string
  files: Array<{ path: string; kind: 'created' | 'modified' | 'deleted'; diff: string; before?: { size: number; sha256: string }; after?: { size: number; sha256: string } }>
  /** созданы командой, не переносятся */
  artifacts: string[]
}

export interface SandboxTransferResolved {
  planId: string
  sessionId: string
  outcome: 'approved' | 'declined' | 'timeout' | 'aborted' | 'closed' | 'project_changed' | 'mismatch' | 'unavailable'
}

/** Состояние журнала переноса для строки «Откатить перенос». */
export interface SandboxTransferState {
  state: 'prepared' | 'applying' | 'committed' | 'rolling_back' | 'rolled_back' | 'rolled_back_partial'
  kept: string[]
}

export type SandboxTransferRollbackResult =
  | { ok: true; restored: number; kept: string[] }
  | { ok: false; error: string }

/** Итог кнопки «Откатить» или «Вернуть» под ответом. */
export interface RestoreChangesResult {
  ok: boolean
  /** что вернулось и что нет, для подсказки у кнопки */
  text: string
  error?: string
}

/**
 * Сообщение истории. У ответа Дипи `out` — всегда null или непустой массив: одно значение не кодирует
 * два состояния. `out` отсутствует только в старых записях и нормализуется в null на границе чтения.
 */
export type StoredChatMessage = StoredChatMessageBase &
  ({ role: 'assistant'; out: OutFileInfo[] | null } | { role: 'user' | 'tool' })

export interface ChatEvent {
  type: string
  payload: Record<string, unknown>
}

export interface BalanceInfo {
  ok: boolean
  total?: string
  currency?: string
  available?: boolean
  error?: string
  fetchedAt: number
}

export interface LimitState {
  /** главный выключатель лимитов */
  enabled: boolean
  /** обычный чат, недельный, «Погружение» */
  limits: LimitInfo[]
  /** индикатор у Дипи: наименьший остаток из лимитов текущего режима (чат или «Погружение»); null — лимитов нет */
  percent: number | null
  /** какой лимит показывает индикатор */
  gauge: LimitId | null
  /** исчерпан хотя бы один лимит текущего режима */
  exceeded: boolean
  hasPassword: boolean
  /** до этого времени лимиты можно менять (пароль введён); 0 — заблокированы или пароля нет */
  unlockedUntil: number
}

export interface PeriodTotals {
  cost: number
  requests: number
  tokensIn: number
  tokensOut: number
}

export interface SpendEntry {
  ts: number
  model: string
  kind: string
  tokensIn: number
  tokensOut: number
  cacheHit: number
  costUsd: number
  sessionId?: string
  label?: string
}

export interface StatsSummary {
  today: PeriodTotals
  week: PeriodTotals
  month: PeriodTotals
  all: PeriodTotals
  byModel: Array<{ model: string; cost: number; requests: number }>
  recent: SpendEntry[]
  limits: LimitState
  /** по режимам: all — всё, chat — обычный чат, immersion — «Погружение» */
  modes?: Record<'all' | 'chat' | 'immersion', { today: number; week: number; total: number; requests: number }>
}

/** «Экономия»: сэкономленные символы по мерам. */
export interface EconomySavedStat {
  dedupe: number
  compress: number
  shots: number
  truncate: number
  lazy: number
}

export interface EconomyBucketStat {
  savedChars: number
  savedUsd: number
  requests: number
  by: EconomySavedStat
  models: Record<string, number>
}

export interface EconomyStats {
  day: string
  month: string
  today: EconomyBucketStat
  thisMonth: EconomyBucketStat
  total: EconomyBucketStat
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'none'
  | 'error'
  | 'disabled'

export interface UpdateState {
  status: UpdateStatus
  currentVersion: string
  version?: string
  percent?: number
  message?: string
  checkedAt?: number
}

export interface DeepeApi {
  voiceStatus(): Promise<VoiceStatus>
  voiceManage(action: VoiceAction): Promise<void>
  voiceBegin(): Promise<VoiceSettings | null>
  voiceListening(level: number): void
  voiceTranscribe(wav: ArrayBuffer): Promise<string>
  /** Проверка распознавания в настройках: WAV → текст, без записи в чат. */
  voiceTest(wav: ArrayBuffer): Promise<VoiceTestResult>
  voiceCancel(): void
  onVoiceStatus(cb: (status: VoiceStatus) => void): void
  onVoiceToggle(cb: () => void): void
  onVoiceCancel(cb: () => void): void
  onVoicePhase(cb: (phase: VoicePhase, level: number) => void): void
  getSettings(): Promise<SettingsBundle>
  setSetting(key: string, value: string | number | boolean): Promise<SettingsBundle>
  resetSettings(): Promise<SettingsBundle>
  applyPreset(name: string): Promise<SettingsBundle>
  getStatus(): Promise<AppStatus>
  onSettings(cb: (bundle: SettingsBundle) => void): void
  onPresence(cb: (p: Presence) => void): void
  onPanelView(cb: (view: PanelView) => void): void
  onCursor(cb: (p: { dx: number; dy: number; dist: number }) => void): void
  onHover(cb: (over: boolean) => void): void
  onDragDelta(cb: (dx: number) => void): void
  onPopupFocus(cb: () => void): void
  /** awake, sleep, wake, working, success, error, permission, pilot, read, type, search, look-screen и т.д. */
  onMode(cb: (m: string) => void): void
  /** очередь анимаций, которые попросили показать из чата */
  onShowcase(cb: (items: ShowcaseItem[]) => void): void
  /** анимации плагинов (host.chibi.addAnimation): добавить/убрать CSS-оверлеи */
  onPluginAnim(cb: (msg: { add?: Array<{ name: string; css: string }>; remove?: string[] }) => void): void
  /** окно персонажа идёт или бежит по экрану: играть walk/run лицом в сторону dir */
  onWalk(cb: (state: WalkState) => void): void
  /** слой «Погружения» у маскота: киты, пузырьки, позы этапов (src/main/immerseMascot.ts) */
  /** подпись над Дипи («📱 Задача с телефона»); пустая строка убирает её */
  onChibiBadge(cb: (text: string) => void): void
  onImmerse(cb: (op: ImmerseOp) => void): void
  /** скорость шага плеера в px/с (со знаком): main двигает окно ровно с ней. supported=false — плеер не умеет ходить;
   *  stopped=true — Дипи дотормозила и встала: прогулка закончена */
  walkSpeed(velocity: number, supported: boolean, stopped?: boolean): void
  /** открыть настройки на нужном разделе (id раздела из схемы) */
  onPanelSection(cb: (id: string) => void): void
  activity(): void
  wake(): void
  sleep(): void
  openPanel(view?: PanelView): void
  /** открыть настройки и прокрутить к блоку (data-section), например «immersion-profiles» */
  openSettings(section: string): void
  closePanel(): void
  dragStart(offsetX: number, offsetY: number): void
  dragMove(): void
  dragEnd(): void
  /** клик по модельке; mods — зажатые Ctrl / Alt / Shift (для правил «Расширенные возможности» → «Настройка кликов») */
  chibiClick(mods?: ClickMods): void
  /** счётчик кликов над Дипи: новое значение или null — спрятать */
  onClickCounter(cb: (state: ClickCounterState | null) => void): void
  /** действия (включая действия плагинов) и анимации для конструктора правил кликов */
  clicksCatalog(): Promise<ClicksCatalog>
  /** правый клик по модельке: меню с окнами, сном и «Спрятать» */
  chibiMenu(): void
  /** окно меню: пункты от main, размер готового меню, выбор пункта, закрыть без выбора */
  onMenuItems(cb: (items: ChibiMenuEntry[]) => void): void
  menuReady(width: number, height: number): void
  menuPick(id: string): void
  menuClose(): void
  quit(): void
  openExternal(url: string): void
  /** Текст в буфер обмена (кнопки «Копировать» в чате). */
  copyText(text: string): void
  chatList(): Promise<ChatSessionMeta[]>
  /** Новый чат; folderId — папка для него, null — общий список. Без аргумента чат остаётся в папке открытого чата */
  chatNew(folderId?: string | null): Promise<ChatSessionMeta>
  chatLoad(id: string): Promise<ChatView>
  /** local: быстрая команда, ответ уже в ленте; quiet: снимок без текста лёг в ленту, модель его увидит со следующим вопросом; voice: текст надиктован голосом */
  chatSend(text: string, voice?: boolean): Promise<{ ok: boolean; error?: string; local?: boolean; quiet?: boolean }>
  chatStop(): void
  chatDelete(id: string): Promise<void>
  /** Переименовать чат; null — пустое имя или чат не найден */
  chatRename(id: string, title: string): Promise<ChatSessionMeta | null>
  /** Папки чатов: папки проектов и папки внутри них */
  chatFolders(): Promise<ChatFolder[]>
  chatFolderCreate(name: string, parentId?: string | null): Promise<ChatFolderResult>
  chatFolderRename(id: string, name: string): Promise<ChatFolderResult>
  /** deleteChats: удалить и чаты внутри; иначе они переедут на уровень выше */
  chatFolderDelete(id: string, deleteChats?: boolean): Promise<ChatFolderResult>
  chatFolderCollapse(id: string, collapsed: boolean): Promise<void>
  /** Положить чат в папку; folderId пустой — вернуть в общий список */
  chatMove(id: string, folderId?: string | null): Promise<ChatFolderResult>
  chatCurrent(): Promise<ChatView>
  /** «Сохранить» на карточке файла Дипи: диалог выбора места и копирование. Отмена — ok и canceled */
  chatSaveFile(id: string): Promise<{ ok: boolean; canceled?: boolean; error?: string; download?: RemoteDownloadRef }>
  /** «Показать в папке» на карточке файла Дипи */
  chatShowFile(id: string): Promise<{ ok: boolean; error?: string; download?: RemoteDownloadRef }>
  /** «Откатить» под ответом Дипи (или «Вернуть» точкой «до отката»): файлы текущего чата к прежнему виду */
  chatRestoreChanges(checkpoint: string): Promise<RestoreChangesResult>
  /** перенос из изолированной копии: ответ на карточку (только окно ПК, из которого отправлено сообщение) */
  sandboxTransferAnswer(planId: string, digest: string, approved: boolean): void
  sandboxTransferRollback(id: string): Promise<SandboxTransferRollbackResult>
  sandboxTransferStates(ids: string[]): Promise<Record<string, SandboxTransferState | null>>
  /** карточки этого окна, ожидающие ответа (после перезагрузки окна) */
  sandboxTransferPending(): Promise<SandboxTransferCard[]>
  onSandboxTransfer(cb: (card: SandboxTransferCard) => void): void
  onSandboxTransferResolved(cb: (r: SandboxTransferResolved) => void): void
  /**
   * Папка проекта текущего чата. pick: диалог выбора папки (папка становится разрешённой Дипи);
   * show: открыть в Проводнике; clear: убрать. Ответ: папка после действия.
   */
  chatProject(op: 'pick' | 'show' | 'clear'): Promise<{ ok: boolean; canceled?: boolean; project: ChatProject | null; error?: string }>
  /** «Сохранить» у чата: разговор в файл Markdown через диалог «Сохранить как». Отмена — ok и canceled */
  chatExport(id: string): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string; download?: RemoteDownloadRef }>
  /** choice — для карточки настройки: навсегда или на время */
  chatConfirm(id: string, approved: boolean, choice?: ConfirmChoice): void
  /** действующие изменения настроек, сделанные Дипи */
  settingsChanges(): Promise<SettingChangeInfo[]>
  /** вернуть как было: id записи, ключ или всё */
  revertSettings(target?: string): Promise<string>
  onSettingsChanges(cb: (changes: SettingChangeInfo[]) => void): void
  chatClearAttachment(): void
  /** 📎: выбрать файлы в окне Windows */
  chatPickFiles(): void
  /** вложить файлы по путям (перетаскивание в окно чата или на модельку) */
  chatAttachPaths(paths: string[]): void
  /** Ctrl+V картинки: main берёт её из буфера обмена */
  chatPasteImage(): void
  chatRemoveAttachment(index: number): void
  /** путь файла, который перетащили (webUtils.getPathForFile) */
  pathForFile(file: File): string
  /** файлы отпустили на модельку: вложить в текущий чат и открыть окно чата */
  chibiDropFiles(paths: string[]): void
  /** «Знакомство» (src/shared/welcome.ts): что показывает окно знакомства; null, если окно не нужно */
  welcomeGet(): Promise<WelcomeView | null>
  /** мастер: проверить ключ DeepSeek и сохранить его */
  welcomeKey(key: string): Promise<WelcomeKeyResult>
  /** мастер: как обращаться к пользователю (запись в память); пустая строка ничего не пишет */
  welcomeName(name: string): Promise<boolean>
  /** мастер закончен или пропущен: tour запускает обучение */
  welcomeFinish(tour: TourMode | 'none'): void
  /** карточка обучения: высота содержимого, main подгоняет окно */
  welcomeSize(height: number): void
  welcomeTour(op: TourOp): void
  /** открыть мастер или обучение заново (Настройки → Система) */
  welcomeOpen(mode: WelcomeMode): void
  /** действие пользователя для полного обучения из окна (вкладка панели) */
  welcomeEvent(event: TourEvent): void
  onWelcomeView(cb: (view: WelcomeView | null) => void): void
  /** подсветка элемента для обучения; null снимает её */
  onTourMark(cb: (mark: TourMark | null) => void): void
  /** пользователь печатает в диалоге: персонаж «слушает» */
  typing(active: boolean): void
  chatCaptureScreen(): void
  closePopup(): void
  /** строка быстрого вопроса: закрыть, перейти в маленькое окно, сообщить свою высоту */
  closeMini(): void
  expandMini(): void
  miniResize(height: number): void
  /** строку открыли (курсор в поле); сторона относительно Дипи: над ней, под ней или сбоку */
  onMiniOpen(cb: () => void): void
  onMiniSide(cb: (side: 'above' | 'below' | 'beside') => void): void
  /** перейти в другое окно диалога: маленькое (popup) или большое (panel); текущее закрывается, чат тот же */
  switchChatWindow(to: 'popup' | 'panel'): void
  /**
   * Большое окно в другой оболочке: app (обычное окно приложения «На весь экран») или float (окно у Дипи).
   * Новое окно открывается на той же вкладке и том же разделе настроек, старое закрывается.
   */
  switchPanelShell(shell: 'float' | 'app', view: PanelView, section?: string | null): void
  /** «Выбрать картинку…» для обоев окна приложения: копия в папке данных, «Обои» становятся «Своя картинка» */
  wallpaperPick(): Promise<{ ok: boolean; canceled?: boolean; error?: string; bundle?: SettingsBundle }>
  getBalance(force?: boolean): Promise<BalanceInfo>
  limitsState(): Promise<LimitState>
  limitsSetPassword(password: string, current?: string): Promise<{ ok: boolean; error?: string }>
  /** сбросить один лимит или все (what='all'); пароль обязателен */
  limitsReset(password: string, what?: LimitId | 'all'): Promise<{ ok: boolean; error?: string; state: LimitState }>
  /** разблокировать изменение лимитов паролем на 10 минут; password=null — заблокировать сразу */
  limitsUnlock(password: string | null): Promise<{ ok: boolean; error?: string; state: LimitState }>
  statsSummary(): Promise<StatsSummary>
  statsDaily(days: number): Promise<Array<{ date: string; cost: number; requests: number }>>
  statsHeatmap(days: number): Promise<HeatmapData>
  statsExport(): Promise<{ ok: boolean; path?: string; rows?: number; error?: string; download?: RemoteDownloadRef }>
  statsActivity(): Promise<{ awakeMs: number; pilotMs: number; wakeups: number }>
  /** «Экономия»: сколько сэкономлено (сегодня, месяц, всего) — из userData/economy/stats.json */
  economyStats(): Promise<EconomyStats>
  economyReset(): Promise<EconomyStats>
  settingsExport(): Promise<{ ok: boolean; path?: string; error?: string; download?: RemoteDownloadRef }>
  settingsImport(): Promise<{ ok: boolean; count?: number; skipped?: number; bundle?: SettingsBundle; error?: string; canceled?: boolean }>
  /** Полный файл: все настройки схемы, расписание, MCP, плагины, «Погружение» и обои */
  settingsExportAll(): Promise<{ ok: boolean; path?: string; error?: string; download?: RemoteDownloadRef }>
  settingsImportAll(): Promise<AllSettingsImportResult>
  hotkeyErrors(): Promise<string[]>
  showItem(path: string): void
  pilotState(): Promise<PilotStatus>
  pilotToggle(): void
  onPilot(cb: (state: PilotStatus) => void): void
  onShield(cb: (state: { active: boolean }) => void): void
  updateState(): Promise<UpdateState>
  updateCheck(): Promise<UpdateState>
  updateDownload(): Promise<void>
  updateInstall(): void
  onUpdate(cb: (state: UpdateState) => void): void
  onLimits(cb: (state: LimitState) => void): void
  onChatEvent(cb: (event: ChatEvent) => void): void
  /** «Погружение»: настройки режима, тумблер, модели, строка статуса задачи */
  immersionGet(): Promise<ImmersionConfig>
  immersionToggle(enabled: boolean): Promise<ImmersionConfig>
  /** профили погружения: создать, дублировать, переименовать, изменить параметры, удалить */
  immersionProfile(op: ProfileOp): Promise<ProfileResult>
  /** библиотека ролей участников (одна на все профили) и черновики помощников, которых создала Дипи */
  immersionRole(op: RoleOp): Promise<RoleResult>
  /** шаги, консультации и напоминание о расходе: одни на все профили */
  immersionLimits(limits: ImmersionLimits): Promise<ImmersionConfig>
  /** сколько чатов выбрали профиль */
  immersionProfileUsage(id: string): Promise<number>
  /** профиль погружения чата (без sessionId — текущего); удалённый или неизвестный — «Стандартный» */
  immersionChatProfile(sessionId?: string): Promise<string>
  immersionSetChatProfile(sessionId: string, profileId: string): Promise<{ ok: boolean; profileId: string }>
  onImmersionChatProfile(cb: (change: { sessionId: string; profileId: string }) => void): void
  immersionModels(force?: boolean): Promise<ModelInfo[]>
  immersionStatus(): Promise<ImmersionStatus | null>
  immersionPlain(): Promise<{ ok: boolean; error?: string }>
  onImmersion(cb: (config: ImmersionConfig) => void): void
  /** «Расширенные возможности»: данные чата (без sessionId: текущего), настройки плагина и шаблоны */
  extendedState(sessionId?: string): Promise<ExtendedState>
  /** закреплённое, память, план и настройки чата */
  extendedOp(sessionId: string, op: ChatOp): Promise<ExtendedReply>
  /** шаблоны: сохранить из чата, перезаписать, переименовать, удалить, для новых чатов, применить к чату */
  extendedTemplate(sessionId: string, op: TemplateCall): Promise<ExtendedReply>
  /** закрепить или открепить сообщение чата (по времени сообщения) */
  extendedPinMessage(sessionId: string, ts: number): Promise<ExtendedReply>
  /** окно выбора файлов (только ПК); null: выбор отменён */
  extendedPinFiles(sessionId: string): Promise<ExtendedReply | null>
  /** закрепить перетащенные файлы (только ПК) */
  extendedPinPaths(sessionId: string, paths: string[]): Promise<ExtendedReply>
  /** закреплённая картинка целиком (data URL) */
  extendedPinImage(sessionId: string, pinId: string): Promise<string | null>
  /** новый чат по шаблону; пустой id: без шаблона; folderId — папка для него, null — общий список, без аргумента — папка открытого чата */
  extendedNewChat(templateId: string, folderId?: string | null): Promise<ChatSessionMeta>
  /** закрепить мини-чат: не прячется при клике мимо */
  extendedPopupPin(pinned: boolean): Promise<boolean>
  onExtendedChanged(cb: (change: { sessionId: string }) => void): void
  onExtendedPopupPin(cb: (pinned: boolean) => void): void
  /** «Плагины»: список установленных и каталога */
  pluginsList(): Promise<PluginsView>
  /** декларативный интерфейс активных плагинов (виджеты, секции, пункты меню) */
  pluginsUi(): Promise<PluginUiView>
  /** вызвать контрол плагина: op set (значение) или run (кнопка) */
  pluginsUiCall(pluginId: string, controlId: string, op: 'set' | 'run', value?: string | number | boolean): Promise<{ ok: boolean; error?: string; value?: string | number | boolean }>
  /** пункт меню Дипи от плагина */
  pluginsMenuRun(pluginId: string, id: string): Promise<{ ok: boolean; error?: string; value?: string }>
  /** плагин обновил свой интерфейс (host.ui.refresh) */
  onPluginsUiChanged(cb: () => void): void
  /** установить плагин из каталога (id записи; у встроенных — переустановить из приложения) */
  pluginsInstall(id: string): Promise<PluginOpResult>
  /** установить из zip-архива или папки (диалог выбора) */
  pluginsInstallFile(): Promise<PluginOpResult>
  /** обновить плагин из каталога */
  pluginsUpdate(id: string): Promise<PluginOpResult>
  /** удалить плагин; keepData — сохранить его настройки на случай переустановки */
  pluginsUninstall(id: string, keepData: boolean): Promise<PluginOpResult>
  /** включить/выключить плагин без удаления */
  pluginsSetEnabled(id: string, enabled: boolean): Promise<PluginOpResult>
  pluginsSetSetting(id: string, key: string, value: PluginValue): Promise<PluginOpResult>
  pluginsResetSettings(id: string): Promise<PluginOpResult>
  /** открыть папку плагина в проводнике */
  pluginsOpenFolder(id: string): void
  /** перечитать удалённый каталог */
  pluginsRefresh(): Promise<PluginsView>
  /** любое изменение в плагинах: установка, обновление, настройки, каталог */
  onPluginsChanged(cb: (view: PluginsView) => void): void
  /** Расписание и история запусков. На телефоне доступен только просмотр. */
  scheduleList(): Promise<ScheduleTask[]>
  scheduleSave(draft: ScheduleDraft & { id?: string }): Promise<ScheduleResult>
  scheduleRemove(id: string): Promise<ScheduleResult>
  scheduleSet(id: string, patch: SchedulePatch): Promise<ScheduleResult>
  scheduleRun(id: string): Promise<ScheduleResult>
  onScheduleChanged(cb: (tasks: ScheduleTask[]) => void): void

  /** Серверы MCP: список, изменения, проверка, импорт конфигов Claude Desktop, Cursor, VS Code. */
  mcpList(): Promise<McpView>
  mcpSave(draft: McpServerDraft): Promise<McpOpResult>
  mcpRemove(id: string): Promise<McpOpResult>
  mcpSet(id: string, patch: McpPatch): Promise<McpOpResult>
  mcpRestart(id: string): Promise<McpOpResult>
  mcpSources(): Promise<McpConfigSource[]>
  mcpParse(input: McpImportInput): Promise<{ items: McpImportItem[]; errors: string[] }>
  mcpImport(input: McpImportInput & { names: string[] }): Promise<McpImportResult>
  onMcpChanged(cb: (view: McpView) => void): void
  /** установка из файла, второй шаг: выбранные разрешения */
  pluginsInstallStaged(token: string, grants: string[]): Promise<PluginOpResult>
  pluginsDiscardStaged(token: string): Promise<PluginsView>
  /** выдать или забрать разрешение локального плагина */
  pluginsSetPermission(id: string, permission: string, granted: boolean): Promise<PluginOpResult>
  /** вызов из HTML-окна плагина: deepe.call(method, data) */
  pluginsViewCall(pluginId: string, viewId: string, method: string, data: JsonValue): Promise<{ ok: boolean; error?: string; data?: JsonValue }>
  /** сообщение плагина его HTML-окнам (host.ui.post) */
  onPluginsViewMessage(cb: (msg: { pluginId: string; view: string | null; message: JsonValue }) => void): void

  // --- Раздел «Опыт» (этап 5) ---
  experienceOverview(): Promise<ExperienceOverview>
  experienceList(query?: ExperienceListQuery): Promise<ExperienceListPage>
  experienceGet(id: string): Promise<ExperienceCardDetail | null>
  experienceSummaries(ids: string[]): Promise<Record<string, { title: string } | null>>
  experienceEdit(id: string, revision: number, draft: Partial<ExperienceDraft>): Promise<ExperienceEditResult>
  experiencePin(id: string, revision: number, pinned: boolean): Promise<ExperienceEditResult>
  experienceArchive(id: string, revision: number, archived: boolean, reason?: string): Promise<ExperienceEditResult>
  experienceDelete(id: string, revision: number): Promise<{ ok: boolean; error?: string }>
  experienceRestoreVersion(id: string, revision: number, versionId: string): Promise<ExperienceEditResult>
  experienceFeedback(input: ExperienceFeedbackInput): Promise<ExperienceFeedbackResult>
  experienceProposals(status?: ProposalStatus): Promise<ExperienceProposalView[]>
  experienceAcceptProposal(proposalId: string): Promise<{ status: string; proposal?: ExperienceProposal; error?: string }>
  experienceResolveProposal(proposalId: string): Promise<{ status: string; proposal?: ExperienceProposal }>
  experienceRejectProposal(proposalId: string): Promise<{ status: string; proposal?: ExperienceProposal }>
  experienceReports(): Promise<ExperienceReportsView>
  experienceRunReview(): Promise<{ status: string; reason: string }>
  experienceCancelReview(): void
  experienceClear(): Promise<{ ok: boolean; removed: number; error?: string }>
  experienceExport(password: string, includeArchived: boolean): Promise<ExperienceExportResult>
  experienceImportPreview(password: string): Promise<ExperienceImportPreview>
  experienceImportConfirm(token: string, strategy: ExperienceImportStrategy): Promise<ExperienceImportResult>
  onExperienceChanged(cb: () => void): void
  onExperienceReviewProgress(cb: (progress: ExperienceReviewProgress) => void): void
}
