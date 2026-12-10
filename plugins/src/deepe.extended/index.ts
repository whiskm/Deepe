/**
 * «Расширенные возможности»: плагин Deepe.
 *
 * Движок живёт в приложении и спит (src/main/extended.ts); плагин включает его через host.extended
 * (разрешение extended, только официальный) и передаёт свои настройки:
 * - при включении: память чата, закреплённое, план, постепенное забывание, поиск по чатам, правила работы,
 *   самопроверка, настройки чата и шаблоны, кнопка закрепления мини-чата;
 * - при изменении настроек на карточке плагина движок получает их сразу;
 * - при выключении всё это перестаёт применяться. Данные чатов остаются и вернутся при включении.
 */
import { definePlugin } from '../../sdk'

export default definePlugin(async host => {
  const config = (): Record<string, string | number | boolean> => {
    const out: Record<string, string | number | boolean> = {}
    for (const [key, value] of Object.entries(host.settings.all())) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out[key] = value
    }
    return out
  }

  if (!(await host.extended.arm(config()))) throw new Error('Движок «Расширенных возможностей» занят другим плагином')

  host.events.on('plugin:settings', payload => {
    if (payload.id === host.id) void host.extended.configure(config())
  })

  host.log('«Расширенные возможности» активны')

  return {
    deactivate: async () => {
      await host.extended.disarm()
    }
  }
})
