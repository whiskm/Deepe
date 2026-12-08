/**
 * Тексты оболочки сайта без DOM: имя устройства из User-Agent (раздел 7.4) и строка состояния ПК
 * (раздел 8.5). Модуль проверяют модульные тесты (tests/remote/web.test.ts).
 */
import { LIMITS, type PcStatus } from '../../shared/protocol.ts'
import type { LinkStatus } from './link.ts'

/** Имя устройства по умолчанию: «iPhone, Safari», «Pixel 8, Chrome», «Android, Firefox». */
export function deviceName(ua: string): string {
  const browser = /EdgA?\//.test(ua) ? 'Edge'
    : /SamsungBrowser\//.test(ua) ? 'Samsung Internet'
    : /OPR\/|Opera/.test(ua) ? 'Opera'
    : /YaBrowser\//.test(ua) ? 'Яндекс Браузер'
    : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari'
    : 'браузер'
  let device = 'Телефон'
  if (/iPhone/.test(ua)) device = 'iPhone'
  else if (/iPad/.test(ua) || (/Macintosh/.test(ua) && /Mobile\//.test(ua))) device = 'iPad'
  else if (/Android/.test(ua)) {
    // «Android 14; Pixel 8)» и «Android 14; K)»: у новых Chrome модель скрыта буквой K
    const model = /Android [^;)]*;\s*([^;)]+?)(?:\s+Build\/[^;)]*)?\)/.exec(ua)?.[1]?.trim() ?? ''
    device = model && model !== 'K' && !/^wv$/.test(model) ? model : 'Android'
  } else if (/Windows/.test(ua)) device = 'Windows'
  else if (/Macintosh/.test(ua)) device = 'Mac'
  else if (/Linux/.test(ua)) device = 'Linux'
  return `${device}, ${browser}`.slice(0, LIMITS.name)
}

export function isIos(ua: string): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && /Mobile\//.test(ua))
}

/** Время для строки состояния: «14:32» сегодня, «5 дек., 14:32» в другой день. */
export function clock(at: number, now: number): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  if (new Date(now).toDateString() === date.toDateString()) return time
  return `${date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}, ${time}`
}

export type Tone = 'ok' | 'warn' | 'off'

export interface StatusLine {
  text: string
  tone: Tone
  /** показать «Повторить» */
  retry: boolean
}

function pcLine(pc: PcStatus, secure: boolean, error: string, now: number): StatusLine {
  if (!pc.online) {
    if (pc.state === 'sleep' && pc.since > 0) return { text: `ПК уснул в ${clock(pc.since, now)}`, tone: 'off', retry: true }
    if (pc.since > 0) return { text: `ПК не в сети с ${clock(pc.since, now)}`, tone: 'off', retry: true }
    return { text: 'ПК ещё не подключался к серверу', tone: 'off', retry: true }
  }
  if (!secure) return { text: error ? `Подключаюсь к ПК: ${error}` : 'Подключаюсь к ПК…', tone: 'warn', retry: error !== '' }
  if (pc.state === 'locked') return { text: 'ПК заблокирован, Дипи не видит экран', tone: 'warn', retry: false }
  return { text: 'ПК в сети', tone: 'ok', retry: false }
}

/** Строка над панелью по состоянию связи. */
export function statusLine(status: LinkStatus, now: number): StatusLine {
  switch (status.kind) {
    case 'connecting':
      return { text: 'Подключаюсь к серверу…', tone: 'warn', retry: false }
    case 'offline':
      return { text: `Нет связи с сервером. ${status.error}`, tone: 'off', retry: true }
    case 'replaced':
      return { text: 'Сайт открыт в другой вкладке или окне', tone: 'off', retry: true }
    case 'revoked':
      return { text: 'Устройство отключено на ПК', tone: 'off', retry: false }
    case 'online':
      return pcLine(status.pc, status.secure, status.error, now)
  }
}
