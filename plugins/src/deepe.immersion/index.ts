/**
 * «Погружение» — плагин Deepe.
 *
 * Движок режима (аналитики, проверяющие, цикл задач, бюджеты, профили) пока живёт в приложении и спит;
 * этот плагин его активирует и им управляет через host.immersion (разрешение immersion, только официальный):
 * — при включении плагин захватывает ход чата (arm): сообщения пользователя запускают задачи;
 * — при выключении возвращает обычный цикл чата и выключает режим;
 * — тумблер и секция «Погружение» в интерфейсе видны, только пока плагин включён.
 * Профили и лимиты хранятся в приложении: без плагина они сохраняются, но не применяются.
 *
 * Настройка «Погружение включено» на карточке плагина синхронизирована с движком:
 * при первом включении плагина состояние берётся из движка (если режим был включён раньше, он останется).
 */
import { definePlugin } from '../../sdk'

export default definePlugin(async host => {
  const applyEnabled = (want: boolean): Promise<unknown> => host.immersion.setEnabled(want)

  // захват хода чата: один на приложение; если занят другим плагином, плагин не запускается
  if (!(await host.immersion.arm())) throw new Error('Ход чата занят другим плагином')

  // первый запуск: в движке режим был включён, а настройка плагина по умолчанию — перенимаем
  const engine = await host.immersion.config()
  if (host.settings.get('_synced') !== true && engine.enabled) {
    await host.settings.set('enabled', true)
    host.log('режим уже был включён — настройка плагина переняла «включено»')
  }
  if (host.settings.get('_synced') !== true) await host.settings.set('_synced', true)
  // дальше источник правды — настройка плагина
  const state = await host.immersion.setEnabled(host.settings.get('enabled') === true)

  // задача, прерванная прошлым завершением приложения: пометить, чтобы не висела
  const interrupted = await host.immersion.recover()
  if (interrupted > 0) host.log(`прервано задач при прошлом запуске: ${interrupted}`)

  host.events.on('plugin:settings', payload => {
    if (payload.id === host.id && (payload.key === 'enabled' || payload.key === null)) void applyEnabled(host.settings.get('enabled') === true)
  })

  host.log(`«Погружение» активно, режим ${state.enabled ? 'включён' : 'выключен'}`)

  return {
    deactivate: async () => {
      await host.immersion.disarm()
      await applyEnabled(false)
    }
  }
})
