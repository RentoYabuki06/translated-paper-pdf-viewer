/**
 * 端末の間でデータを共有する処理の本体。訳文、履歴と PDF のファイル、用語集を、共有先と突き合わせる。
 *
 * どの関数も、保存先と API を引数で受け取る。画面や、ブラウザの保存領域には、直接は触れない(manager.ts が渡す)。
 */

import type { CachedTranslation, TranslationCache } from '../translate/cache.ts'
import { normalizeRows } from '../translate/glossary.ts'
import type { GlossaryEntry } from '../translate/pfml3.ts'
import type { ReaderStore } from '../reader/store.ts'
import type { HistoryEntry, HistoryStore } from '../viewer/history.ts'
import type { SyncClient } from './api.ts'
import { MAX_TRANSLATIONS_PER_REQUEST } from './protocol.ts'
import type { RemoteHistoryEntry } from './protocol.ts'

/** 共有の進み具合。共有先ごとに、ブラウザに覚えておく(manager.ts)。 */
export interface SyncCursor {
  /** 受け取り終えた訳文の通し番号。 */
  translationsPulled: number
  /** 送り終えた訳文の、保存した時刻(ミリ秒)。これより後に保存した訳文を、次に送る。 */
  translationsPushedAt: number
}

export const INITIAL_CURSOR: SyncCursor = { translationsPulled: 0, translationsPushedAt: 0 }

type TranslationApi = Pick<SyncClient, 'pullTranslations' | 'pushTranslations'>

/**
 * 訳文を突き合わせる。共有先の新しい訳文を受け取ってから、この端末の新しい訳文を送る。
 * 同じ鍵の訳文が両方にある場合は、保存した時刻の新しいほうを残す。
 */
export async function syncTranslations(
  client: TranslationApi,
  cache: TranslationCache,
  cursor: SyncCursor,
): Promise<{ cursor: SyncCursor; pulled: number; pushed: number }> {
  let { translationsPulled, translationsPushedAt } = cursor
  let pulled = 0
  for (;;) {
    const page = await client.pullTranslations(translationsPulled)
    for (const item of page.items) {
      const local = await cache.get(item.key)
      if (local && local.savedAt >= item.savedAt) continue
      const value: CachedTranslation = { text: item.text, savedAt: item.savedAt }
      if (item.withoutGlossary) value.withoutGlossary = true
      await cache.set(item.key, value)
      pulled += 1
    }
    translationsPulled = page.next
    if (!page.more || page.items.length === 0) break
  }

  // 受け取った訳文のうち、保存した時刻が新しいものは、ここで送り返すことになる。共有先は、同じ訳文を書き込まない。
  const fresh = (await cache.entriesSince(translationsPushedAt)).sort((a, b) => a.value.savedAt - b.value.savedAt)
  let pushed = 0
  for (let start = 0; start < fresh.length; start += MAX_TRANSLATIONS_PER_REQUEST) {
    const batch = fresh.slice(start, start + MAX_TRANSLATIONS_PER_REQUEST)
    await client.pushTranslations(
      batch.map(({ key, value }) => ({
        key,
        text: value.text,
        savedAt: value.savedAt,
        ...(value.withoutGlossary ? { withoutGlossary: true } : {}),
      })),
    )
    pushed += batch.length
    // 途中で失敗しても、送り終えた分を送り直さないよう、1 回ごとに進める。
    translationsPushedAt = batch.at(-1)?.value.savedAt ?? translationsPushedAt
  }
  return { cursor: { translationsPulled, translationsPushedAt }, pulled, pushed }
}

type HistoryApi = Pick<SyncClient, 'listHistory' | 'putHistory' | 'uploadFile'>

/** 履歴の 1 件を、共有先へ送るかどうか。 */
export function needsUpload(local: HistoryEntry, remote: RemoteHistoryEntry | undefined): boolean {
  if (!remote) return true
  // 共有先で消したあとに、この端末で開いた場合は、もう一度送る。
  if (remote.deletedAt !== undefined) return local.openedAt > remote.deletedAt
  return remote.chunks === 0 || local.openedAt > remote.openedAt || (local.title !== undefined && local.title !== remote.title)
}

