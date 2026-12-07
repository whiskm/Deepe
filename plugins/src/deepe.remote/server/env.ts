/**
 * Привязки Worker «deepe-remote». Их задаёт ПК при загрузке (pc/deploy.ts, раздел 6 плана)
 * или wrangler.jsonc для проверок на этом компьютере.
 */
import type { Hub } from './hub.ts'

export interface Env {
  HUB: DurableObjectNamespace<Hub>
  /** открытые ключи ПК: JSON { sign, ecdh } в base64url (shared/protocol.ts, PcKeys) */
  PC_KEYS?: string
  /** версия плагина, с которой собран Worker */
  DEEPE_REMOTE_VERSION?: string
}
