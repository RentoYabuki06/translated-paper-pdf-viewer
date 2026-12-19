import { describe, expect, it } from 'vitest'
import { chooseConfig, configKey, configLadder, describeConfig, isAppleMobile } from '../../src/layout/attempts.ts'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0.0.0 Mobile/15E148 Safari/604.1'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

describe('isAppleMobile', () => {
  it('iPhone を見分ける', () => {
    expect(isAppleMobile(IPHONE, 5)).toBe(true)
  })

  it('Mac と名乗る iPad は、タッチの有無で見分ける', () => {
    expect(isAppleMobile(MAC, 5)).toBe(true)
    expect(isAppleMobile(MAC, 0)).toBe(false)
  })
})

describe('configLadder', () => {
  it('パソコンでは、これまでどおりの動かし方を先頭にし、軽い動かし方を後ろに並べる', () => {
    expect(configLadder('webgpu', false).map(configKey)).toEqual(['webgpu:auto', 'webgpu:1', 'wasm:1'])
  })

  it('iPhone では、はじめから 1 スレッドにする', () => {
    expect(configLadder('webgpu', true).map(configKey)).toEqual(['webgpu:1', 'wasm:1'])
  })

  it('同じ動かし方は、1 回だけ並べる', () => {
    expect(configLadder('wasm', true).map(configKey)).toEqual(['wasm:1'])
    expect(configLadder('wasm', false).map(configKey)).toEqual(['wasm:auto', 'wasm:1'])
  })
})

describe('chooseConfig', () => {
  const ladder = configLadder('webgpu', true)

  it('ページが閉じた記録が無ければ、先頭の候補を選ぶ', () => {
    expect(chooseConfig(ladder, [])).toEqual({ backend: 'webgpu', threads: 1 })
  })

  it('ページが閉じた動かし方は避ける', () => {
    expect(chooseConfig(ladder, ['webgpu:1'])).toEqual({ backend: 'wasm', threads: 1 })
  })

  it('すべての候補でページが閉じた場合は、null を返す', () => {
    expect(chooseConfig(ladder, ['webgpu:1', 'wasm:1'])).toBeNull()
  })
})

describe('describeConfig', () => {
  it('画面に出す文字列にする', () => {
    expect(describeConfig({ backend: 'webgpu', threads: null })).toBe('WebGPU')
    expect(describeConfig({ backend: 'wasm', threads: 1 })).toBe('WebAssembly、1 スレッド')
  })
})
