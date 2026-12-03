/**
 * «Погружение» — внешний плагин Deepe.
 *
 * Движок режима (аналитики, проверяющие, цикл задач, бюджеты, профили) живёт в приложении и по умолчанию
 * спит; этот плагин его активирует и им управляет (тот же принцип, что у «Пилот+» с C#-хелпером):
 * — при включении плагин захватывает ход чата (host.immersion.arm) — сообщения пользователя запускают задачи;
 * — при выключении — возвращает обычный цикл чата и выключает режим;
 * — тумблер и секция «Погружение» в интерфейсе показываются, только пока плагин включён (это делает ядро
 *   по состоянию плагина — кода интерфейса в плагине нет, как у «Пилот+»).
 *
 * Настройка «Погружение включено» на карточке плагина синхронизирована с движком:
 * при первом включении плагина состояние берётся из движка (если режим был включён раньше — останется).
 */
module.exports = function (host) {
  /** синхронизация настройки плагина с движком: применить настройку, если пользователь её менял */
  function applyEnabled(want) {
    return host.immersion.setEnabled(Boolean(want))
  }

  function syncFromEngine() {
    const cfg = host.immersion.config()
    // первый запуск: настройка плагина по умолчанию, а в движке режим был включён — перенимаем
    if (host.settings.get('_synced') !== true && cfg.enabled === true) {
      host.settings.set('enabled', true)
      host.log('режим уже был включён — настройка плагина переняла «включено»')
    }
    host.settings.set('_synced', true)
    // иначе настройка плагина — источник правды
    void applyEnabled(host.settings.get('enabled') === true)
  }

  function syncToEngine() {
    void applyEnabled(host.settings.get('enabled') === true)
  }

  // захват хода чата: один на приложение; если занят другим плагином — честно сообщаем
  if (!host.immersion.arm()) {
    host.log('ход чата занят другим плагином — «Погружение» не перехватывает сообщения')
  }

  syncFromEngine()

  // задача, прерванная прошлым завершением приложения: пометить, чтобы не висела
  const interrupted = host.immersion.recover()
  if (interrupted > 0) host.log(`прервано задач при прошлом запуске: ${interrupted}`)

  // настройки плагина поменялись: enabled — в движок
  host.events.on('plugin:settings', (payload) => {
    if (payload && payload.key === 'enabled') syncToEngine()
  })

  host.log('«Погружение» активно, режим ' + (host.immersion.config().enabled ? 'включён' : 'выключен'))

  return {
    deactivate: () => {
      host.immersion.disarm()
      void applyEnabled(false)
      host.log('«Погружение» выключено')
    }
  }
}
