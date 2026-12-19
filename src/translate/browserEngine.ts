/**
 * ブラウザの中で PLaMo 3 Translate を動かす仕組み。llama.cpp を WebAssembly にしたライブラリ wllama を使う。
 *
 * モデルは 1 つだけ読み込む。読み込みの状態は、画面の部品が購読できる(subscribeEngine)。
 * 読み込み時の指定は、npm run model が llama-server に付ける指定(scripts/lib/llamaArgs.ts)に合わせている。
 *
 * モデルのファイルは、初回に Hugging Face から取得し、ブラウザの保存領域(OPFS)に置く。2 回目以降は取得しない。
 */

import { gguf } from '@huggingface/gguf'
import { LoggerWithoutDebug, Wllama } from '@wllama/wllama'
import wasmUrl from '@wllama/wllama/esm/wasm/wllama.wasm?url'
import compatWasmUrl from '@wllama/wllama-compat/wasm/wllama.wasm?url'
import { DEFAULT_QUANT, ggufFileUrl, modelAlias } from './models.ts'
import type { ModelSize } from './models.ts'
import { yarnRangeBetas } from './yarn.ts'
import type { YarnBetas } from './yarn.ts'

/** 1 回の依頼で使う入出力の上限(トークン数)。scripts/lib/llamaArgs.ts の TOKENS_PER_REQUEST と同じ値。 */
export const BROWSER_TOKENS_PER_REQUEST = 2048

/** 計算に使う装置。auto は、WebGPU が使えれば GPU、使えなければ CPU。 */
export type BrowserDevice = 'auto' | 'cpu'

export interface EngineConfig {
  size: ModelSize
  /** 同時に処理する依頼の数。 */
  parallel: number
  device: BrowserDevice
}

/** 読み込んだモデルの情報。 */
export interface EngineInfo {
  config: EngineConfig
  /** モデルの名前。npm run model が付ける別名と同じ形にして、保存した訳文を共有する。 */
  modelId: string
  /** WebGPU を使っているかどうか。 */
  webgpu: boolean
  /** CPU の計算に使うスレッドの数。 */
  threads: number
  /** 読み込みにかかった時間(ミリ秒)。モデルのファイルの取得を含む。 */
  loadMs: number
}

export type EngineState =
  | { phase: 'idle' }
  /** モデルのファイルを取得している。保存済みのファイルを読んでいる間も、この状態になる。 */
  | { phase: 'downloading'; config: EngineConfig; loaded: number; total: number }
  /** 取得したファイルを、モデルとして読み込んでいる。 */
  | { phase: 'loading'; config: EngineConfig }
  | { phase: 'ready'; info: EngineInfo }
  | { phase: 'error'; config: EngineConfig; message: string }

export function engineModelId(config: Pick<EngineConfig, 'size'>): string {
  return modelAlias(config.size, DEFAULT_QUANT)
}

function sameConfig(a: EngineConfig, b: EngineConfig): boolean {
  return a.size === b.size && a.parallel === b.parallel && a.device === b.device
}

let state: EngineState = { phase: 'idle' }
const listeners = new Set<() => void>()
let wllama: Wllama | null = null
/** 進行中、または終わった読み込み。同じ設定の読み込みを、重ねて始めないために持つ。 */
let pending: { config: EngineConfig; promise: Promise<Wllama> } | null = null

function setState(next: EngineState): void {
  state = next
  for (const listener of listeners) listener()
}

export function getEngineState(): EngineState {
  return state
}

