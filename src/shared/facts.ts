/**
 * Сравнение коротких текстов: дубли фактов памяти, поиск для «забудь», ответ до и после замечаний самопроверки.
 * Чистые функции, без файлов и настроек.
 */

/** Нижний регистр, ё как е, без знаков препинания. */
export function normalizeFact(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * Числа факта со знаком: «ящик 42» и «ящик 427», «+18» и «-18» дают разные наборы.
 * Минус считается знаком, только если перед ним нет буквы или цифры («Ту-154» без минуса).
 */
export function numbersOf(text: string): string {
  const found = text.match(/(?:(?<![\p{L}\p{N}])[-−])?\d+(?:[.,]\d+)?/gu) ?? []
  return found
    .map((n) => n.replace('−', '-').replace(',', '.'))
    .sort()
    .join(' ')
}

/**
 * Слово запроса есть среди слов факта. Слова до 4 букв и числа совпадают целиком. У длинных слов меняется
 * окончание до 2 букв, а основа не короче 4: «собаку» найдёт «собака», «город» найдёт «городе»,
 * но не «горы», «запас» не заденет «заповедник». Слово факта длиннее запроса больше чем на 3 буквы
 * считается другим словом («город» и «городской»).
 */
export function hasWord(tokens: string[], word: string): boolean {
  if (word.length < 5 || /\d/.test(word)) return tokens.includes(word)
  const stem = word.slice(0, Math.max(4, word.length - 2))
  return tokens.some((t) => t.startsWith(stem) && t.length <= word.length + 3)
}

/** Значимые слова запроса: от 3 букв или с цифрой. */
export function queryWords(query: string): string[] {
  return normalizeFact(query)
    .split(' ')
    .filter((w) => w.length > 2 || /\d/.test(w))
}

/** Почти тот же факт уже есть: совпадение без учёта регистра и знаков или одно содержит другое, при тех же числах. */
export function duplicateOf(facts: string[], fact: string): number {
  const n = normalizeFact(fact)
  const nums = numbersOf(fact)
  return facts.findIndex((f) => {
    if (numbersOf(f) !== nums) return false
    const m = normalizeFact(f)
    return m === n || (m.length > 12 && n.includes(m)) || (n.length > 12 && m.includes(n))
  })
}

/**
 * Номера фактов, которые подходят под просьбу «забудь …»: в факте есть все значимые слова запроса.
 * Если запрос совпадает с фактом целиком, подходит только он.
 */
export function matchFacts(facts: string[], query: string): number[] {
  const q = normalizeFact(query)
  if (!q) return []
  const exact = facts.findIndex((f) => normalizeFact(f) === q)
  if (exact >= 0) return [exact]
  const words = queryWords(query)
  if (words.length === 0) return []
  const out: number[] = []
  facts.forEach((f, i) => {
    const tokens = normalizeFact(f).split(' ')
    if (words.every((w) => hasWord(tokens, w))) out.push(i)
  })
  return out
}

/**
 * Ответ после замечаний самопроверки по сути тот же, что черновик: тот же текст или, у коротких ответов, те же числа.
 * Тогда отметки «исправлено» нет: модель не согласилась с замечанием, и ответ не проверен.
 */
export function sameAnswer(a: string, b: string): boolean {
  if (normalizeFact(a) === normalizeFact(b)) return true
  const nums = numbersOf(a)
  return a.length <= 300 && b.length <= 300 && nums !== '' && nums === numbersOf(b)
}
