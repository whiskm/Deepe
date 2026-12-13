/**
 * Поток поиска файлов (file_search): обход и регулярные выражения не держат главный процесс.
 * Главный процесс завершает поток по «Остановить» и по пределу времени, даже если выражение зависло.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { searchFiles, type SearchOptions, type SearchReport } from './fileSearch'

const options = workerData as SearchOptions

searchFiles(options)
  .then((report) => parentPort?.postMessage(report))
  .catch((err: unknown) => {
    const failed: SearchReport = { files: [], texts: [], total: 0, scanned: 0, skipped: 0, error: err instanceof Error ? err.message : String(err) }
    parentPort?.postMessage(failed)
  })
