/**
 * 端末の間でデータを共有する API の、やり取りの形。
 * アプリの側(api.ts)と、サーバーの側(worker/index.ts)の両方が使う。
 */

/** 1 回の依頼で送る、または受け取る訳文の数の上限。 */
export const MAX_TRANSLATIONS_PER_REQUEST = 50

/**
 * PDF のファイルを分ける大きさ(バイト)。
 * サーバーのデータベース(Cloudflare D1)は、1 つの値が 2 MB までなので、それより小さくする。
 */
export const MAX_CHUNK_BYTES = 1_000_000

/** サーバーに残す履歴の数の上限。アプリの側の上限(viewer/history.ts の MAX_HISTORY)と同じ値。 */
export const HISTORY_LIMIT = 30

/** 訳文の 1 件。key は、アプリが作る鍵(translate/cache.ts)。 */
export interface RemoteTranslation {
  key: string
  text: string
  savedAt: number
  withoutGlossary?: boolean
}

export interface TranslationPage {
  items: RemoteTranslation[]
  /** ここまでの通し番号。次に取りに行くときの after に渡す。 */
  next: number
  /** 続きがあるかもしれない場合は true。 */
  more: boolean
}

export interface RemoteHistoryEntry {
  id: string
  name: string
  title?: string
  pages: number
  bytes: number
  openedAt: number
  /** PDF のファイルを分けた数。0 の場合は、ファイルがサーバーに無い。 */
  chunks: number
  /** 消した時刻。入っている場合は、消した PDF の記録。 */
  deletedAt?: number
  /** 「読みやすい表示」の記事のデータを分けた数。0 の場合は、共有先に無い。 */
  readerChunks: number
  /** 記事のデータを作った時刻(ミリ秒)。無い場合は 0。 */
  readerAt: number
}

/** 丸ごと置き換えるデータ(用語集)。 */
export interface RemoteDocument {
  value: unknown
  updatedAt: number
}
