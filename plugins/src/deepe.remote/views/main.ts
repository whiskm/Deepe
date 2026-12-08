// Окно настроек «Удалённого подключения» (раздел 13.1 docs/REMOTE_PLAN.md).
// Сервер не настроен: мастер из 5 шагов. Настроен: подключение, устройства, сервер, журнал.
// window.deepe даёт /__deepe__/view.js: call вызывает метод плагина (pc/remote.ts), on получает его сообщения.
import qrcode from 'qrcode-generator'
import type { DeployStep } from '../pc/deploy.ts'
import type { DeviceView, JournalView, RemoteView, Reply, ViewMessage } from '../pc/view.ts'
import { LIMITS } from '../shared/protocol.ts'

interface ViewBridge {
  call(method: string, data?: unknown): Promise<unknown>
  on(handler: (message: unknown) => void): () => void
}

type FolderId = 'desktop' | 'documents' | 'downloads'
type CheckReply = Reply & { accounts?: Array<{ id: string; name: string }>; subdomains?: { [id: string]: string } }
type DeployReply = Reply & { ready?: boolean; url?: string; rebind?: boolean }
type FoldersReply = { options: Array<{ id: FolderId; path: string; on: boolean }>; asked: boolean }

const bridge = (window as unknown as { deepe: ViewBridge }).deepe

const STEP_LABELS: Record<DeployStep, string> = {
  token: 'Проверка токена',
  subdomain: 'Поддомен workers.dev',
  upload: 'Загрузка сервера',
  route: 'Включение адреса',
  health: 'Проверка сервера (до 5 минут)'
}
const STEPS = Object.keys(STEP_LABELS) as DeployStep[]

const KIND_LABELS: Record<string, string> = {
  task: 'Задача',
  file: 'Файл на телефон',
  upload: 'Файл с телефона',
  pair: 'Привязка',
  paired: 'Привязано',
  pair_refused: 'Отказ в привязке',
  push: 'Уведомления',
  password: 'Пароль',
  revoked: 'Отключено',
  server: 'Сервер',
  error: 'Ошибка',
  login: 'Вход',
  login_failed: 'Неудачный вход'
}

const FOLDER_LABELS: Record<FolderId, string> = { desktop: 'Рабочий стол', documents: 'Документы', downloads: 'Загрузки' }

// ─── мелочи DOM ──────────────────────────────────────────────────────────────

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

function button(label: string, run: () => void | Promise<void>, cls = ''): HTMLButtonElement {
  const node = el('button', cls, label)
  node.type = 'button'
  node.addEventListener('click', () => {
    node.disabled = true
    void Promise.resolve()
      .then(run)
      .finally(() => {
        node.disabled = false
      })
  })
  return node
}

function input(type: 'text' | 'password', placeholder = '', max = 400): HTMLInputElement {
  const node = el('input')
  node.type = type
  node.placeholder = placeholder
  node.maxLength = max
  node.autocomplete = 'off'
  node.spellcheck = false
  return node
}

function field(label: string, control: HTMLElement, hint = ''): HTMLLabelElement {
  const node = el('label')
  node.append(el('span', '', label), control)
  if (hint) node.append(el('span', 'hint', hint))
  return node
}

function card(title: string): HTMLDivElement {
  const node = el('div', 'card')
  node.append(el('h2', '', title))
  return node
}

