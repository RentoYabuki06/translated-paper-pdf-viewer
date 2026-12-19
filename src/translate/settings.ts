/**
 * 翻訳の依頼先の設定。どのソフト(llama-server か Ollama)に、どの URL で依頼するか、
 * または、このブラウザの中でモデルを動かすかを持つ。
 * 設定は、ブラウザの localStorage に保存する。
 */

import type { BackendInfo, TranslatorBackend } from './backend.ts'
import { BrowserBackend } from './browser.ts'
import type { BrowserDevice, EngineConfig } from './browserEngine.ts'
import { DEFAULT_LLAMA_SERVER_URL, LlamaServerBackend } from './llamaServer.ts'
import type { ModelSize } from './models.ts'
import { DEFAULT_OLLAMA_URL, OllamaBackend } from './ollama.ts'

/** browser は、翻訳サーバーを使わず、このブラウザの中でモデルを動かす。 */
export type BackendKind = 'llama-server' | 'ollama' | 'browser'

/**
 * ブラウザの中で動かせるモデルの大きさ。
 * 8b と 31b は、ファイルが大きく(5.28 GB と 19.53 GB)、スマホでは扱えないので、選べないようにしている。
 */
export const BROWSER_MODEL_SIZES = ['0.8b', '2b'] as const satisfies readonly ModelSize[]
export type BrowserModelSize = (typeof BROWSER_MODEL_SIZES)[number]

/** モデルのファイルの大きさ。README の「モデルの大きさと起動時の指定」の表と同じ値。 */
export const BROWSER_MODEL_FILE_SIZES: Record<BrowserModelSize, string> = { '0.8b': '0.57 GB', '2b': '1.81 GB' }

/** ブラウザの中で、同時に処理する依頼の数の上限。 */
export const MAX_BROWSER_PARALLEL = 4

export interface TranslatorSettings {
  /** 翻訳を依頼するソフト。 */
  kind: BackendKind
  llamaServerUrl: string
  ollamaUrl: string
  /** Ollama で使うモデルの名前(ollama list に出る名前)。 */
  ollamaModel: string
  /** Ollama に同時に依頼する数。Ollama の設定(OLLAMA_NUM_PARALLEL)に合わせる。 */
  ollamaParallel: number
  /** ブラウザの中で動かすモデルの大きさ。 */
  browserSize: BrowserModelSize
  /** ブラウザの中で、同時に処理する依頼の数。 */
  browserParallel: number
  /** ブラウザの中で、計算に使う装置。 */
  browserDevice: BrowserDevice
}

export const DEFAULT_SETTINGS: TranslatorSettings = {
  kind: 'llama-server',
  llamaServerUrl: DEFAULT_LLAMA_SERVER_URL,
  ollamaUrl: DEFAULT_OLLAMA_URL,
  ollamaModel: '',
  ollamaParallel: 1,
  browserSize: '0.8b',
  browserParallel: 1,
  browserDevice: 'auto',
}

/** Ollama に同時に依頼する数の上限。 */
export const MAX_OLLAMA_PARALLEL = 8

const STORAGE_KEY = 'translatorSettings'
/** 以前の版が、llama-server の URL だけを保存していたときの名前。 */
const LEGACY_URL_KEY = 'llamaServerUrl'

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback
}

/**
 * 保存されていた値を、設定の形に直す。欠けている項目や、正しくない値は、既定の値で補う。
 * legacyUrl には、以前の版が保存した llama-server の URL を渡す。設定が保存されていない場合に、これを使う。
 */
export function normalizeSettings(value: unknown, legacyUrl?: string | null): TranslatorSettings {
  const source = (value !== null && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const parallel = source.ollamaParallel
  const browserParallel = source.browserParallel
  return {
    kind: source.kind === 'ollama' || source.kind === 'browser' ? source.kind : DEFAULT_SETTINGS.kind,
    llamaServerUrl: stringOr(source.llamaServerUrl, stringOr(legacyUrl, DEFAULT_SETTINGS.llamaServerUrl)),
    ollamaUrl: stringOr(source.ollamaUrl, DEFAULT_SETTINGS.ollamaUrl),
    ollamaModel: typeof source.ollamaModel === 'string' ? source.ollamaModel.trim() : '',
    ollamaParallel:
      typeof parallel === 'number' && Number.isInteger(parallel) && parallel >= 1 && parallel <= MAX_OLLAMA_PARALLEL
        ? parallel
        : DEFAULT_SETTINGS.ollamaParallel,
    browserSize: (BROWSER_MODEL_SIZES as readonly unknown[]).includes(source.browserSize)
      ? (source.browserSize as BrowserModelSize)
      : DEFAULT_SETTINGS.browserSize,
    browserParallel:
      typeof browserParallel === 'number' &&
      Number.isInteger(browserParallel) &&
      browserParallel >= 1 &&
      browserParallel <= MAX_BROWSER_PARALLEL
        ? browserParallel
        : DEFAULT_SETTINGS.browserParallel,
    browserDevice: source.browserDevice === 'cpu' ? 'cpu' : 'auto',
  }
}

/** 自分のパソコンの上で開いているページかどうか。ホストの名前で見分ける。 */
export function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost')
}

