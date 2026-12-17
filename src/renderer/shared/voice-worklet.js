// Worklet исполняется в отдельной области видимости AudioWorkletGlobalScope.
class VoiceProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const mono = inputs[0]?.[0]
    if (mono) this.port.postMessage(mono)
    return true
  }
}
registerProcessor('deepe-voice', VoiceProcessor)
