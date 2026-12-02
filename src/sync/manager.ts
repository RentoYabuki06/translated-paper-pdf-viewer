/**
 * 端末の間でデータを共有する処理を、アプリの中で 1 つだけ動かす。
 *
 * 共有は、次のときに行う。
 * - アプリを開いたとき
 * - 履歴や用語集を変えたとき(少し待ってから)
 * - 画面を表示している間、一定の間隔で(訳し終えた訳文を送るため)
 * - 「いま共有する」を押したとき
 *
 * 共有の状態と、共有によって変わったデータは、画面の部品が購読できる。
 */

import { openTranslationCache } from '../translate/cache.ts'
import { loadGlossary, loadGlossaryUpdatedAt, saveGlossary } from '../translate/glossary.ts'
import { isReaderDocument, readerStore } from '../reader/store.ts'
import type { ReaderDocument } from '../reader/types.ts'
import { historyStore } from '../viewer/history.ts'
import { SyncClient } from './api.ts'
import type { RemoteHistoryEntry } from './protocol.ts'
import { applySyncLink, isSyncReady, loadSyncSettings, saveSyncSettings } from './settings.ts'
import type { SyncSettings } from './settings.ts'
import { INITIAL_CURSOR, syncGlossary, syncHistory, syncReaders, syncTranslations } from './sync.ts'
import type { RemoteReader, SyncCursor } from './sync.ts'

export type SyncStatus =
  /** 共有しない設定、または、設定が足りない。 */
  | { phase: 'off' }
  | { phase: 'idle'; lastSyncedAt: number | null; summary: string | null }
  | { phase: 'syncing' }
  | { phase: 'error'; message: string }

/** 変えたあと、共有を始めるまで待つ時間(ミリ秒)。続けて変えた場合に、1 回にまとめる。 */
const DEBOUNCE_MS = 2000
/** 画面を表示している間の、共有の間隔(ミリ秒)。 */
const INTERVAL_MS = 60_000

// 設定を渡すためのリンク(QR コード)で開いた場合は、先に、その設定を保存する。
applySyncLink()

let settings: SyncSettings = loadSyncSettings()
let status: SyncStatus = isSyncReady(settings) ? { phase: 'idle', lastSyncedAt: null, summary: null } : { phase: 'off' }
/** 共有先にあって、この端末に無い PDF。 */
let remoteOnly: RemoteHistoryEntry[] = []
/** 共有先のほうが新しい(または、この端末に無い)、「読みやすい表示」の記事のデータ。 */
let remoteReaders: RemoteReader[] = []
let running: Promise<void> | null = null
let timer: ReturnType<typeof setTimeout> | undefined

const statusListeners = new Set<() => void>()
const dataListeners = new Set<() => void>()

function emit(listeners: Set<() => void>): void {
  for (const listener of listeners) listener()
}

function setStatus(next: SyncStatus): void {
  status = next
  emit(statusListeners)
}

export function getSyncSettings(): SyncSettings {
  return settings
}

export function getSyncStatus(): SyncStatus {
  return status
}

/** 共有の状態と設定が変わったときに呼ばれる。 */
export function subscribeSyncStatus(listener: () => void): () => void {
  statusListeners.add(listener)
  return () => statusListeners.delete(listener)
}

/** 共有によって、履歴や用語集が変わったときに呼ばれる。 */
export function subscribeSyncData(listener: () => void): () => void {
  dataListeners.add(listener)
  return () => dataListeners.delete(listener)
}

export function getRemoteOnlyHistory(): readonly RemoteHistoryEntry[] {
  return remoteOnly
}

export function getRemoteReaders(): readonly RemoteReader[] {
  return remoteReaders
}

/**
 * 「読みやすい表示」の記事のデータを取り出す。共有先のほうが新しい場合は、受け取って、この端末にも保存する。
 * どこにも無ければ undefined。
 */
