/** AudioContext выполняет ресемплинг до 16 кГц, узел захвата сводит каналы в моно. */
export function encodeWav(chunks: readonly Float32Array[]): ArrayBuffer {
  const bytes = chunks.reduce((size, chunk) => size + chunk.length * 2, 0)
  const wav = new ArrayBuffer(44 + bytes)
  const view = new DataView(wav)
  const text = (pos: number, s: string): void => {
    for (let i = 0; i < s.length; i++) view.setUint8(pos + i, s.charCodeAt(i))
  }
  text(0, 'RIFF')
  view.setUint32(4, bytes + 36, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, bytes, true)
  let pos = 44
  for (const chunk of chunks) {
    for (const sample of chunk) {
      const s = Math.max(-1, Math.min(1, sample))
      view.setInt16(pos, Math.round(s * (s < 0 ? 32768 : 32767)), true)
      pos += 2
    }
  }
  return wav
}

export function rms(samples: Float32Array): number {
  let sum = 0
  for (const s of samples) sum += s * s
  return Math.sqrt(sum / samples.length)
}

export class SpeechPause {
  private speechMs = 0
  private quietMs = 0
  heard = false

  update(samples: Float32Array, pause: number): boolean {
    const ms = samples.length / 16
    if (rms(samples) >= 0.01) {
      this.speechMs += ms
      if (this.speechMs >= 80) this.heard = true
      this.quietMs = 0
    } else {
      this.speechMs = 0
      this.quietMs += ms
    }
    return this.heard && this.quietMs >= pause
  }
}

export function insertSpeech(value: string, cursor: number | null, text: string): { value: string; caret: number } {
  const pos = cursor ?? value.length
  const left = value.slice(0, pos)
  const right = value.slice(pos)
  const prefix = left + (/\S$/.test(left) && !/^[,.;:!?]/.test(text) ? ' ' : '') + text
  return { value: prefix + (/^[^\s,.;:!?)]/.test(right) ? ' ' : '') + right, caret: prefix.length }
}
