/**
 * 「読みやすい表示」の記事のデータの保存。ブラウザ内蔵のデータベース(IndexedDB)に置く。
 *
 * 記事のデータは、画像を含むので、数 MB になる。一覧を作るときに全部を読まずに済むよう、
 * 作った時刻だけを、別の表に置く。
 */

import { READER_VERSION } from './types.ts'
import type { ReaderDocument } from './types.ts'

export interface ReaderMeta {
  id: string
  createdAt: number
}

export interface ReaderStore {
  listMeta(): Promise<ReaderMeta[]>
  get(id: string): Promise<ReaderDocument | undefined>
  put(document: ReaderDocument): Promise<void>
  remove(id: string): Promise<void>
}

const DATABASE_NAME = 'translated-paper-pdf-viewer-reader'
const DOCUMENT_STORE = 'documents'
const META_STORE = 'meta'

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB の操作に失敗しました'))
  })
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB の操作に失敗しました'))
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB の操作が取り消されました'))
  })
}

let opening: Promise<IDBDatabase> | undefined

function database(): Promise<IDBDatabase> {
  opening ??= (async () => {
    const open = indexedDB.open(DATABASE_NAME, 1)
    open.onupgradeneeded = () => {
      open.result.createObjectStore(DOCUMENT_STORE, { keyPath: 'id' })
      open.result.createObjectStore(META_STORE, { keyPath: 'id' })
    }
    return promisify(open)
  })()
  opening.catch(() => {
    opening = undefined
  })
  return opening
}

/** 受け取ったデータが、いまの版の記事のデータとして読めるかどうか。 */
export function isReaderDocument(value: unknown): value is ReaderDocument {
  if (value === null || typeof value !== 'object') return false
  const document = value as Partial<ReaderDocument>
  return document.version === READER_VERSION && typeof document.id === 'string' && typeof document.createdAt === 'number' && Array.isArray(document.blocks)
}

/** 記事のデータの保存先。IndexedDB が使えない場合(プライベートウィンドウなど)は、それぞれの操作が失敗する。 */
export const readerStore: ReaderStore = {
  async listMeta() {
    const store = (await database()).transaction(META_STORE, 'readonly').objectStore(META_STORE)
    return (await promisify(store.getAll())) as ReaderMeta[]
  },
  async get(id) {
    const store = (await database()).transaction(DOCUMENT_STORE, 'readonly').objectStore(DOCUMENT_STORE)
    const value: unknown = await promisify(store.get(id))
    return isReaderDocument(value) ? value : undefined
  },
  async put(document) {
    const transaction = (await database()).transaction([DOCUMENT_STORE, META_STORE], 'readwrite')
    const done = finished(transaction)
    transaction.objectStore(DOCUMENT_STORE).put(document)
    transaction.objectStore(META_STORE).put({ id: document.id, createdAt: document.createdAt } satisfies ReaderMeta)
    await done
  },
  async remove(id) {
    const transaction = (await database()).transaction([DOCUMENT_STORE, META_STORE], 'readwrite')
    const done = finished(transaction)
    transaction.objectStore(DOCUMENT_STORE).delete(id)
    transaction.objectStore(META_STORE).delete(id)
    await done
  },
}