export async function loadReaderDocument(id: string): Promise<ReaderDocument | undefined> {
  const remote = remoteReaders.find((item) => item.id === id)
  const client = createSyncClient()
  if (remote && client) {
    const data = await client.downloadReader(id, remote.chunks)
    const document: unknown = JSON.parse(new TextDecoder().decode(data))
    if (isReaderDocument(document)) {
      await readerStore.put(document).catch(() => undefined)
      remoteReaders = remoteReaders.filter((item) => item.id !== id)
      return document
    }
  }
  return readerStore.get(id)
}

export function createSyncClient(): SyncClient | null {
  return isSyncReady(settings) ? new SyncClient({ baseUrl: settings.baseUrl, token: settings.token }) : null
}

export function updateSyncSettings(patch: Partial<SyncSettings>): void {
  settings = { ...settings, ...patch }
  saveSyncSettings(settings)
  remoteOnly = []
  remoteReaders = []
  setStatus(isSyncReady(settings) ? { phase: 'idle', lastSyncedAt: null, summary: null } : { phase: 'off' })
  emit(dataListeners)
}

function cursorKey(baseUrl: string): string {
  return `syncCursor:${baseUrl}`
}

function loadCursor(baseUrl: string): SyncCursor {
  try {
    const stored = JSON.parse(localStorage.getItem(cursorKey(baseUrl)) ?? 'null') as Partial<SyncCursor> | null
    return {
      translationsPulled: typeof stored?.translationsPulled === 'number' ? stored.translationsPulled : 0,
      translationsPushedAt: typeof stored?.translationsPushedAt === 'number' ? stored.translationsPushedAt : 0,
    }
  } catch {
    return INITIAL_CURSOR
  }
}

function saveCursor(baseUrl: string, cursor: SyncCursor): void {
  try {
    localStorage.setItem(cursorKey(baseUrl), JSON.stringify(cursor))
  } catch {
    // 保存できない場合は、次回、はじめから突き合わせる。
  }
}

async function run(client: SyncClient, baseUrl: string): Promise<void> {
  setStatus({ phase: 'syncing' })
  try {
    const cache = await openTranslationCache()
    const translations = await syncTranslations(client, cache, loadCursor(baseUrl))
    saveCursor(baseUrl, translations.cursor)

    const before = (await historyStore.list()).length
    remoteOnly = await syncHistory(client, historyStore)
    const removed = before - (await historyStore.list()).length
    remoteReaders = await syncReaders(client, readerStore)

    const glossary = await syncGlossary(client, { rows: loadGlossary(), updatedAt: loadGlossaryUpdatedAt() })
    if (glossary) saveGlossary(glossary.rows, glossary.updatedAt)

    emit(dataListeners)
    const parts = [
      `訳文: 受け取り ${translations.pulled} 件、送信 ${translations.pushed} 件`,
      `ほかの端末にある PDF: ${remoteOnly.length} 件`,
      ...(removed > 0 ? [`ほかの端末で消した PDF: ${removed} 件`] : []),
      ...(glossary ? ['用語集を、ほかの端末のものに置き換えました'] : []),
    ]
    setStatus({ phase: 'idle', lastSyncedAt: Date.now(), summary: parts.join('、') })
  } catch (error) {
    setStatus({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}

/** いますぐ共有する。すでに共有している最中なら、それが終わるのを待つ。共有しない設定の場合は、何もしない。 */
export function syncNow(): Promise<void> {
  if (running) return running
  const client = createSyncClient()
  if (!client) return Promise.resolve()
  running = run(client, settings.baseUrl).finally(() => {
    running = null
  })
  return running
}

/** 少し待ってから共有する。待っている間に、もう一度呼ばれた場合は、待ち直す。 */
export function requestSync(delayMs: number = DEBOUNCE_MS): void {
  if (!isSyncReady(settings)) return
  clearTimeout(timer)
  timer = setTimeout(() => void syncNow(), delayMs)
}

let started = false

/** アプリを開いたときに 1 回だけ呼ぶ。開いた直後と、その後は一定の間隔で、共有する。 */
export function startAutoSync(): void {
  if (started) return
  started = true
  void syncNow()
  setInterval(() => {
    if (document.visibilityState === 'visible') void syncNow()
  }, INTERVAL_MS)
}
