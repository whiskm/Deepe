/**
 * «Удалённое подключение»: плагин Deepe.
 *
 * Даёт телефону панель Deepe через свой сервер на Cloudflare (docs/REMOTE_PLAN.md).
 * Плагин включён: ПК держит соединение с сервером, телефон видит его «в сети».
 * Плагин выключен: соединение закрыто, сайт пишет «ПК не в сети».
 * Вся логика в pc/remote.ts. Здесь только запуск: версия из манифеста и адрес сервера для проверок.
 */
import { readFileSync } from 'node:fs'
import { definePlugin } from '../../sdk'
import { RemotePlugin, electronSealer } from './pc/remote.ts'

function manifestVersion(dir: string): string {
  const manifest: unknown = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'))
  if (typeof manifest === 'object' && manifest !== null && 'version' in manifest && typeof manifest.version === 'string') return manifest.version
  throw new Error('В manifest.json нет версии')
}

export default definePlugin(async (host) => {
  const plugin = new RemotePlugin(host, {
    dir: __dirname,
    version: manifestVersion(__dirname),
    sealer: electronSealer,
    // проверки под Xvfb: готовый сервер wrangler dev, развёртывание в Cloudflare пропускается
    manualUrl: process.env['DEEPE_REMOTE_URL'] ?? '',
    // проверки: уведомления уходят на заглушку сервиса вместо Apple, Google и Mozilla
    pushStub: process.env['DEEPE_PUSH_STUB'] ?? ''
  })
  await plugin.start()
  return { deactivate: () => plugin.stop() }
})
