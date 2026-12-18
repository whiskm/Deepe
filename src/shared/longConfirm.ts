/**
 * Подтверждение перед отправкой длинного сообщения: порог и правило «спрашивать или нет».
 * Чистые функции без окон — проверяются в tests/extended (scripts/check-long-confirm.cjs).
 */
export const LONG_CONFIRM_DEFAULT = 700

/** Порог из настроек: ui.longConfirmChars, при мусоре — 700. */
export function longConfirmLimit(values: Record<string, string | number | boolean>): number {
  const n = Number(values['ui.longConfirmChars'])
  return Number.isFinite(n) && n > 0 ? n : LONG_CONFIRM_DEFAULT
}

/**
 * Спрашивать ли перед отправкой. Надиктованное голосом уходит без окна: voiced = true.
 * Выключенный флажок ui.longConfirm — без окна. Порог включительный: текст ровно в 700 символов спрашивает.
 */
export function longConfirmNeeded(
  text: string,
  values: Record<string, string | number | boolean>,
  voiced = false
): boolean {
  if (voiced || values['ui.longConfirm'] === false) return false
  return text.trim().length >= longConfirmLimit(values)
}
