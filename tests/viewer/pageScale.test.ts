import { describe, expect, it } from 'vitest'
import { cappedOutputScale, MAX_CANVAS_PIXELS } from '../../src/pdf/render.ts'
import { fitScale, initialScaleSetting, resolveScale } from '../../src/viewer/pageScale.ts'

describe('fitScale', () => {
  it('ページの幅が、置ける幅に収まる倍率を返す', () => {
    // iPhone の画面(幅 390。左右の余白を引いて 358)に、レターサイズ(幅 612 ポイント)のページを置く。
    const scale = fitScale(358, 612, false)
    expect(scale).toBe(0.58)
    expect(612 * scale).toBeLessThanOrEqual(358)
  })

  it('原文と訳文を並べる場合は、2 ページと間隔が収まる倍率を返す', () => {
    const scale = fitScale(1400, 612, true)
    expect(scale).toBe(1.13)
    expect(612 * scale * 2 + 16).toBeLessThanOrEqual(1400)
  })

  it('倍率は、下限と上限の間に収める', () => {
    expect(fitScale(50, 612, false)).toBe(0.25)
    expect(fitScale(5000, 612, false)).toBe(3)
  })

  it('幅がまだ分からない場合は、1 を返す', () => {
    expect(fitScale(0, 612, false)).toBe(1)
    expect(fitScale(358, 0, false)).toBe(1)
  })
})

describe('resolveScale と initialScaleSetting', () => {
  it('決まった倍率は、そのまま使う', () => {
    expect(resolveScale(1.5, 358, 612, false)).toBe(1.5)
    expect(resolveScale('fit', 358, 612, false)).toBe(0.58)
  })

  it('狭い画面では「幅に合わせる」、広い画面では 150% を、はじめの設定にする', () => {
    expect(initialScaleSetting(390)).toBe('fit')
    expect(initialScaleSetting(1440)).toBe(1.5)
  })
})

describe('cappedOutputScale', () => {
  it('画素数が上限に収まる場合は、そのまま返す', () => {
    // 幅に合わせた表示(0.58 倍)を、解像度 3 倍の画面に描く場合。
    expect(cappedOutputScale(612, 792, 0.58, 3)).toBe(3)
  })

  it('画素数が上限を超える場合は、上限に収まるように下げる', () => {
    // 200% の表示を、解像度 3 倍の画面に描くと、約 1,745 万画素になる。
    const outputScale = cappedOutputScale(612, 792, 2, 3)
    expect(outputScale).toBeLessThan(3)
    expect(612 * 792 * (2 * outputScale) ** 2).toBeCloseTo(MAX_CANVAS_PIXELS, -2)
  })
})