/**
 * 履歴を突き合わせる。
 * - 共有先で消した PDF は、この端末からも消す(消したあとに、この端末で開いた場合を除く)。
 * - この端末にしか無い PDF と、この端末のほうが新しい情報は、共有先へ送る。
 *
 * 返すのは、共有先にあって、この端末に無い PDF の一覧。PDF のファイルは、開くときに受け取る(受け取っておかない)。
 */
export async function syncHistory(client: HistoryApi, store: HistoryStore): Promise<RemoteHistoryEntry[]> {
  const remote = new Map((await client.listHistory()).map((entry) => [entry.id, entry]))
  const local = await store.list()
  const kept = new Set<string>()
  for (const entry of local) {
    const other = remote.get(entry.id)
    if (other?.deletedAt !== undefined && entry.openedAt <= other.deletedAt) {
      await store.remove(entry.id)
      continue
    }
    kept.add(entry.id)
    if (!needsUpload(entry, other)) continue
    const { chunks, deleted } = await client.putHistory({
      id: entry.id,
      name: entry.name,
      ...(entry.title === undefined ? {} : { title: entry.title }),
      pages: entry.pages,
      bytes: entry.bytes,
      openedAt: entry.openedAt,
    })
    if (chunks === 0 && !deleted) {
      const data = await store.load(entry.id)
      if (data) await client.uploadFile(entry.id, data)
    }
  }
  return [...remote.values()].filter((entry) => entry.deletedAt === undefined && entry.chunks > 0 && !kept.has(entry.id))
}

type ReaderApi = Pick<SyncClient, 'listHistory' | 'uploadReader'>

/** 共有先にある、「読みやすい表示」の記事のデータ。 */
export interface RemoteReader {
  id: string
  chunks: number
  createdAt: number
}

/**
 * 「読みやすい表示」の記事のデータを突き合わせる。履歴を突き合わせたあとに呼ぶ(共有先に、履歴の行が要る)。
 * - この端末のほうが新しいデータは、共有先へ送る。
 * - 共有先で消した PDF のデータは、この端末からも消す。
 *
 * 返すのは、共有先のほうが新しい(または、この端末に無い)データの一覧。データは、開くときに受け取る。
 */
export async function syncReaders(client: ReaderApi, store: ReaderStore): Promise<RemoteReader[]> {
  const local = new Map((await store.listMeta()).map((meta) => [meta.id, meta.createdAt]))
  const available: RemoteReader[] = []
  for (const entry of await client.listHistory()) {
    const createdAt = local.get(entry.id)
    if (entry.deletedAt !== undefined) {
      if (createdAt !== undefined && createdAt <= entry.deletedAt) await store.remove(entry.id)
      continue
    }
    if (createdAt !== undefined && createdAt > entry.readerAt) {
      const document = await store.get(entry.id)
      if (document) await client.uploadReader(entry.id, new TextEncoder().encode(JSON.stringify(document)).buffer as ArrayBuffer, document.createdAt)
    } else if (entry.readerChunks > 0 && entry.readerAt > (createdAt ?? 0)) {
      available.push({ id: entry.id, chunks: entry.readerChunks, createdAt: entry.readerAt })
    }
  }
  return available
}

type DocumentApi = Pick<SyncClient, 'getDocument' | 'putDocument'>

export interface LocalGlossary {
  rows: readonly GlossaryEntry[]
  /** 最後に変えた時刻(ミリ秒)。変えたことが無ければ 0。 */
  updatedAt: number
}

/**
 * 用語集を突き合わせる。最後に変えた時刻の新しいほうを、丸ごと残す(行ごとには混ぜない)。
 * この端末の用語集を置き換える必要がある場合は、置き換える内容を返す。必要が無ければ null。
 */
export async function syncGlossary(client: DocumentApi, local: LocalGlossary): Promise<LocalGlossary | null> {
  const remote = await client.getDocument('glossary')
  const remoteUpdatedAt = remote?.updatedAt ?? 0
  if (remote && remoteUpdatedAt > local.updatedAt) return { rows: normalizeRows(remote.value), updatedAt: remoteUpdatedAt }
  if (local.updatedAt > remoteUpdatedAt) await client.putDocument('glossary', { value: local.rows, updatedAt: local.updatedAt })
  return null
}
