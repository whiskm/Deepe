/** Число со словом в нужной форме: «1 запрос», «3 запроса», «12 запросов», «12 400 символов». */
export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = Math.abs(n) % 10
  const m100 = Math.abs(n) % 100
  const word = m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many
  return `${n.toLocaleString('ru-RU')} ${word}`
}
