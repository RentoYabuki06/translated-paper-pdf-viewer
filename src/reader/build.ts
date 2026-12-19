/**
 * 「読みやすい表示」の記事のデータを作る。
 *
 * 並びは plan.ts が決める。ここでは、図や数式の画像を、ページから切り抜いて、データに埋め込む。
 * ページは、1 枚ずつ描画し、切り抜き終えたら、すぐに手放す。
 */

import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { MathPart } from '../analysis/source.ts'
import type { Rect } from '../analysis/types.ts'
import type { TranslationUnit } from '../analysis/units.ts'
import { renderPage } from '../pdf/render.ts'
import type { UnitState } from '../viewer/session.ts'
import { paddedRect, planPage } from './plan.ts'
import type { BlockPlan, ReaderPageInput } from './plan.ts'
import { READER_VERSION } from './types.ts'
import type { ReaderBlock, ReaderDocument, ReaderMath } from './types.ts'

/** 切り抜きのもとにする、ページの描画の倍率。文中の数式を、スマホの画面で拡大しても読める細かさにする。 */
const RENDER_SCALE = 3
/** 図や表の画像の、横の画素数の上限。これを超える場合は、縮めて入れる。 */
const MAX_IMAGE_PIXELS_WIDE = 1600
/** 画像の形式と品質。WebP は、同じ見た目で PNG や JPEG より小さく、iPhone のブラウザでも表示できる。 */
const IMAGE_TYPE = 'image/webp'
const IMAGE_QUALITY = 0.9

export interface ReaderBuildInput {
  /** PDF を見分ける値。 */
  id: string
  modelId: string
  pages: readonly ReaderPageInput[]
  states: ReadonlyMap<string, UnitState>
}

interface CropRequest {
  rect: Rect
  maxPixelsWide: number | null
  assign: (src: string) => void
}

/** 描画したページから、範囲を切り抜いて、data: の URL にする。 */
function crop(page: HTMLCanvasElement, scratch: HTMLCanvasElement, rect: Rect, maxPixelsWide: number | null): string {
  const sourceWidth = Math.max(1, Math.round(rect.width * RENDER_SCALE))
  const sourceHeight = Math.max(1, Math.round(rect.height * RENDER_SCALE))
  const shrink = maxPixelsWide !== null && sourceWidth > maxPixelsWide ? maxPixelsWide / sourceWidth : 1
  scratch.width = Math.max(1, Math.round(sourceWidth * shrink))
  scratch.height = Math.max(1, Math.round(sourceHeight * shrink))
  const context = scratch.getContext('2d')
  if (!context) throw new Error('画像を切り抜けませんでした')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, scratch.width, scratch.height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(page, Math.round(rect.x * RENDER_SCALE), Math.round(rect.y * RENDER_SCALE), sourceWidth, sourceHeight, 0, 0, scratch.width, scratch.height)
  return scratch.toDataURL(IMAGE_TYPE, IMAGE_QUALITY)
}

function mathOf(unit: TranslationUnit, request: (pageNumber: number, crop: CropRequest) => void): ReaderMath[] {
  const em = unit.fontSize > 0 ? unit.fontSize : 10
  return unit.math.map((slot) => ({
    id: slot.id,
    text: slot.text,
    parts: slot.parts.map((part: MathPart) => {
      const entry = { src: '', width: part.width / em, height: part.height / em, below: (part.y + part.height - part.baseline) / em }
      request(part.pageNumber, { rect: part, maxPixelsWide: null, assign: (src) => (entry.src = src) })
      return entry
    }),
  }))
}

/**
 * 記事のデータを作る。onProgress には、切り抜き終えたページの数と、切り抜くページの総数を渡す。
 */
export async function buildReaderDocument(
  document: PDFDocumentProxy,
  input: ReaderBuildInput,
  onProgress?: (done: number, total: number) => void,
): Promise<ReaderDocument> {
  const blocks: ReaderBlock[] = []
  const requests = new Map<number, CropRequest[]>()
  const request = (pageNumber: number, item: CropRequest) => {
    const list = requests.get(pageNumber)
    if (list) list.push(item)
    else requests.set(pageNumber, [item])
  }
  /** 図や表を切り抜く範囲は、ページの大きさが分かってから決める。 */
  const imagePlans: { plan: Extract<BlockPlan, { type: 'image' }>; block: Extract<ReaderBlock, { type: 'image' }> }[] = []

  for (const page of input.pages) {
    for (const plan of planPage(page)) {
      if (plan.type === 'unit') {
        const state = input.states.get(plan.unit.id)
        const translated = state?.status === 'done' && state.text.length > 0
        blocks.push({
          type: 'text',
          kind: plan.kind,
          text: translated ? state.text : plan.unit.source,
          prefix: plan.unit.prefix,
          translated,
          math: mathOf(plan.unit, request),
          page: plan.page,
        })
      } else if (plan.type === 'original') {
        blocks.push({ type: 'text', kind: 'original', text: plan.text, prefix: '', translated: false, math: [], page: plan.page })
      } else {
        const block: Extract<ReaderBlock, { type: 'image' }> = { type: 'image', kind: plan.kind, src: '', width: plan.rect.width, height: plan.rect.height, page: plan.page }
        blocks.push(block)
        imagePlans.push({ plan, block })
      }
    }
  }

  const imagePages = new Set(imagePlans.map(({ plan }) => plan.page))
  const pageNumbers = [...new Set([...requests.keys(), ...imagePages])].sort((a, b) => a - b)
  const canvas = globalThis.document.createElement('canvas')
  const scratch = globalThis.document.createElement('canvas')
  try {
    for (const [index, pageNumber] of pageNumbers.entries()) {
      const page = await document.getPage(pageNumber)
      const viewport = page.getViewport({ scale: 1 })
      await renderPage(page, canvas, { scale: RENDER_SCALE, outputScale: 1 }).promise
      for (const { plan, block } of imagePlans) {
        if (plan.page !== pageNumber) continue
        const rect = paddedRect(plan.rect, viewport.width, viewport.height)
        block.width = rect.width
        block.height = rect.height
        block.src = crop(canvas, scratch, rect, MAX_IMAGE_PIXELS_WIDE)
      }
      for (const item of requests.get(pageNumber) ?? []) item.assign(crop(canvas, scratch, item.rect, item.maxPixelsWide))
      onProgress?.(index + 1, pageNumbers.length)
      // 画面の描画に、順番を譲る。
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  } finally {
    for (const used of [canvas, scratch]) {
      used.width = 0
      used.height = 0
    }
  }

  return { version: READER_VERSION, id: input.id, createdAt: Date.now(), modelId: input.modelId, pages: input.pages.length, blocks }
}
