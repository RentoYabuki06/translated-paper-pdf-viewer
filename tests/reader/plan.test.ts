import { describe, expect, it } from 'vitest'
import type { Paragraph } from '../../src/analysis/types.ts'
import type { TranslationUnit } from '../../src/analysis/units.ts'
import type { ParagraphKind } from '../../src/layout/assign.ts'
import type { LayoutLabel, LayoutRegion } from '../../src/layout/types.ts'
import { paddedRect, planPage } from '../../src/reader/plan.ts'

function region(label: LayoutLabel, order: number, x: number, y: number, width: number, height: number): LayoutRegion {
  return { label, order, score: 0.9, x, y, width, height }
}

function paragraph(text: string, x: number, y: number, width: number, height: number): Paragraph {
  return { text, x, y, width, height, lines: [], fontSize: 10, mathRatio: 0 }
}

/** 領域と同じ範囲を占める翻訳単位。order は、units.ts と同じ決め方にする。 */
function unit(id: string, kind: ParagraphKind, source: LayoutRegion): TranslationUnit {
  const rect = { x: source.x, y: source.y, width: source.width, height: source.height }
  return {
    id,
    pageNumber: 1,
    index: 0,
    order: source.order * 10_000 + source.y,
    source: id,
    prefix: '',
    math: [],
    kind,
    fontSize: 10,
    linePitch: 12,
    fragments: [{ pageNumber: 1, rect, lineCount: 1, indented: false, maxWidth: rect.width, maxHeight: rect.height }],
    atColumnTop: false,
    atColumnBottom: false,
    lastLineFull: false,
  }
}

function describe1(plans: ReturnType<typeof planPage>): string[] {
  return plans.map((plan) => (plan.type === 'unit' ? `${plan.kind}:${plan.unit.id}` : plan.type === 'image' ? `image:${plan.kind}` : `original:${plan.text}`))
}

describe('planPage', () => {
  it('翻訳単位と図を、レイアウト検出が出した読む順番に並べる', () => {
    const title = region('doc_title', 0, 100, 50, 400, 30)
    const body = region('text', 1, 50, 100, 250, 200)
    const figure = region('image', 2, 320, 100, 250, 150)
    const caption = region('figure_title', 3, 320, 260, 250, 20)
    const plans = planPage({
      pageNumber: 1,
      units: [unit('caption', 'figure_title', caption), unit('title', 'doc_title', title), unit('body', 'text', body)],
      fragmentRects: [title, body, caption],
      regions: [figure, caption, body, title],
      paragraphs: [],
    })
    expect(describe1(plans)).toEqual(['title:title', 'paragraph:body', 'image:figure', 'caption:caption'])
  })

  it('訳さなかった段落のうち、本文の種類と参考文献は、原文のまま出す', () => {
    const authors = region('text', 1, 100, 90, 400, 40)
    const reference = region('reference_content', 2, 50, 300, 500, 30)
    const pageNumber = region('number', 3, 290, 760, 20, 10)
    const plans = planPage({
      pageNumber: 1,
      units: [],
      fragmentRects: [],
      regions: [authors, reference, pageNumber],
      paragraphs: [
        paragraph('[1] A. Author. A paper.', 50, 300, 500, 30),
        paragraph('Alice  Bob', 100, 90, 400, 40),
        paragraph('3', 290, 760, 20, 10),
        // どの領域とも重ならない段落は、出さない。
        paragraph('stray', 10, 600, 30, 10),
      ],
    })
    expect(describe1(plans)).toEqual(['original:Alice  Bob', 'original:[1] A. Author. A paper.'])
  })

  it('翻訳単位になった段落と、図や表の中の文字は、原文としては出さない', () => {
    const body = region('text', 1, 50, 100, 250, 200)
    const table = region('table', 2, 320, 100, 250, 150)
    const plans = planPage({
      pageNumber: 1,
      units: [unit('body', 'text', body)],
      fragmentRects: [body],
      regions: [body, table],
      paragraphs: [paragraph('body text', 50, 100, 250, 200), paragraph('cell', 330, 110, 40, 10)],
    })
    expect(describe1(plans)).toEqual(['paragraph:body', 'image:table'])
  })

  it('ほかの図にほぼ入っている図は、外側だけを出す', () => {
    const outer = region('image', 1, 100, 100, 400, 300)
    const inner = region('chart', 2, 120, 120, 100, 100)
    const formula = region('display_formula', 3, 100, 450, 300, 40)
    const plans = planPage({ pageNumber: 2, units: [], fragmentRects: [], regions: [inner, outer, formula], paragraphs: [] })
    expect(describe1(plans)).toEqual(['image:figure', 'image:formula'])
    expect(plans[0]).toMatchObject({ rect: outer, page: 2 })
  })

  it('記事に出さない種類の翻訳単位は、並べない', () => {
    const header = region('header', 0, 50, 20, 500, 10)
    expect(planPage({ pageNumber: 1, units: [unit('header', 'header', header)], fragmentRects: [header], regions: [header], paragraphs: [] })).toEqual([])
  })
})

describe('paddedRect', () => {
  it('余白を足す。ページの外へは出さない', () => {
    expect(paddedRect({ x: 100, y: 100, width: 50, height: 20 }, 612, 792)).toEqual({ x: 96, y: 96, width: 58, height: 28 })
    expect(paddedRect({ x: 1, y: 2, width: 610, height: 789 }, 612, 792)).toEqual({ x: 0, y: 0, width: 612, height: 792 })
  })
})
