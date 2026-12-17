import type { VoiceAction, VoiceStatus } from '../../shared/voice'
import { onPhone } from '../shared/remote'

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
