/**
 * Доступ к каналам раздела «Опыт» на ПК.
 * Каналы apiRoutes приходят с ПК-окон с origin === 'pc' и sender — webContents этого окна.
 * Телефон приходит с origin === 'phone' и sender === null, плагины и чужие окна — не входят
 * в список доверенных окон самого Deepe (panel/popup/mini).
 */
export interface ExperienceWindowLike {
  isDestroyed(): boolean
  webContents: unknown
}

export function isTrustedExperienceWindow(
  ctx: { origin: string; sender: unknown },
  windows: readonly (ExperienceWindowLike | null | undefined)[]
): boolean {
  if (ctx.origin !== 'pc' || !ctx.sender) return false
  return windows.some((win) => Boolean(win && !win.isDestroyed() && win.webContents === ctx.sender))
}
