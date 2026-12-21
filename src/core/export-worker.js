// 导出 worker：在独立线程执行导出，避免阻塞 MCP/HTTP 事件循环。
import { parentPort, workerData } from 'node:worker_threads'
import { exportMemory, exportJournal } from './exports.js'

const { kind, root, dbFile, namespace, journalFile, dir } = workerData
const onProgress = (progress) => parentPort.postMessage({ type: 'progress', progress })
try {
  const result = kind === 'journal'
    ? exportJournal({ root, dbFile, namespace, journalFile, dir, onProgress })
    : exportMemory({ root, dbFile, namespace, journalFile, dir, onProgress })
  parentPort.postMessage({ type: 'done', result })
} catch (error) {
  parentPort.postMessage({ type: 'error', error: String(error?.stack ?? error) })
} finally {
  // 关闭消息端口，确保 worker 事件循环排空后正常退出（否则队列会一直停在 running）
  parentPort.close()
}
