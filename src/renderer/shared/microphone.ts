import processor from './voice-worklet.js?raw'
import { encodeWav, meterLevel, rms, SpeechPause, voiceGain } from './voice-audio'

export class Microphone {
  private stream?: MediaStream
  private context?: AudioContext
  private frame = 0
  private chunks: Float32Array[] = []
  private stopped = false
  private samples = 0
  private vad = new SpeechPause()

  async start(pause: number, onLevel: (level: number, seconds: number, silence: number) => void, onPause: () => void, onLimit: () => void, onLost: () => void): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw Error('Микрофон недоступен. Проверьте настройки Windows.')
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true }, video: false
    })
    if (this.stopped) {
      stream.getTracks().forEach(track => track.stop())
      return
    }
    this.stream = stream
    stream.getAudioTracks()[0].onended = onLost
    const ctx = this.context = new AudioContext({ sampleRate: 16000 })
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 1024
    analyser.channelCount = 1
    analyser.channelCountMode = 'explicit'
    source.connect(analyser)
    const buffer = new Float32Array(analyser.fftSize)
    const meter = (): void => {
      if (this.stopped) return
      analyser.getFloatTimeDomainData(buffer)
      onLevel(meterLevel(rms(buffer)), this.samples / 16000, this.vad.progress(pause))
      this.frame = requestAnimationFrame(meter)
    }
    const capture = (chunk: Float32Array): void => {
      if (this.stopped) return
      if (this.samples + chunk.length > 16000 * 300) chunk = chunk.subarray(0, 16000 * 300 - this.samples)
      this.chunks.push(chunk)
      this.samples += chunk.length
      if (this.samples >= 16000 * 300) onLimit()
      else if (this.vad.update(chunk, pause)) onPause()
    }
    // Оба узла оставляют выход нулевым: звук микрофона не идёт в колонки.
    let node: AudioNode
    const url = URL.createObjectURL(new Blob([processor], { type: 'text/javascript' }))
    try {
      await ctx.audioWorklet.addModule(url)
      if (this.stopped) return
      const worklet = new AudioWorkletNode(ctx, 'deepe-voice', { channelCount: 1, channelCountMode: 'explicit' })
      worklet.port.onmessage = (e: MessageEvent<Float32Array>) => capture(e.data)
      worklet.onprocessorerror = onLost
      node = worklet
    } catch {
      if (this.stopped) return
      const fallback = ctx.createScriptProcessor(1024, 1, 1)
      fallback.onaudioprocess = e => capture(e.inputBuffer.getChannelData(0).slice())
      node = fallback
    } finally {
      URL.revokeObjectURL(url)
    }
    analyser.connect(node)
    node.connect(ctx.destination)
    await ctx.resume()
    meter()
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    cancelAnimationFrame(this.frame)
    this.stream?.getTracks().forEach(track => track.stop())
    void this.context?.close()
  }

  wav(): ArrayBuffer {
    if (!this.samples || !this.chunks.some(chunk => rms(chunk) > 0.002)) throw Error('Речь не слышна. Проверьте микрофон.')
    let peak = 0
    for (const chunk of this.chunks) {
      for (const sample of chunk) peak = Math.max(peak, Math.abs(sample))
    }
    return encodeWav(this.chunks, voiceGain(peak))
  }
}