/**
 * 設定が保存されていないときの、はじめの設定。
 * インターネット上に置いたページ(スマホから開く場合など)では、自分のパソコンの翻訳サーバーに届かないので、
 * このブラウザの中でモデルを動かす設定にする。
 */
export function initialSettings(hostname: string): TranslatorSettings {
  return { ...DEFAULT_SETTINGS, kind: isLocalHost(hostname) ? DEFAULT_SETTINGS.kind : 'browser' }
}

export function loadSettings(): TranslatorSettings {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    const legacyUrl = localStorage.getItem(LEGACY_URL_KEY)
    if (!stored && !legacyUrl) return initialSettings(location.hostname)
    return normalizeSettings(stored ? JSON.parse(stored) : null, legacyUrl)
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function saveSettings(settings: TranslatorSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // 保存できない場合(プライベートウィンドウなど)は、今回の設定だけを使う。
  }
}

/** ブラウザの中で動かすモデルの、読み込みの指定。 */
export function browserEngineConfig(settings: TranslatorSettings): EngineConfig {
  return { size: settings.browserSize, parallel: settings.browserParallel, device: settings.browserDevice }
}

/** 設定に合わせて、翻訳の依頼先を作る。 */
export function createBackend(settings: TranslatorSettings): TranslatorBackend {
  switch (settings.kind) {
    case 'ollama':
      return new OllamaBackend({ baseUrl: settings.ollamaUrl, model: settings.ollamaModel, parallel: settings.ollamaParallel })
    case 'browser':
      return new BrowserBackend(browserEngineConfig(settings))
    case 'llama-server':
      return new LlamaServerBackend({ baseUrl: settings.llamaServerUrl })
  }
}

/** 依頼先を、画面に出す短い文字列にする。 */
export function describeTarget(settings: TranslatorSettings): string {
  switch (settings.kind) {
    case 'ollama':
      return `Ollama(${settings.ollamaUrl})`
    case 'browser':
      return `このブラウザの中(${settings.browserSize})`
    case 'llama-server':
      return `llama-server(${settings.llamaServerUrl})`
  }
}

/**
 * npm run model が llama-server に付ける、モデルの別名の形(scripts/lib/llamaArgs.ts の modelAlias)。
 * 大きさと量子化の種類を含む。例: plamo-3-translate-2b-Q4_K_M
 */
const LAUNCHER_ALIAS = /^plamo-3-translate-[0-9.]+b-[A-Za-z0-9_]+$/
/** 以前の版の npm run model が付けていた別名。大きさと量子化の種類を含まない。 */
const LEGACY_LAUNCHER_ALIAS = 'plamo-3-translate'
/** 1 件の依頼に必要な、入出力の長さの目安(トークン数)。 */
const REQUIRED_CONTEXT = 2048

/**
 * 接続できた依頼先について、利用者に知らせておく注意を返す。問題が無ければ、空の配列を返す。
 */
export function connectionWarnings(kind: BackendKind, info: BackendInfo): string[] {
  const warnings: string[] = []
  if (!/plamo/i.test(info.modelId)) {
    warnings.push(
      `モデルの名前(${info.modelId})に「plamo」が含まれていません。PLaMo 3 Translate 以外のモデルでは、依頼の書式が合わず、正しく訳されません。`,
    )
  } else if (kind === 'llama-server' && info.modelId === LEGACY_LAUNCHER_ALIAS) {
    warnings.push(
      `モデルの別名(${info.modelId})に、モデルの大きさが入っていません。以前の版の npm run model で起動した llama-server です。このままでは、モデルの大きさを替えても、保存した訳文が区別されません。llama-server を起動し直してください。`,
    )
  } else if (kind === 'llama-server' && !LAUNCHER_ALIAS.test(info.modelId)) {
    warnings.push(
      `モデルの別名(${info.modelId})が、npm run model が付ける形(plamo-3-translate-2b-Q4_K_M など)ではありません。npm run model 以外の方法で起動した llama-server では、PLaMo 3 Translate に必要な起動時の指定が付いていない可能性があります。`,
    )
  }
  if (info.contextPerSlot !== null && info.contextPerSlot < REQUIRED_CONTEXT) {
    warnings.push(
      `1 件の依頼で使える長さが ${info.contextPerSlot} トークンです。${REQUIRED_CONTEXT} トークンより短いと、長い段落の訳文が途中で切れることがあります。`,
    )
  }
  return warnings
}
