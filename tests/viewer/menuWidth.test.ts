import { describe, expect, it } from 'vitest'
import { clampMenuWidth, DEFAULT_MENU_WIDTH, MAX_MENU_WIDTH, maxMenuWidth, MIN_MENU_WIDTH } from '../../src/viewer/menuWidth.ts'

describe('clampMenuWidth', () => {
  it('下限と上限の間に収める', () => {
    expect(clampMenuWidth(100, 1600)).toBe(MIN_MENU_WIDTH)
    expect(clampMenuWidth(400.4, 1600)).toBe(400)
    expect(clampMenuWidth(5000, 1600)).toBe(MAX_MENU_WIDTH)
  })

  it('上限は、画面の幅の 85% を超えない', () => {
    expect(maxMenuWidth(600)).toBe(510)
    expect(clampMenuWidth(700, 600)).toBe(510)
  })

  it('狭い画面でも、上限は下限を下回らない', () => {
    expect(maxMenuWidth(200)).toBe(MIN_MENU_WIDTH)
  })

  it('数として読めない値は、はじめの横幅にする', () => {
    expect(clampMenuWidth(Number.NaN, 1600)).toBe(DEFAULT_MENU_WIDTH)
  })
})
