/**
 * 「読みやすい表示」の記事のデータ。
 *
 * 訳した論文を、PDF のレイアウトから切り離して、上から順に読める記事の形にしたもの。
 * 文章は訳文の文字として持ち、図、表、独立した数式、文中の数式は、ページから切り抜いた画像として持つ。
 * 画像は、データの中に埋め込む(data: の URL)。そのため、このデータだけで、記事を表示できる。
 * パソコンで作り、端末の間で共有して、スマホでは、これを受け取って表示するだけにする。
 */

/** データの形の版。形を変えたら上げる。読めない版のデータは、作り直す。 */
export const READER_VERSION = 1

/** 文章の種類。見出しや本文などの、表示のしかたを決める。 */
export type ReaderTextKind = 'title' | 'heading' | 'abstract' | 'paragraph' | 'caption' | 'footnote' | 'original'

/** 画像の種類。 */
export type ReaderImageKind = 'figure' | 'table' | 'formula' | 'algorithm'

/** 文中の数式の、画像 1 つ。長さは、原文の文字の大きさを 1 とする単位(em)。 */
export interface ReaderMathPart {
  src: string
  width: number
  height: number
  /** 画像の下端が、文字の基準線より下に出る長さ。 */
  below: number
}

export interface ReaderMath {
  /** 訳文の中の目印(<m1> など)の番号。 */
  id: number
  parts: ReaderMathPart[]
  /** PDF から読み取った、数式の文字。画像を出せないときの代わりに使う。 */
  text: string
}

export interface ReaderTextBlock {
  type: 'text'
  kind: ReaderTextKind
  /** 表示する文章。訳文、または原文。文中の数式は、目印(<m1> など)で入っている。 */
  text: string
  /** 訳さずに、文章の前に付ける文字列(節の番号など)。無ければ空文字列。 */
  prefix: string
  /** text が訳文なら true。訳していない(訳せなかった、または訳さない種類の)文章なら false。 */
  translated: boolean
  math: ReaderMath[]
  /** この文章が始まるページの番号。 */
  page: number
}

export interface ReaderImageBlock {
  type: 'image'
  kind: ReaderImageKind
  src: string
  /** 画像の、もとのページの上での大きさ(ポイント)。表示の幅を決めるために使う。 */
  width: number
  height: number
  page: number
}

export type ReaderBlock = ReaderTextBlock | ReaderImageBlock

export interface ReaderDocument {
  version: number
  /** PDF を見分ける値。履歴の id と同じ。 */
  id: string
  /** 作った時刻(ミリ秒)。端末の間で共有するときに、新しいほうを残すために使う。 */
  createdAt: number
  /** 訳文を作ったモデルの名前。 */
  modelId: string
  pages: number
  blocks: ReaderBlock[]
}
