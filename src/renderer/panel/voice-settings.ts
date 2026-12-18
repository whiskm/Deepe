import type { VoiceAction, VoiceCapture, VoiceStatus, VoiceTestResult } from '../../shared/voice'
import { onPhone } from '../shared/remote'
import { icon } from '../shared/icons'
import { createHighpass, Microphone, openMic } from '../shared/microphone'
import { meterLevel, rms } from '../shared/voice-audio'

const mb = (bytes: number): string => (bytes / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' МБ'

function update(status: VoiceStatus): void {
  for (const box of document.querySelectorAll<HTMLElement>('.voice-install')) {
    const loading = status.progress !== null
    const line = box.querySelector('span')!
    line.textContent = [
      'Whisper.cpp · ' + mb(status.engineBytes) + (status.engineReady ? ' · установлен' : ' · не установлен'),
      'GGML ' + status.model + ' · ' + mb(status.modelBytes) + (status.modelReady ? ' · установлена' : ' · не установлена')
    ].join('\n')
    const bar = box.querySelector('progress')!
    bar.hidden = !loading
    bar.value = status.progress ?? 0
    const action = box.querySelector<HTMLButtonElement>('.voice-action')!
    action.hidden = !loading && status.engineReady && status.modelReady
    action.textContent = loading ? 'Отменить загрузку · ' + status.progress + '%' : 'Скачать'
    action.onclick = () => run(loading ? 'cancel' : 'install')
    box.querySelector<HTMLButtonElement>('.voice-remove')!.hidden = loading || !status.modelReady
    const error = box.querySelector('output')!
    error.textContent = status.error ?? ''
    const select = box.parentElement?.querySelector<HTMLSelectElement>('[data-key="voice.model"]')
    if (select) select.disabled = loading
    function run(op: VoiceAction): void {
      void window.deepe.voiceManage(op).catch(err => {
        error.textContent = String(err).replace(/^.*?Error invoking remote method .*?: Error: /, '')
      })
    }
    box.querySelector<HTMLButtonElement>('.voice-remove')!.onclick = () => run('remove')
  }
}

if (!onPhone()) window.deepe.onVoiceStatus(update)

export function voiceInstall(): HTMLElement {
  const box = document.createElement('div')
  box.className = 'voice-install'
  box.innerHTML = '<span>Проверяю установку…</span><progress max="100" aria-label="Загрузка Whisper" hidden></progress>' +
    '<div><button type="button" class="tool-btn voice-action" hidden>Скачать</button>' +
    '<button type="button" class="tool-btn voice-remove" hidden>Удалить модель</button></div><output role="status"></output>'
  void window.deepe.voiceStatus().then(update)
  return box
}

/* --------------------- проверка микрофона и распознавания --------------------- */

const errText = (err: unknown): string => {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError' || err.name === 'SecurityError') return 'Разрешите доступ к микрофону в настройках конфиденциальности Windows.'
    if (err.name === 'NotFoundError') return 'Микрофон не найден. Подключите его и повторите.'
    if (err.name === 'NotReadableError') return 'Микрофон занят или отключён.'
  }
  return (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

/** Короткое имя устройства: «Микрофон (Realtek(R) Audio)» → «Realtek(R) Audio». */
function shortName(label: string): string {
  const m = label.match(/^(?:Микрофон|Microphone|Headset Microphone|Микрофон гарнитуры)\s*\((.+)\)\s*$/i)
  return m ? m[1] : label
}

type Values = Record<string, string | number | boolean>

function captureFromValues(v: Values): VoiceCapture {
  const gain = Number(v['voice.gain'] ?? 100)
  return {
    micId: String(v['voice.micId'] ?? ''),
    gain: Number.isFinite(gain) ? Math.min(3, Math.max(.5, gain / 100)) : 1,
    noiseSuppression: v['voice.noiseSuppression'] !== false,
    echoCancellation: v['voice.echoCancellation'] === true,
    highpass: v['voice.highpass'] !== false,
    autoLevel: v['voice.autoLevel'] !== false
  }
}

/** «Проверка микрофона»: выбор устройства, шкала уровня, «слышу себя» и пробное распознавание. */
class VoiceTune {
  readonly root: HTMLDivElement
  private select = document.createElement('select')
  private monitorBtn = document.createElement('button')
  private trialBtn = document.createElement('button')
  private out: HTMLOutputElement
  private text = document.createElement('div')
  private meta = document.createElement('div')
  private values: Values = {}
  private devices: MediaDeviceInfo[] = []
  private gotNames = false

  // мониторинг «слышу себя»
  private stream?: MediaStream
  private ctx?: AudioContext
  private gainNode?: GainNode
  private analyser?: AnalyserNode
  private frame = 0
  private peak = 0
  private monitorStarting = false
  private monitored = false

  // пробная запись
  private mic?: Microphone
  private recording = false
  private trialLimit?: number

  constructor(values: Values) {
    this.values = values
    this.root = document.createElement('div')
    this.root.className = 'voice-tune'
    this.root.innerHTML =
      '<div class="voice-tune-head"><div class="voice-tune-title">Проверка микрофона</div>' +
      '<div class="voice-tune-sub">Слушайте себя и проверяйте распознавание — настройки ниже применяются сразу</div></div>' +
      '<label class="voice-tune-field"><span>Микрофон</span></label>' +
      '<div class="voice-tune-meter" aria-hidden="true"><div class="voice-tune-fill"></div></div>' +
      '<div class="voice-tune-actions"></div>' +
      '<output class="voice-tune-out" role="status"></output>'
    const field = this.root.querySelector('.voice-tune-field')!
    this.select.className = 'voice-tune-select'
    this.select.setAttribute('aria-label', 'Микрофон')
    field.append(this.select)

    this.monitorBtn.type = 'button'
    this.monitorBtn.className = 'tool-btn voice-tune-monitor'
    this.monitorBtn.append(icon('waves', 15), document.createTextNode(' Слышать себя'))
    this.monitorBtn.onclick = () => void this.toggleMonitor()

    this.trialBtn.type = 'button'
    this.trialBtn.className = 'tool-btn voice-tune-trial'
    this.trialBtn.append(icon('mic', 15), document.createTextNode(' Проверить распознавание'))
    this.trialBtn.onclick = () => void this.toggleTrial()

    this.out = this.root.querySelector('.voice-tune-out') as HTMLOutputElement
    this.text.className = 'voice-tune-text'
    this.meta.className = 'voice-tune-meta'
    this.out.hidden = true
    this.out.append(this.text, this.meta)

    const actions = this.root.querySelector('.voice-tune-actions')!
    actions.append(this.monitorBtn, this.trialBtn)

    this.select.onchange = () => {
      this.values = { ...this.values, 'voice.micId': this.select.value }
      void window.deepe.setSetting('voice.micId', this.select.value).then((b) => { this.values = b.values })
      if (this.monitored) void this.restartMonitor()
    }
    this.meterLoop()
    void this.loadDevices()
    activeTune = this
  }

  /** Настройки изменились (ползунок усиления, галочки): применяем на лету, без перезапуска. */
  update(values: Values): void {
    if (!this.root.isConnected) return this.dispose()
    const before = captureFromValues(this.values)
    this.values = values
    const after = captureFromValues(this.values)
    if (!this.monitored) return
    if (before.micId !== after.micId || before.noiseSuppression !== after.noiseSuppression ||
      before.echoCancellation !== after.echoCancellation || before.highpass !== after.highpass) void this.restartMonitor()
    else if (this.gainNode) this.gainNode.gain.value = after.gain
  }

  private capture(): VoiceCapture { return captureFromValues(this.values) }

  private paintButton(btn: HTMLButtonElement, active: boolean, idle: string, busy: string, iconName: 'waves' | 'mic' | 'stop'): void {
    btn.classList.toggle('active', active)
    btn.setAttribute('aria-pressed', String(active))
    btn.replaceChildren(icon(iconName, 15), document.createTextNode(' ' + (active ? busy : idle)))
  }

  private paintMonitor(): void {
    this.paintButton(this.monitorBtn, this.monitored, 'Слышать себя', 'Слышу себя · выключить', this.monitored ? 'stop' : 'waves')
  }

  private paintTrial(): void {
    const label = this.recording ? 'Остановить и распознать' : 'Проверить распознавание'
    this.paintButton(this.trialBtn, this.recording, 'Проверить распознавание', label, this.recording ? 'stop' : 'mic')
  }

  private setOut(text: string, meta = '', state: 'idle' | 'ok' | 'error' = 'idle'): void {
    this.text.textContent = text
    this.meta.textContent = meta
    this.out.dataset.state = state
    this.out.hidden = !text && !meta
  }

  private meter(value: number): void {
    if (value > this.peak) this.peak = value
    else this.peak = Math.max(value, this.peak - .012)
    this.root.style.setProperty('--lv', Math.round(value * 100) + '%')
    this.root.style.setProperty('--peak', Math.round(this.peak * 100) + '%')
  }

  private meterLoop = (): void => {
    if (!this.root.isConnected) return this.dispose()
    if (this.analyser && this.monitored) {
      const buf = new Float32Array(this.analyser.fftSize)
      this.analyser.getFloatTimeDomainData(buf)
      this.meter(meterLevel(rms(buf)))
    }
    this.frame = requestAnimationFrame(this.meterLoop)
  }

  private async loadDevices(): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) {
      this.select.append(new Option('Системный микрофон (по умолчанию)', ''))
      return
    }
    const read = async (): Promise<MediaDeviceInfo[]> => (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput')
    let all = await read().catch(() => [] as MediaDeviceInfo[])
    if (all.length > 0 && !all.some(d => d.label)) {
      // без разрешения имена пустые: просим доступ один раз и отпускаем
      if (!this.gotNames) {
        this.gotNames = true
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
          stream.getTracks().forEach(t => t.stop())
        } catch { /* отказ — покажем устройства без имён */ }
        all = await read().catch(() => all)
      }
    }
    const seen = new Set<string>()
    this.devices = []
    for (const d of all) {
      if (!d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications' || seen.has(d.deviceId)) continue
      seen.add(d.deviceId)
      this.devices.push(d)
    }
    const current = String(this.values['voice.micId'] ?? '')
    this.select.replaceChildren(new Option('Системный микрофон (по умолчанию)', ''))
    this.devices.forEach((d, i) => this.select.append(new Option(d.label ? shortName(d.label) : 'Микрофон ' + (i + 1), d.deviceId)))
    if (current && !this.devices.some(d => d.deviceId === current)) {
      this.select.append(new Option('Сохранённый микрофон не найден — играет системный', current))
    }
    this.select.value = current
    this.root.classList.toggle('voice-tune-missing', Boolean(current) && !this.devices.some(d => d.deviceId === current))
  }

  /* ---------------------------- слышать себя ---------------------------- */

  private async toggleMonitor(): Promise<void> {
    if (this.monitored || this.monitorStarting) return this.stopMonitor()
    this.monitorStarting = true
    this.paintMonitor()
    try {
      await this.startMonitor()
    } catch (err) {
      this.setOut(errText(err), '', 'error')
    } finally {
      this.monitorStarting = false
      this.paintMonitor()
    }
  }

  private async startMonitor(): Promise<void> {
    if (this.recording) this.stopTrial()
    const cfg = this.capture()
    const stream = await openMic(cfg)
    const ctx = new AudioContext()
    const source = ctx.createMediaStreamSource(stream)
    let node: AudioNode = source
    if (cfg.highpass) {
      const filter = createHighpass(ctx)
      node.connect(filter)
      node = filter
    }
    const gain = ctx.createGain()
    gain.gain.value = cfg.gain
    node.connect(gain)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 1024
    gain.connect(analyser)
    gain.connect(ctx.destination)
    await ctx.resume()
    this.stream = stream
    this.ctx = ctx
    this.gainNode = gain
    this.analyser = analyser
    this.monitored = true
    this.peak = 0
    stream.getAudioTracks()[0].onended = () => this.stopMonitor()
    this.paintMonitor()
  }

  private stopMonitor(): void {
    this.monitored = false
    this.monitorStarting = false
    this.stream?.getTracks().forEach(t => t.stop())
    this.stream = undefined
    void this.ctx?.close().catch(() => undefined)
    this.ctx = undefined
    this.gainNode = undefined
    this.analyser = undefined
    this.peak = 0
    this.meter(0)
    this.paintMonitor()
  }

  private async restartMonitor(): Promise<void> {
    this.stopMonitor()
    try {
      await this.startMonitor()
    } catch (err) {
      this.setOut(errText(err), '', 'error')
    }
  }

  /* ------------------------ пробное распознавание ------------------------ */

  private async toggleTrial(): Promise<void> {
    if (this.recording) return this.stopTrial()
    await this.startTrial()
  }

  private async startTrial(): Promise<void> {
    if (this.mic) return
    if (this.monitored || this.monitorStarting) this.stopMonitor()
    const cfg = this.capture()
    const mic = new Microphone()
    this.mic = mic
    this.recording = true
    this.paintTrial()
    this.setOut('Говорите… нажмите кнопку ещё раз, чтобы распознать', '', 'idle')
    this.peak = 0
    try {
      await mic.start(cfg, 1600,
        (level) => {
          if (this.mic !== mic) return
          this.meter(level)
        },
        () => { if (this.mic === mic) void this.finishTrial() },
        () => { if (this.mic === mic) void this.finishTrial() },
        () => this.abortTrial('Микрофон отключён. Повторите проверку.'))
    } catch (err) {
      this.recording = false
      this.mic = undefined
      this.paintTrial()
      this.setOut(errText(err), '', 'error')
      return
    }
    if (this.mic !== mic) return
    // страховка: дольше 15 секунд не пишем
    this.trialLimit = window.setTimeout(() => { if (this.mic === mic) void this.finishTrial() }, 15000)
  }

  private stopTrial(): void {
    if (!this.recording) return
    void this.finishTrial()
  }

  private abortTrial(message: string): void {
    if (this.trialLimit !== undefined) window.clearTimeout(this.trialLimit)
    this.trialLimit = undefined
    this.mic?.stop()
    this.mic = undefined
    this.recording = false
    this.paintTrial()
    this.meter(0)
    this.setOut(message, '', 'error')
  }

  private async finishTrial(): Promise<void> {
    const mic = this.mic
    if (!mic) return
    this.mic = undefined
    this.recording = false
    if (this.trialLimit !== undefined) window.clearTimeout(this.trialLimit)
    this.trialLimit = undefined
    mic.stop()
    this.meter(0)
    this.paintTrial()
    let wav: ArrayBuffer
    try {
      wav = mic.wav()
    } catch (err) {
      this.setOut(errText(err), '', 'error')
      return
    }
    this.setOut('Распознаю…', '', 'idle')
    try {
      const result: VoiceTestResult = await window.deepe.voiceTest(wav)
      const model = result.model === 'small' ? 'Small' : 'Base'
      this.setOut('«' + result.text + '»', `${model} · ${(result.ms / 1000).toFixed(1).replace('.', ',')} с`, 'ok')
    } catch (err) {
      this.setOut(errText(err), '', 'error')
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (activeTune === this) activeTune = undefined
    this.stopMonitor()
    cancelAnimationFrame(this.frame)
    if (this.trialLimit !== undefined) window.clearTimeout(this.trialLimit)
    this.mic?.stop()
    this.mic = undefined
    this.recording = false
  }

  private disposed = false
}

/** Блок проверки на странице настроек один: изменения настроек приходят общим слушателем. */
let activeTune: VoiceTune | undefined
if (!onPhone()) {
  window.deepe.onSettings((bundle) => {
    if (activeTune && !activeTune.root.isConnected) activeTune.dispose()
    activeTune?.update(bundle.values)
  })
}

/** Блок «Проверка микрофона» в разделе «Голосовой ввод»: своя разметка, значения — в общих настройках. */
export function voiceTune(): HTMLElement {
  const box = document.createElement('div')
  box.className = 'voice-tune-host'
  let tune: VoiceTune | undefined
  const mount = (values: Values): void => {
    tune?.dispose()
    tune = new VoiceTune(values)
    box.replaceChildren(tune.root)
  }
  mount({})
  void window.deepe.getSettings().then((bundle) => { if (box.isConnected) mount(bundle.values) })
  return box
}
