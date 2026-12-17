export type VoicePhase = 'idle' | 'listening' | 'recognizing' | 'ready'

export interface VoiceSettings {
  enabled: boolean
  hotkey: string
  model: 'base' | 'small'
  language: 'auto' | 'ru' | 'en'
  silenceStop: boolean
  silenceMs: number
  autoSend: boolean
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

export type VoiceAction = 'install' | 'cancel' | 'remove'
