/**
 * 開いた PDF の履歴。ブラウザ内蔵のデータベース(IndexedDB)に、PDF のファイルそのものを置く。
 *
 * 履歴から選ぶと、ファイルを選び直さずに、同じ PDF を開ける。
 * 訳文は、別の保存先(translate/cache.ts)にあるので、開き直すと、保存してある訳文がそのまま使われる。
 * データは、このブラウザの中だけにあり、どこにも送らない。
 */

export interface HistoryEntry {
  /** PDF を見分ける値。PDF.js が、ファイルの内容から求める(fingerprint)。 */
  id: string
  /** ファイルの名前、または arXiv:<ID>。題名が分からない間は、これを表示する。 */
  name: string
  /** 論文の題名。1 ページ目の題名、または PDF に書かれた題名から取る。分からなければ持たない。 */
  title?: string
  pages: number
  /** ファイルの大きさ(バイト)。 */
  bytes: number
  /** 最後に開いた時刻(ミリ秒)。 */
  openedAt: number
}

/** 履歴に残す PDF の数の上限。超えた分は、最後に開いた時刻の古いものから消す。 */
export const MAX_HISTORY = 30

/** 最後に開いた時刻の新しい順に並べる。 */
export function sortEntries(entries: readonly HistoryEntry[]): HistoryEntry[] {
  return [...entries].sort((a, b) => b.openedAt - a.openedAt)
}

/** 上限を超えた分の、消す PDF の id。最後に開いた時刻の古いものから選ぶ。 */
export function overflowIds(entries: readonly HistoryEntry[], max = MAX_HISTORY): string[] {
  return sortEntries(entries)
    .slice(Math.max(max, 0))
    .map((entry) => entry.id)
}

/** ファイルの大きさを、画面に出す文字列にする。 */
export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1000))} KB`
}

/** 時刻を、画面に出す文字列にする。例: 2026/11/17 15:04 */
export function formatTime(time: number): string {
  const date = new Date(time)
  const two = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${two(date.getHours())}:${two(date.getMinutes())}`
}

/** 題名として出す文字数の上限。 */
const MAX_TITLE_LENGTH = 300

/**
 * 1 ページ目から読み取った題名を、表示する形に整える。
 * 数式の目印(<m1> など)と、末尾の脚注の記号を除く。語が残らない場合は null。
 */
export function cleanTitle(text: string): string | null {
  const cleaned = text
    .replace(/<m\d+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*[*∗†‡§¶]+$/u, '')
    .slice(0, MAX_TITLE_LENGTH)
    .trim()
  return /[\p{L}]{2}/u.test(cleaned) ? cleaned : null
}

/**
 * PDF に書かれた題名(文書の情報の Title)を、表示する形に整える。
 * 題名ではなく、ファイルの名前や、作ったソフトの名前が入っていることがある。それらは使わず、null を返す。
 */
export function cleanMetadataTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const title = cleanTitle(value)
  if (title === null || title.length < 8 || !title.includes(' ')) return null
  if (/\.(pdf|docx?|tex|dvi|indd|ps)$/i.test(title)) return null
  if (/^(microsoft word|untitled|arxiv:|doi:|https?:)/i.test(title)) return null
  return title
}

/** 一覧に出す名前。題名が分かっていれば題名、分からなければファイルの名前。 */
export function displayName(entry: HistoryEntry): string {
  return entry.title ?? entry.name
}

const DATABASE_NAME = 'translated-paper-pdf-viewer-history'
/** 一覧に出す情報。PDF のファイルとは別に置き、一覧を作るときに、ファイルを読まずに済ませる。 */
const ENTRY_STORE = 'entries'
const FILE_STORE = 'files'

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

export interface HistoryStore {
  /** 最後に開いた時刻の新しい順の一覧。 */
  list(): Promise<HistoryEntry[]>
  /**
   * PDF を履歴に入れる。同じ PDF がすでにあれば、置き換える。上限を超えた分は消す。
   * 渡した項目に題名が無く、すでにある項目に題名がある場合は、その題名を残す。
   */
  save(entry: HistoryEntry, data: ArrayBuffer): Promise<void>
  /** 題名を書き込む。履歴に無い PDF の場合は、何もしない。 */
  setTitle(id: string, title: string): Promise<void>
  /** PDF のファイルを取り出す。無ければ undefined。 */
  load(id: string): Promise<ArrayBuffer | undefined>
  remove(id: string): Promise<void>
}

let opening: Promise<IDBDatabase> | undefined

function database(): Promise<IDBDatabase> {
  opening ??= (async () => {
    const open = indexedDB.open(DATABASE_NAME, 1)
    open.onupgradeneeded = () => {
      open.result.createObjectStore(ENTRY_STORE, { keyPath: 'id' })
      open.result.createObjectStore(FILE_STORE)
    }
    return promisify(open)
  })()
  // 開けなかった場合は、次の呼び出しで、もう一度試す。
  opening.catch(() => {
    opening = undefined
  })
  return opening
}

/** 履歴の保存先。IndexedDB が使えない場合(プライベートウィンドウなど)は、それぞれの操作が失敗する。 */
export const historyStore: HistoryStore = {
  async list() {
    const store = (await database()).transaction(ENTRY_STORE, 'readonly').objectStore(ENTRY_STORE)
    return sortEntries((await promisify(store.getAll())) as HistoryEntry[])
  },
  async save(entry, data) {
    const transaction = (await database()).transaction([ENTRY_STORE, FILE_STORE], 'readwrite')
    const entries = transaction.objectStore(ENTRY_STORE)
    const files = transaction.objectStore(FILE_STORE)
    const done = finished(transaction)
    const existing = (await promisify(entries.get(entry.id))) as HistoryEntry | undefined
    const title = entry.title ?? existing?.title
    entries.put(title === undefined ? entry : { ...entry, title })
    files.put(data, entry.id)
    const all = (await promisify(entries.getAll())) as HistoryEntry[]
    for (const id of overflowIds(all)) {
      entries.delete(id)
      files.delete(id)
    }
    await done
  },
  async setTitle(id, title) {
    const transaction = (await database()).transaction(ENTRY_STORE, 'readwrite')
    const entries = transaction.objectStore(ENTRY_STORE)
    const done = finished(transaction)
    const existing = (await promisify(entries.get(id))) as HistoryEntry | undefined
    if (existing && existing.title !== title) entries.put({ ...existing, title })
    await done
  },
  async load(id) {
    const store = (await database()).transaction(FILE_STORE, 'readonly').objectStore(FILE_STORE)
    return (await promisify(store.get(id))) as ArrayBuffer | undefined
  },
  async remove(id) {
    const transaction = (await database()).transaction([ENTRY_STORE, FILE_STORE], 'readwrite')
    const done = finished(transaction)
    transaction.objectStore(ENTRY_STORE).delete(id)
    transaction.objectStore(FILE_STORE).delete(id)
    await done
  },
}