function when(ts: number): string {
  return new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function call<T extends object>(method: string, data?: unknown): Promise<T> {
  return (await bridge.call(method, data)) as T
}

/** QR-код адреса: SVG из модулей, тёмные клетки на белом фоне. */
function qr(text: string): HTMLDivElement {
  const box = el('div', 'qr')
  const code = qrcode(0, 'M')
  code.addData(text)
  code.make()
  const n = code.getModuleCount()
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', `0 0 ${n + 4} ${n + 4}`)
  svg.setAttribute('shape-rendering', 'crispEdges')
  const path = document.createElementNS(NS, 'path')
  let d = ''
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (code.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`
  path.setAttribute('d', d)
  path.setAttribute('fill', '#000')
  svg.append(path)
  box.append(svg)
  return box
}

/** Длина пароля полоской: красная до минимума, зелёная после. */
function passwordMeter(source: HTMLInputElement): HTMLDivElement {
  const box = el('div', 'col')
  const meter = el('div', 'meter')
  const bar = el('span')
  meter.append(bar)
  const text = el('span', 'hint')
  const update = (): void => {
    const len = source.value.length
    bar.style.width = `${Math.min(100, (len / (LIMITS.password.min * 1.6)) * 100)}%`
    bar.classList.toggle('good', len >= LIMITS.password.min)
    text.textContent = len >= LIMITS.password.min ? `${len} символов` : `${len} из ${LIMITS.password.min} символов`
  }
  source.addEventListener('input', update)
  update()
  box.append(meter, text)
  return box
}

// ─── состояние окна ──────────────────────────────────────────────────────────

const root = (): HTMLElement => document.getElementById('root') ?? document.body
let state: RemoteView | null = null
let mode: 'wizard' | 'dash' | '' = ''
const progress = new Map<DeployStep, 'run' | 'done'>()
let progressBox: HTMLOListElement | null = null

function renderProgress(): void {
  if (!progressBox) return
  progressBox.replaceChildren(
    ...STEPS.map((step) => {
      const li = el('li', progress.get(step) ?? '', STEP_LABELS[step])
      return li
    })
  )
}

function newProgress(): HTMLOListElement {
  progress.clear()
  progressBox = el('ol', 'progress')
  renderProgress()
  return progressBox
}

function render(): void {
  if (!state) return
  const want = state.configured ? 'dash' : 'wizard'
  if (want !== mode) {
    mode = want
    root().replaceChildren(want === 'dash' ? dash.build() : wizard.build())
  }
  if (mode === 'dash') dash.update(state)
}

// ─── мастер ──────────────────────────────────────────────────────────────────

const wizard = {
  step: 1,
  token: '',
  accounts: [] as Array<{ id: string; name: string }>,
  subdomains: {} as { [id: string]: string },
  accountId: '',
  subdomain: '',
  remember: true,
  box: null as HTMLDivElement | null,

  build(): HTMLElement {
    this.box = el('div')
    this.show(this.step)
    return this.box
  },

  show(step: number): void {
    this.step = step
    if (!this.box) return
    const bar = el('div', 'steps')
    for (let i = 1; i <= 5; i++) bar.append(el('span', i <= step ? 'on' : ''))
    const body = [this.account, this.tokenStep, this.password, this.folders, this.deploy][step - 1]
    this.box.replaceChildren(bar, body.call(this))
  },

  nav(back: boolean, next: (() => void | Promise<void>) | null, nextLabel = 'Дальше'): HTMLDivElement {
    const row = el('div', 'row')
    if (back) row.append(button('Назад', () => this.show(this.step - 1)))
    if (next) row.append(button(nextLabel, next, 'primary'))
    return row
  },

  account(): HTMLElement {
    const box = card('Шаг 1 из 5. Аккаунт Cloudflare')
    box.append(
      el('p', '', 'Сервер для телефона работает в вашем аккаунте Cloudflare. Это бесплатно, карта не нужна.'),
      el('p', 'muted', 'Аккаунт уже есть: нажмите «Дальше». Нет: зарегистрируйтесь и вернитесь сюда.')
    )
    const row = el('div', 'row')
    row.append(button('Открыть Cloudflare', () => void bridge.call('open', { to: 'signup' })), button('Инструкция', () => void bridge.call('open', { to: 'guide' })))
    box.append(row, this.nav(false, () => this.show(2)))
    return box
  },

  tokenStep(): HTMLElement {
    const box = card('Шаг 2 из 5. Ключ Cloudflare')
    box.append(
      el('p', '', 'Кнопка ниже открывает страницу создания ключа с уже выбранным правом. Там нажмите Continue to summary, затем Create Token и скопируйте ключ.'),
      el('p', 'hint', 'Страница пустая: My Profile → API Tokens → Create Token → Custom token, право Account → Workers Scripts → Edit.')
    )
    const open = el('div', 'row')
    open.append(button('Создать ключ в Cloudflare', () => void bridge.call('open', { to: 'token' }), 'primary'))
    const token = input('password', 'Ключ Cloudflare')
    token.value = this.token
    const status = el('p', 'hint')
    const details = el('div', 'col')
    const next = el('div')
    const showDetails = (): void => {
      details.replaceChildren()
      next.replaceChildren()
      if (this.accounts.length === 0) {
        next.append(this.nav(true, null))
        return
      }
      if (this.accounts.length > 1) {
        const select = el('select')
        for (const a of this.accounts) {
          const option = el('option', '', a.name)
          option.value = a.id
          select.append(option)
        }
        select.value = this.accountId
        select.addEventListener('change', () => {
          this.accountId = select.value
          showDetails()
        })
        details.append(field('Аккаунт', select))
      }
      const existing = this.subdomains[this.accountId] ?? ''
      if (existing) {
        details.append(el('p', 'hint', `Адрес сервера: https://deepe-remote.${existing}.workers.dev`))
      } else {
        const sub = input('text', 'например, ivan-home', 63)
        sub.value = this.subdomain
        sub.addEventListener('input', () => {
          this.subdomain = sub.value.trim().toLowerCase()
        })
        details.append(field('Имя поддомена workers.dev', sub, 'У аккаунта ещё нет поддомена. Латиница, цифры и дефис. Адрес будет deepe-remote.<имя>.workers.dev'))
      }
      const remember = el('input')
      remember.type = 'checkbox'
      remember.checked = this.remember
      remember.addEventListener('change', () => {
        this.remember = remember.checked
      })
      const label = el('label', 'check')
      label.append(remember, el('span', '', 'Запомнить ключ на этом ПК (зашифрован). Нужно, чтобы сервер обновлялся сам'))
      details.append(label)
      next.append(
        this.nav(true, () => {
          if (!existing && !this.subdomain) {
            status.textContent = 'Введите имя поддомена'
            status.className = 'hint error'
            return
          }
          this.show(3)
        })
      )
    }
    const check = button('Проверить', async () => {
      this.token = token.value.trim()
      this.accounts = []
      status.className = 'hint'
      status.textContent = 'Проверяю…'
      const reply = await call<CheckReply>('checkToken', { token: this.token }).catch((err: unknown): CheckReply => ({ ok: false, error: message(err) }))
      if (!reply.ok || !reply.accounts) {
        status.className = 'hint error'
        status.textContent = reply.error ?? 'Ключ не подошёл'
        showDetails()
        return
      }
      if (reply.accounts.length === 0) {
        status.className = 'hint error'
        status.textContent = 'Ключ не видит ни одного аккаунта. Проверьте право Account → Workers Scripts → Edit'
        showDetails()
        return
      }
      this.accounts = reply.accounts
      this.subdomains = reply.subdomains ?? {}
      if (!this.accounts.some((a) => a.id === this.accountId)) this.accountId = this.accounts[0]?.id ?? ''
      status.className = 'hint ok'
      status.textContent = 'Ключ подходит'
      showDetails()
    })
    const row = el('div', 'row')
    row.append(check)
    const form = el('div', 'col')
    form.append(field('Ключ', token))
    box.append(open, form, row, status, details, next)
    showDetails()
    return box
  },

  password(): HTMLElement {
    const box = card('Шаг 3 из 5. Пароль')
    if (state?.passwordSet) {
      box.append(el('p', '', 'Пароль уже задан. Сменить его можно после настройки, в разделе «Сервер».'), this.nav(true, () => this.show(4)))
      return box
    }
    box.append(el('p', '', `Пароль вводят на телефоне при привязке. Не короче ${LIMITS.password.min} символов. На сервер он не попадает.`))
    const first = input('password', 'Пароль', LIMITS.password.max)
    const second = input('password', 'Ещё раз', LIMITS.password.max)
    const status = el('p', 'hint error')
    const form = el('div', 'col')
    form.append(field('Пароль', first), passwordMeter(first), field('Повторите пароль', second))
    box.append(
      form,
      status,
      this.nav(true, async () => {
        if (first.value !== second.value) {
          status.textContent = 'Пароли не совпадают'
          return
        }
        const reply = await call<Reply>('setPassword', { old: '', next: first.value })
        if (!reply.ok) {
          status.textContent = reply.error ?? 'Пароль не сохранился'
          return
        }
        this.show(4)
      })
    )
    return box
  },

  folders(): HTMLElement {
    const box = card('Шаг 4 из 5. Папки для файлов')
    box.append(el('p', '', 'Дипи отправляет на телефон файлы только из «Разрешённых папок». Отметьте, какие папки добавить. Это можно поменять в настройках Deepe.'))
    const list = el('div', 'col')
    const checks = new Map<FolderId, HTMLInputElement>()
    box.append(list)
    void call<FoldersReply>('folders').then((reply) => {
      for (const option of reply.options) {
        const check = el('input')
        check.type = 'checkbox'
        check.checked = option.on
        checks.set(option.id, check)
        const label = el('label', 'check')
        label.append(check, el('span', '', `${FOLDER_LABELS[option.id]}: `), el('span', 'mono hint', option.path))
        list.append(label)
      }
    })
    box.append(
      this.nav(true, async () => {
        const ids = [...checks].filter(([, check]) => check.checked).map(([id]) => id)
        await call<Reply>('setFolders', { ids })
        this.show(5)
      })
    )
    return box
  },

  deploy(): HTMLElement {
    const box = card('Шаг 5 из 5. Создание сервера')
    box.append(el('p', '', 'Плагин загрузит сервер в ваш аккаунт Cloudflare и включит его адрес. Обычно это минута, новый поддомен иногда появляется через несколько минут.'))
    const list = newProgress()
    const status = el('p', 'hint')
    const extra = el('div')
    const run = async (rebind: boolean): Promise<void> => {
      status.className = 'hint'
      status.textContent = 'Идёт развёртывание…'
      extra.replaceChildren()
      progress.clear()
      renderProgress()
      const reply = await call<DeployReply>('deploy', {
        token: this.token,
        accountId: this.accountId,
        subdomain: this.subdomains[this.accountId] ? '' : this.subdomain,
        remember: this.remember,
        rebind
      }).catch((err: unknown): DeployReply => ({ ok: false, error: message(err) }))
      if (reply.ok) {
        status.className = 'hint ok'
        status.textContent = reply.ready ? 'Сервер работает' : 'Сервер создан, адрес ещё не доступен. ПК подключится сам, когда адрес появится'
        dash.notice = reply.ready ? '' : 'Сервер создан, адрес ещё не доступен. ПК подключится сам, когда адрес появится.'
        return
      }
      status.className = 'hint error'
      status.textContent = reply.error ?? 'Развёртывание не удалось'
      if (reply.rebind) {
        extra.append(
          el('p', '', 'Сервер уже привязан к другому ПК. Привязать его к этому ПК? Телефоны придётся привязать заново.'),
          button('Привязать к этому ПК', () => run(true), 'primary')
        )
      }
    }
    box.append(list, status, extra, this.nav(true, () => run(false), 'Создать сервер'))
    return box
  }
}

