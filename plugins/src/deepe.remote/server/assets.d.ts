/**
 * Файлы оболочки сайта. Модуль создаёт build.mjs при сборке Worker: файлы из web/ попадают
 * прямо в worker.js, отдельного файла на диске нет.
 */
declare module 'deepe-remote:assets' {
  export interface Asset {
    /** MIME-тип с кодировкой */
    type: string
    /** содержимое в base64 */
    body: string
    etag: string
  }
  /** путь адреса («/index.html») → файл */
  export const ASSETS: Readonly<Record<string, Asset>>
}
