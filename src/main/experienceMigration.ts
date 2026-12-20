import { normalizeFact } from '../shared/facts'
import { experienceDraft, experienceDuplicateIndex, type ExperienceDraft } from '../shared/experience'
import { isUnsafeExperienceText } from '../shared/experienceLearn'
import { MAX_RECORDS, type ExperienceStore, type ImportCardRecord } from './experienceStore'
import { legacyLessons, replaceLegacyLessons } from './settings'

/** Сохраняем полное решение. Не придумываем обстоятельств, проверок и результатов. */
function convert(line: string): ExperienceDraft | null {
  const fix = line.replace(/^\s*[-•*]\s*/, '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim()
  if (!fix || fix.length > 400 || isUnsafeExperienceText(fix)) return null
  const prefix = (length: number): string => fix.slice(0, length).replace(/[\uD800-\uDBFF]$/, '').trim()
  try {
    return experienceDraft({ kind: 'success', title: prefix(100), situation: prefix(300), fix })
  } catch {
    return null
  }
}

export function pendingLegacyCount(): number {
  return legacyLessons().split(/\r?\n/).filter(line => line.trim()).length
}

/** Повтор после сбоя между SQLite и settings.json сверяет полный текст, включая команды и числа. */
export async function transferLegacyLessons(store: ExperienceStore): Promise<void> {
  const source = legacyLessons()
  if (!source || !await store.canEncrypt()) return
  const lines = source.split(/\r?\n/).filter(line => line.trim())
  const drafts = lines.map(convert)
  const existing = await store.listAll()
  const fixes = new Set(existing.map(c => c.fix))
  const index = experienceDuplicateIndex(existing)
  const titles = new Set<string>()
  const records: ImportCardRecord[] = []
  const wanted = new Set<string>()
  for (const draft of drafts) {
    if (!draft) continue
    wanted.add(draft.fix)
    if (fixes.has(draft.fix) || records.length + existing.length >= MAX_RECORDS) continue
    // Поиск дубликатов карточек игнорирует пунктуацию. Разные команды нельзя склеить.
    const title = draft.title
    for (let n = 2; index.find(draft) || titles.has(normalizeFact(draft.title)); n++) {
      draft.title = `${title.slice(0, 88).replace(/[\uD800-\uDBFF]$/, '')} (${n})`
    }
    titles.add(normalizeFact(draft.title))
    records.push({ draft, fromLessons: true })
    fixes.add(draft.fix)
  }
  // Проверяется и после асинхронного шифрования, непосредственно перед транзакцией.
  const ctx = { sources: () => {
    if (source !== legacyLessons()) throw new Error('stale migration')
    return []
  } }
  if (records.length) await store.importBatch(ctx, records, 'skip')
  const verified = new Set(wanted.size ? await store.verifyStoredFixes(wanted) : [])
  const remaining = lines.filter((_, i) => !verified.has(drafts[i]?.fix ?? '')).join('\n')
  replaceLegacyLessons(source, remaining)
}