// ─── после настройки ─────────────────────────────────────────────────────────

const dash = {
  notice: '',
  keys: el('div'),
  password: el('div'),
  status: el('p'),
  address: el('div'),
  addressUrl: '',
  devices: el('div'),
  server: el('div'),
  serverForm: el('div'),
  journal: el('div'),
  serverAudit: false,

  build(): HTMLElement {
    const box = el('div')
    const connection = card('Подключение')
    connection.append(this.status, this.address)
    const devices = card('Устройства')
    devices.append(this.devices)
    const server = card('Сервер')
    server.append(this.server, this.serverForm)
    const journal = card('Журнал')
    journal.append(this.journal)
    this.addressUrl = ''
    box.append(this.keys, this.password, connection, devices, server, journal)
    return box
  },

  update(s: RemoteView): void {
    this.updateKeys(s)
    if (!s.passwordSet && this.password.childElementCount === 0) this.password.append(this.passwordForm(false))
    if (s.passwordSet && this.password.dataset['first'] === '1') this.password.replaceChildren()
    const dot = el('span', `dot ${s.link}`)
    this.status.replaceChildren(dot, document.createTextNode(s.linkText))
    if (this.addressUrl !== s.url) this.updateAddress(s)
    this.updateDevices(s)
    this.updateServer(s)
    this.updateJournal(s)
  },

  updateKeys(s: RemoteView): void {
    if (!s.keysError) {
      this.keys.replaceChildren()
      return
    }
    if (this.keys.childElementCount > 0) return
    const box = card('Ключи ПК')
    const status = el('p', 'hint error')
    box.append(
      el('p', 'error', s.keysError),
      el('p', '', 'Новые ключи: телефоны придётся привязать заново, а сервер обновить кнопкой «Обновить сервер» с привязкой к этому ПК.'),
      button('Создать новые ключи', async () => {
        const reply = await call<Reply>('resetKeys')
        status.textContent = reply.ok ? '' : (reply.error ?? 'Ключи не создались')
      }),
      status
    )
    this.keys.append(box)
  },

  updateAddress(s: RemoteView): void {
    this.addressUrl = s.url
    this.address.replaceChildren()
    if (!s.url) return
    const row = el('div', 'row')
    row.append(
      button('Копировать адрес', () => void bridge.call('copy', { text: s.url })),
      button('Переподключить', () => void bridge.call('reconnect'))
    )
    const text = el('div', 'grow')
    text.append(
      el('p', 'mono', s.url),
      el('p', 'hint', 'Откройте адрес на телефоне или наведите камеру на код, затем введите пароль. На ПК появится окно с кодом.'),
      row
    )
    if (s.manual) text.append(el('p', 'hint', 'Адрес задан переменной DEEPE_REMOTE_URL: режим проверки, развёртывания нет.'))
    const box = el('div', 'conn')
    box.append(qr(s.url), text)
    this.address.append(box)
  },

  updateDevices(s: RemoteView): void {
    const box = this.devices
    const list = el('ul', 'plain')
    for (const device of s.devices) list.append(this.device(device))
    const children: HTMLElement[] = []
    if (s.devices.length === 0) children.push(el('p', 'muted', 'Устройств нет. Откройте адрес на телефоне и введите пароль.'))
    else children.push(list)
    if (!s.acceptDevices) children.push(el('p', 'hint', 'Приём новых устройств выключен: поле «Принимать новые устройства» выше.'))
    children.push(el('p', 'hint', 'Устройство, которое не заходило 30 дней, отключается само.'))
    // кнопка «Отключить» в режиме подтверждения не пересоздаётся
    if (box.querySelector('[data-confirm="1"]')) return
    box.replaceChildren(...children)
  },

  device(device: DeviceView): HTMLLIElement {
    const li = el('li')
    const info = el('span', 'grow')
    const dot = el('span', `dot ${device.online ? 'online' : ''}`)
    const seen = device.online ? 'в сети' : device.lastSeen ? `был в сети ${when(device.lastSeen)}` : 'ещё не заходило'
    info.append(dot, el('b', '', device.name), el('span', 'hint', `  добавлено ${when(device.addedAt)}, ${seen}`))
    const revoke = el('button', '', 'Отключить')
    revoke.type = 'button'
    revoke.addEventListener('click', () => {
      if (revoke.dataset['confirm'] !== '1') {
        revoke.dataset['confirm'] = '1'
        revoke.textContent = 'Точно отключить?'
        setTimeout(() => {
          if (!revoke.isConnected) return
          revoke.dataset['confirm'] = ''
          revoke.textContent = 'Отключить'
        }, 4000)
        return
      }
      revoke.dataset['confirm'] = ''
      void bridge.call('revoke', { deviceId: device.id })
    })
    li.append(info, revoke)
    return li
  },

  updateServer(s: RemoteView): void {
    const box = this.server
    const children: HTMLElement[] = []
    if (this.notice) children.push(el('p', 'hint', this.notice))
    if (s.manual) {
      children.push(el('p', 'hint', 'Сервер задан вручную, обновление и удаление выключены.'))
    } else if (s.server) {
      children.push(el('p', '', `Поддомен ${s.server.subdomain}.workers.dev, загружен ${when(s.server.deployedAt)}`))
    }
    children.push(el('p', 'hint', `Версия сервера: ${s.serverVersion || 'неизвестна'}, плагина: ${s.version}`))
    if (s.outdated) children.push(el('p', 'error', s.tokenSaved ? 'Сервер устарел. Плагин обновит его сам при следующем подключении.' : 'Сервер устарел. Нажмите «Обновить сервер».'))
    if (s.busy) children.push(el('p', 'hint', `Сейчас идёт: ${s.busy}…`))
    const row = el('div', 'row')
    if (!s.manual && s.server) row.append(button('Обновить сервер', () => this.withToken('updateServer', 'Обновить сервер')))
    row.append(button('Сменить пароль', () => this.serverForm.replaceChildren(this.passwordForm(true))))
    if (s.tokenSaved) row.append(button('Забыть ключ Cloudflare', () => void bridge.call('forgetToken')))
    if (!s.manual && s.server) row.append(button('Удалить сервер', () => this.confirmRemove()))
    children.push(row)
    for (const b of row.querySelectorAll('button')) b.disabled = Boolean(s.busy)
    box.replaceChildren(...children)
  },

  /** Обновление и удаление: ключ Cloudflare сохранён или его просят здесь же. */
  withToken(method: 'updateServer' | 'removeServer', label: string): void {
    const run = async (token: string | undefined, rebind: boolean): Promise<void> => {
      const form = this.serverForm
      const status = el('p', 'hint', 'Подождите…')
      const list = method === 'updateServer' ? newProgress() : null
      form.replaceChildren(...(list ? [list] : []), status)
      const reply = await call<DeployReply>(method, { token, rebind }).catch((err: unknown): DeployReply => ({ ok: false, error: message(err) }))
      if (reply.ok) {
        status.className = 'hint ok'
        status.textContent = method === 'updateServer' ? (reply.ready ? 'Сервер обновлён' : 'Сервер загружен, адрес ещё не отвечает') : 'Сервер удалён'
        return
      }
      status.className = 'hint error'
      status.textContent = reply.error ?? 'Не получилось'
      if (reply.rebind) {
        form.append(
          el('p', '', 'Сервер привязан к другим ключам ПК. Привязать его к этому ПК? Телефоны придётся привязать заново.'),
          button('Привязать к этому ПК', () => run(token, true), 'primary')
        )
      }
    }
    if (state?.tokenSaved) {
      void run(undefined, false)
      return
    }
    const token = input('password', 'Ключ Cloudflare')
    const box = el('div', 'col')
    const row = el('div', 'row')
    row.append(button(label, () => run(token.value.trim(), false), 'primary'), button('Отмена', () => this.serverForm.replaceChildren()))
    box.append(field('Ключ Cloudflare не сохранён на этом ПК. Вставьте его', token), row)
    this.serverForm.replaceChildren(box)
  },

  confirmRemove(): void {
    const box = el('div', 'col')
    const row = el('div', 'row')
    row.append(
      button('Удалить сервер', () => this.withToken('removeServer', 'Удалить сервер'), 'primary'),
      button('Отмена', () => this.serverForm.replaceChildren())
    )
    box.append(el('p', 'error', 'Сервер и его данные будут стёрты, телефоны отключатся. Чаты на ПК останутся.'), row)
    this.serverForm.replaceChildren(box)
  },

  passwordForm(change: boolean): HTMLElement {
    const box = el('div', change ? 'col' : 'card')
    if (!change) {
      box.append(el('h2', '', 'Пароль'), el('p', '', `Задайте пароль для привязки телефонов, не короче ${LIMITS.password.min} символов.`))
      this.password.dataset['first'] = '1'
    }
    const old = input('password', 'Текущий пароль', LIMITS.password.max)
    const first = input('password', 'Новый пароль', LIMITS.password.max)
    const second = input('password', 'Ещё раз', LIMITS.password.max)
    const status = el('p', 'hint')
    if (change) box.append(field('Текущий пароль', old))
    box.append(field('Новый пароль', first), passwordMeter(first), field('Повторите пароль', second), status)
    const row = el('div', 'row')
    row.append(
      button('Сохранить пароль', async () => {
        if (first.value !== second.value) {
          status.className = 'hint error'
          status.textContent = 'Пароли не совпадают'
          return
        }
        const reply = await call<Reply>('setPassword', { old: old.value, next: first.value })
        status.className = reply.ok ? 'hint ok' : 'hint error'
        status.textContent = reply.ok ? 'Пароль сохранён. Уже привязанные телефоны работают как раньше' : (reply.error ?? 'Пароль не сохранился')
        if (reply.ok) old.value = first.value = second.value = ''
      }, 'primary')
    )
    if (change) row.append(button('Закрыть', () => this.serverForm.replaceChildren()))
    box.append(row)
    return box
  },

  updateJournal(s: RemoteView): void {
    const entries: JournalView[] = this.serverAudit ? s.serverAudit : s.journal
    const list = el('ul', 'plain journal')
    for (const entry of entries) {
      const li = el('li')
      li.append(el('time', '', when(entry.ts)), el('span', 'grow', `${KIND_LABELS[entry.kind] ?? entry.kind}: ${entry.detail}`))
      list.append(li)
    }
    const row = el('div', 'row')
    row.append(
      button(this.serverAudit ? 'Журнал ПК' : 'Журнал сервера', () => {
        this.serverAudit = !this.serverAudit
        if (this.serverAudit) void bridge.call('audit')
        if (state) this.updateJournal(state)
      })
    )
    const empty = el('p', 'muted', this.serverAudit ? 'Сервер ещё не прислал журнал. Он приходит, когда ПК в сети.' : 'Записей нет.')
    this.journal.replaceChildren(entries.length > 0 ? list : empty, row)
  }
}

// ─── запуск ──────────────────────────────────────────────────────────────────

function onMessage(raw: unknown): void {
  if (typeof raw !== 'object' || raw === null || !('type' in raw)) return
  const msg = raw as ViewMessage
  if (msg.type === 'state') {
    state = msg.state
    render()
  } else if (msg.type === 'deploy') {
    progress.set(msg.step, msg.done ? 'done' : 'run')
    renderProgress()
  }
}

window.addEventListener('DOMContentLoaded', () => {
  bridge.on(onMessage)
  void bridge
    .call('state')
    .then((value) => onMessage({ type: 'state', state: value }))
    .catch((err: unknown) => root().replaceChildren(el('p', 'error', message(err))))
})
