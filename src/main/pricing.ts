// Цены DeepSeek за 1M токенов в USD (peak). Off-peak — половина.
export interface ModelPrice {
  inputMiss: number
  inputHit: number
  output: number
}

export const PRICES: Record<string, ModelPrice> = {
  'deepseek-flash': { inputMiss: 0.3, inputHit: 0.006, output: 1.2 },
  'deepseek-v4-flash': { inputMiss: 0.3, inputHit: 0.006, output: 1.2 },
  'deepseek-v4-pro': { inputMiss: 1.32, inputHit: 0.044, output: 3.96 },
  'deepseek-chat': { inputMiss: 0.3, inputHit: 0.006, output: 1.2 },
  'deepseek-reasoner': { inputMiss: 1.32, inputHit: 0.044, output: 3.96 }
}

export function isPeak(now = new Date()): boolean {
  const day = now.getUTCDay()
  if (day === 0 || day === 6) return false
  const hour = now.getUTCHours()
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10)
}

export function estimateCost(
  model: string,
  usage: { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number },
  at = new Date()
): number {
  const price = PRICES[model] ?? PRICES['deepseek-flash']
  const prompt = Number(usage.prompt_tokens ?? 0)
  const hit = Math.min(prompt, Number(usage.prompt_cache_hit_tokens ?? 0))
  const miss = Math.max(0, prompt - hit)
  const output = Number(usage.completion_tokens ?? 0)
  const factor = isPeak(at) ? 1 : 0.5
  const cost = (miss * price.inputMiss + hit * price.inputHit + output * price.output) / 1_000_000
  return Number((cost * factor).toFixed(8))
}
