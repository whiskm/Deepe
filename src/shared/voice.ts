export type VoicePhase = 'idle' | 'listening' | 'recognizing' | 'ready'

export interface VoiceSettings {
  enabled: boolean
  hotkey: string
  model: 'base' | 'small'
  language: 'auto' | 'ru' | 'en'
  silenceStop: boolean
  silenceMs: number
  autoSend: boolean
  /** id устройства ввода; пусто — системный микрофон */
  micId: string
  /** усиление микрофона, 0.5–3 (100 % — без усиления) */
  gain: number
  /** системное подавление шума */
  noiseSuppression: boolean
  /** системное эхоподавление */
  echoCancellation: boolean
  /** срезать низкие частоты (гул, ветер) */
  highpass: boolean
  /** поднимать тихую запись перед распознаванием */
  autoLevel: boolean
  /** точное распознавание: без неречевых пометок и без контекста прошлой фразы */
  accurate: boolean
}

export interface VoiceStatus {
  model: VoiceSettings['model']
  engineReady: boolean
  modelReady: boolean
  engineBytes: number
  modelBytes: number
  progress: number | null
  error?: string
}

/** Итог проверки распознавания в настройках. */
export interface VoiceTestResult {
  text: string
  /** сколько миллисекунд думал Whisper */
  ms: number
  model: VoiceSettings['model']
}

export type VoiceAction = 'install' | 'cancel' | 'remove'

/** Настройки захвата из общих настроек голоса: что применить к микрофону. */
export function captureOf(s: VoiceSettings): VoiceCapture {
  return {
    micId: s.micId, gain: s.gain, noiseSuppression: s.noiseSuppression,
    echoCancellation: s.echoCancellation, highpass: s.highpass, autoLevel: s.autoLevel
  }
}

/** Настройки захвата звука для обработки в окне (renderer/shared/microphone.ts). */
export interface VoiceCapture {
  micId: string
  gain: number
  noiseSuppression: boolean
  echoCancellation: boolean
  highpass: boolean
  autoLevel: boolean
}
