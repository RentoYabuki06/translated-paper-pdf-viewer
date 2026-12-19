/**
 * 開いた PDF の履歴に、ほかの端末と共有する動作を足したもの。画面は、viewer/history.ts の保存先の代わりに、これを使う。
 *
 * - 一覧には、共有先にあって、この端末に無い PDF も出す。その PDF は、開くときに、ファイルを共有先から受け取る。
 * - PDF を開いたとき、題名が分かったときは、少し待ってから共有先へ送る。
 * - 履歴から消したときは、共有先からも消す。
 *
 * 共有しない設定の場合は、viewer/history.ts の保存先と同じ動作になる。
 */

import { historyStore, sortEntries } from '../viewer/history.ts'
import type { HistoryEntry, HistoryStore } from '../viewer/history.ts'
import { readerStore } from '../reader/store.ts'
import { createSyncClient, getRemoteOnlyHistory, getRemoteReaders, requestSync } from './manager.ts'

/** 一覧に出す 1 件。remote が true の場合は、PDF のファイルが、この端末にまだ無い。 */
export interface ListedHistoryEntry extends HistoryEntry {
  remote?: true
  /** 「読みやすい表示」の記事のデータが、この端末か共有先にある場合に true。 */
  reader?: true
}

export const syncedHistoryStore: Omit<HistoryStore, 'list'> & { list(): Promise<ListedHistoryEntry[]> } = {
  async list() {
    const local = await historyStore.list()
    const localIds = new Set(local.map((entry) => entry.id))
    const remote = getRemoteOnlyHistory()
      .filter((entry) => !localIds.has(entry.id))
      .map(
        (entry): ListedHistoryEntry => ({
          id: entry.id,
          name: entry.name,
          ...(entry.title === undefined ? {} : { title: entry.title }),
          pages: entry.pages,
          bytes: entry.bytes,
          openedAt: entry.openedAt,
          remote: true,
        }),
      )
    const readers = new Set([
      ...(await readerStore.listMeta().catch(() => [])).map((meta) => meta.id),
      ...getRemoteReaders().map((item) => item.id),
    ])
    return sortEntries([...local, ...remote]).map((entry) => (readers.has(entry.id) ? { ...entry, reader: true as const } : entry))
  },
  async save(entry, data) {
    await historyStore.save(entry, data)
    requestSync()
  },
  async setTitle(id, title) {
    await historyStore.setTitle(id, title)
    requestSync()
  },
  async load(id) {
    const local = await historyStore.load(id)
    if (local) return local
    const remote = getRemoteOnlyHistory().find((entry) => entry.id === id)
    const client = createSyncClient()
    if (!remote || !client) return undefined
    return client.downloadFile(id, remote.chunks)
  },
  async remove(id) {
    await historyStore.remove(id)
    await readerStore.remove(id).catch(() => undefined)
    const client = createSyncClient()
    if (!client) return
    await client.deleteHistory(id)
    requestSync(0)
  },
}
