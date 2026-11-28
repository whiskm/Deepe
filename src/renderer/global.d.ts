import type { DeepeApi } from '../shared/api'

declare global {
  interface Window {
    deepe: DeepeApi
  }
}

export {}