export function subscribeEngine(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const CACHED_STORAGE_PREFIX = 'browserModelCached:'

/**
 * このブラウザで、そのモデルを読み込んだことがあるかどうか。あれば、モデルのファイルは、ブラウザに保存されている。
 * 無い場合、読み込みには、ファイルの取得(0.57 GB 以上)が要る。利用者に断らずに取得を始めないために使う。
 */
export function isEngineModelCached(config: Pick<EngineConfig, 'size'>): boolean {
  try {
    return localStorage.getItem(`${CACHED_STORAGE_PREFIX}${engineModelId(config)}`) === '1'
  } catch {
    return false
  }
}

const YARN_STORAGE_PREFIX = 'yarnBetas:'

/**
 * 位置符号化の補正値を求める。GGUF の先頭部分だけを Hugging Face から読む。
 * 求めた値は localStorage に覚えておき、2 回目以降は通信しない。補正が不要なモデルでは null。
 */
async function loadYarnBetas(modelId: string, url: string): Promise<YarnBetas | null> {
  const key = `${YARN_STORAGE_PREFIX}${modelId}`
  try {
    const stored = localStorage.getItem(key)
    if (stored) return JSON.parse(stored) as YarnBetas | null
  } catch {
    // 読めない場合は、取得し直す。
  }
  const { metadata } = await gguf(url)
  const betas = yarnRangeBetas(metadata)
  try {
    localStorage.setItem(key, JSON.stringify(betas))
  } catch {
    // 保存できない場合は、次回も取得する。
  }
  return betas
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function load(config: EngineConfig): Promise<Wllama> {
  const started = performance.now()
  if (wllama) {
    await wllama.exit().catch(() => undefined)
    wllama = null
  }
  const modelId = engineModelId(config)
  const url = ggufFileUrl(config.size, DEFAULT_QUANT)
  setState({ phase: 'downloading', config, loaded: 0, total: 0 })

  const betas = await loadYarnBetas(modelId, url)
  const instance = new Wllama({ default: wasmUrl }, { logger: LoggerWithoutDebug, allowOffline: true })
  // JSPI の無いブラウザ(Safari と、iPhone の Chrome)は、互換用の実行形式で動かす。CDN ではなく、自分の配信元から読む。
  instance.setCompat({ wasm: compatWasmUrl })

  await instance.loadModelFromUrl(url, {
    n_ctx: BROWSER_TOKENS_PER_REQUEST * config.parallel,
    n_parallel: config.parallel,
    // 文脈があふれたときに先頭を捨てて続行する動作を止める。訳文が黙って壊れるのを防ぐ。
    ctx_shift: false,
    // GGUF に埋め込まれた書式は、訳先の言語が無いとエラーになる。依頼は PFML3 の文字列をそのまま送るので、組み込みの書式に差し替える。
    chat_template: 'chatml',
    ...(config.device === 'cpu' ? { n_gpu_layers: 0 } : {}),
    ...(betas ? { yarn_beta_fast: betas.betaFast, yarn_beta_slow: betas.betaSlow } : {}),
    progressCallback: ({ loaded, total }) => {
      setState(
        loaded >= total && total > 0
          ? { phase: 'loading', config }
          : { phase: 'downloading', config, loaded, total },
      )
    },
  })

  wllama = instance
  try {
    localStorage.setItem(`${CACHED_STORAGE_PREFIX}${modelId}`, '1')
  } catch {
    // 覚えられない場合は、次回も、取得の前に利用者に確かめる。
  }
  setState({
    phase: 'ready',
    info: {
      config,
      modelId,
      webgpu: config.device !== 'cpu' && instance.isSupportWebGPU(),
      threads: instance.getNumThreads(),
      loadMs: performance.now() - started,
    },
  })
  return instance
}

/**
 * 指定した設定でモデルを読み込み、使える状態の wllama を返す。
 * 同じ設定で読み込み済み、または読み込み中なら、それを使う。違う設定なら、前のモデルを捨てて読み込み直す。
 */
export function ensureEngine(config: EngineConfig): Promise<Wllama> {
  if (pending && sameConfig(pending.config, config)) return pending.promise
  const previous = pending?.promise.catch(() => undefined) ?? Promise.resolve()
  const promise = previous.then(() => load(config))
  const entry = { config, promise }
  pending = entry
  promise.catch((error: unknown) => {
    // 失敗した読み込みは覚えておかない。次の依頼で、読み込み直せるようにする。
    if (pending === entry) {
      pending = null
      setState({ phase: 'error', config, message: messageOf(error) })
    }
  })
  return promise
}

/** モデルを捨てて、メモリを空ける。 */
export async function unloadEngine(): Promise<void> {
  const current = pending
  pending = null
  await current?.promise.catch(() => undefined)
  if (wllama) {
    await wllama.exit().catch(() => undefined)
    wllama = null
  }
  if (!pending) setState({ phase: 'idle' })
}
