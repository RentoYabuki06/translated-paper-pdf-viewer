/**
 * このブラウザの中で動かすモデルの設定と、読み込みの状態を出す。翻訳サーバーの設定の画面(ServerPanel.tsx)の一部。
 */

import { useSyncExternalStore } from 'react'
import { ensureEngine, getEngineState, subscribeEngine, unloadEngine } from '../translate/browserEngine.ts'
import type { BrowserDevice, EngineState } from '../translate/browserEngine.ts'
import { BROWSER_MODEL_FILE_SIZES, BROWSER_MODEL_SIZES, browserEngineConfig, MAX_BROWSER_PARALLEL } from '../translate/settings.ts'
import type { BrowserModelSize } from '../translate/settings.ts'
import { formatBytes } from './history.ts'
import { useTranslator } from './translatorContext.ts'

export function useEngineState(): EngineState {
  return useSyncExternalStore(subscribeEngine, getEngineState)
}

/** 読み込みの状態を、短い文字列にする。 */
export function describeEngineState(state: EngineState): string {
  switch (state.phase) {
    case 'idle':
      return 'モデルは、まだ読み込んでいません'
    case 'downloading':
      return state.total > 0
        ? `モデルを取得しています(${formatBytes(state.loaded)} / ${formatBytes(state.total)})`
        : 'モデルを取得しています'
    case 'loading':
      return 'モデルを読み込んでいます'
    case 'ready':
      return `読み込み済み(${state.info.webgpu ? 'WebGPU' : `CPU、${state.info.threads} スレッド`})`
    case 'error':
      return `モデルを読み込めませんでした: ${state.message}`
  }
}

export function BrowserEnginePanel() {
  const { settings, updateSettings } = useTranslator()
  const state = useEngineState()
  const busy = state.phase === 'downloading' || state.phase === 'loading'

  return (
    <section className="panel">
      <label htmlFor="browser-size">モデルの大きさ</label>
      <select
        id="browser-size"
        value={settings.browserSize}
        onChange={(event) => updateSettings({ browserSize: event.target.value as BrowserModelSize })}
      >
        {BROWSER_MODEL_SIZES.map((size) => (
          <option key={size} value={size}>
            {size}(ファイル {BROWSER_MODEL_FILE_SIZES[size]})
          </option>
        ))}
      </select>
      <label htmlFor="browser-device">計算に使う装置</label>
      <select
        id="browser-device"
        value={settings.browserDevice}
        onChange={(event) => updateSettings({ browserDevice: event.target.value as BrowserDevice })}
      >
        <option value="auto">WebGPU(使えなければ CPU)</option>
        <option value="cpu">CPU</option>
      </select>
      <label htmlFor="browser-parallel">同時に処理する数</label>
      <select
        id="browser-parallel"
        value={settings.browserParallel}
        onChange={(event) => updateSettings({ browserParallel: Number(event.target.value) })}
      >
        {Array.from({ length: MAX_BROWSER_PARALLEL }, (_, index) => index + 1).map((count) => (
          <option key={count} value={count}>
            {count}
          </option>
        ))}
      </select>
      <p className="status">
        モデルのファイルは、初回に Hugging Face
        から取得し、このブラウザに保存します。2 回目以降は取得しません。同時に処理する数を増やすと速くなりますが、使うメモリも増えます。スマホでは、まず
        1 で試してください。
      </p>
      <div className="row">
        <button type="button" onClick={() => void ensureEngine(browserEngineConfig(settings)).catch(() => undefined)} disabled={busy}>
          モデルを読み込む
        </button>
        <button type="button" onClick={() => void unloadEngine()} disabled={state.phase === 'idle' || busy}>
          モデルを捨てる
        </button>
      </div>
      <p className={state.phase === 'error' ? 'error' : 'status'} role="status">
        {describeEngineState(state)}
      </p>
      {state.phase === 'downloading' && state.total > 0 && <progress value={state.loaded} max={state.total} />}
    </section>
  )
}
