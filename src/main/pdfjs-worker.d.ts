/** Обработчик pdfjs для работы в том же процессе (src/main/attachments.ts): pdfjs берёт его из globalThis.pdfjsWorker. */
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown
}
