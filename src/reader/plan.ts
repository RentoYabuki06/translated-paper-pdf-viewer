/**
 * 「読みやすい表示」の記事に、何を、どの順で並べるかを決める。画像は扱わない(切り抜く範囲だけを決める)。
 *
 * 並べるものは、3 種類ある。
 * - 翻訳単位(訳した段落)。訳文があれば訳文を、無ければ原文を出す。
 * - 訳さなかった段落のうち、読む価値があるもの(著者の一覧、参考文献)。原文のまま出す。
 * - 図、表、独立した数式、アルゴリズム。ページから切り抜いた画像として出す。
 *
 * ページの中の順番は、レイアウト検出が出した読む順番に従う(翻訳単位の order と同じ決め方)。
 */

import type { TranslationUnit } from '../analysis/units.ts'
import type { Paragraph, Rect } from '../analysis/types.ts'
import { assignKind } from '../layout/assign.ts'
import type { ParagraphKind } from '../layout/assign.ts'
import type { LayoutLabel, LayoutRegion } from '../layout/types.ts'
import type { ReaderImageKind, ReaderTextKind } from './types.ts'

/** 1 ページ分の材料。 */
export interface ReaderPageInput {
  pageNumber: number
  /** このページから始まる翻訳単位(段やページをまたぐ段落を、つないだあとのもの)。 */
  units: readonly TranslationUnit[]
  /** このページに表示される、翻訳単位の断片の範囲。前のページから続く段落の分も含む。 */
  fragmentRects: readonly Rect[]
  regions: readonly LayoutRegion[]
  paragraphs: readonly Paragraph[]
}

export type BlockPlan =
  | { type: 'unit'; kind: ReaderTextKind; unit: TranslationUnit; page: number }
  | { type: 'original'; text: string; page: number }
  | { type: 'image'; kind: ReaderImageKind; rect: Rect; page: number }

const TEXT_KINDS: Partial<Record<ParagraphKind, ReaderTextKind>> = {
  doc_title: 'title',
  paragraph_title: 'heading',
  abstract: 'abstract',
  text: 'paragraph',
  figure_title: 'caption',
  footnote: 'footnote',
  vision_footnote: 'footnote',
}

const IMAGE_KINDS: Partial<Record<LayoutLabel, ReaderImageKind>> = {
  image: 'figure',
  chart: 'figure',
  table: 'table',
  display_formula: 'formula',
  algorithm: 'algorithm',
}

/** 訳さなかった段落のうち、原文のまま出す種類。本文と同じ種類の段落(著者の一覧など)と、参考文献。 */
const ORIGINAL_KINDS: ReadonlySet<ParagraphKind> = new Set<ParagraphKind>(['text', 'abstract', 'reference', 'reference_content', 'content'])

/** 切り抜く範囲に足す余白(ポイント)。検出した範囲は、図の端を少し切ることがある。 */
const IMAGE_PAD = 4
/** ある領域の面積のうち、この割合以上が別の領域に入っていたら、同じ図の一部とみなして、出さない。 */
const CONTAINED = 0.8

function area(rect: Rect): number {
  return Math.max(0, rect.width) * Math.max(0, rect.height)
}

function intersectionArea(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

function contains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height
}

/** 読む順番。翻訳単位の order(analysis/units.ts)と同じ決め方。 */
function orderOf(region: LayoutRegion | undefined, y: number): number {
  return (region?.order ?? 0) * 10_000 + y
}

/** 余白を足し、ページの中に収めた、切り抜く範囲。 */
export function paddedRect(rect: Rect, pageWidth: number, pageHeight: number): Rect {
  const x = Math.max(0, rect.x - IMAGE_PAD)
  const y = Math.max(0, rect.y - IMAGE_PAD)
  const right = Math.min(pageWidth, rect.x + rect.width + IMAGE_PAD)
  const bottom = Math.min(pageHeight, rect.y + rect.height + IMAGE_PAD)
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) }
}

/** 画像として出す領域を選ぶ。ほかの領域にほぼ入っている領域(図の中の小さな図など)は、外側だけを出す。 */
function imageRegions(regions: readonly LayoutRegion[]): LayoutRegion[] {
  const candidates = regions.filter((region) => IMAGE_KINDS[region.label] !== undefined && area(region) > 0)
  return candidates.filter(
    (region) =>
      !candidates.some(
        (other) =>
          other !== region &&
          // 同じ大きさで重なる 2 つの領域は、先にあるほうだけを残す。
          (area(other) > area(region) || (area(other) === area(region) && candidates.indexOf(other) < candidates.indexOf(region))) &&
          intersectionArea(region, other) / area(region) >= CONTAINED,
      ),
  )
}

/** 1 ページ分の並びを決める。 */
export function planPage(input: ReaderPageInput): BlockPlan[] {
  const { pageNumber: page, units, fragmentRects, regions, paragraphs } = input
  const entries: { order: number; plan: BlockPlan }[] = []

  for (const unit of units) {
    const kind = TEXT_KINDS[unit.kind]
    if (kind) entries.push({ order: unit.order, plan: { type: 'unit', kind, unit, page } })
  }

  const images = imageRegions(regions)
  for (const region of images) {
    const kind = IMAGE_KINDS[region.label] as ReaderImageKind
    entries.push({ order: orderOf(region, region.y), plan: { type: 'image', kind, rect: region, page } })
  }

  for (const paragraph of paragraphs) {
    const centerX = paragraph.x + paragraph.width / 2
    const centerY = paragraph.y + paragraph.height / 2
    // 翻訳単位になった段落と、図や表の中の文字は、ここでは出さない。
    if (fragmentRects.some((rect) => contains(rect, centerX, centerY))) continue
    if (images.some((region) => contains(region, centerX, centerY))) continue
    const assignment = assignKind(paragraph, regions)
    if (!ORIGINAL_KINDS.has(assignment.kind)) continue
    const text = paragraph.text.trim()
    if (text.length === 0) continue
    entries.push({ order: orderOf(assignment.region, paragraph.y), plan: { type: 'original', text, page } })
  }

  return entries.sort((a, b) => a.order - b.order).map((entry) => entry.plan)
}
