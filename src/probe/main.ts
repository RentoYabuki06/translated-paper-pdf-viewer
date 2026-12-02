/**
 * ブラウザの中での翻訳の試験ページ(probe.html)。
 *
 * モデルを読み込み、npm run probe:speed と同じ作り方の段落を訳させて、読み込みの時間と生成の速度を出す。
 * llama-server の URL を入れると、同じ依頼を llama-server にも送り、訳文が一字一句同じかどうかを数える。
 */

import { MATH_SENTENCES } from '../../scripts/data/mathSentences.ts'
import { buildParagraphs } from '../../scripts/lib/paragraphs.ts'
import { mapWithConcurrency } from '../lib/pool.ts'
import type { TranslateRequest, TranslateResult } from '../translate/backend.ts'
import { BrowserBackend } from '../translate/browser.ts'
import { ensureEngine, getEngineState, subscribeEngine, unloadEngine } from '../translate/browserEngine.ts'
import type { BrowserDevice, EngineConfig } from '../translate/browserEngine.ts'
import { LlamaServerBackend } from '../translate/llamaServer.ts'
import { isModelSize } from '../translate/models.ts'

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id)
  if (!found) throw new Error(`#${id} がありません`)
  return found as T
}

const statusBox = element<HTMLPreElement>('status')
const resultBox = element<HTMLPreElement>('result')
const runButton = element<HTMLButtonElement>('run')

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

function showEnvironment(): void {
  const memory = (navigator as { deviceMemory?: number }).deviceMemory
  const rows: [string, string][] = [
    ['ブラウザ', navigator.userAgent],
    ['複数スレッド(crossOriginIsolated)', String(globalThis.crossOriginIsolated)],
    ['WebGPU(navigator.gpu)', String('gpu' in navigator)],
    ['CPU の数(hardwareConcurrency)', String(navigator.hardwareConcurrency)],
    ['メモリ(deviceMemory、GB)', memory === undefined ? '不明' : String(memory)],
  ]
  element('environment').innerHTML = rows.map(([name, value]) => `<tr><th>${name}</th><td>${value}</td></tr>`).join('')
}

function describeEngine(): string {
  const state = getEngineState()
  switch (state.phase) {
    case 'idle':
      return 'モデルは読み込まれていません。'
    case 'downloading':
      return state.total > 0
        ? `モデルのファイルを取得しています: ${megabytes(state.loaded)} / ${megabytes(state.total)}`
        : 'モデルのファイルを取得しています。'
    case 'loading':
      return 'モデルを読み込んでいます。'
    case 'ready':
      return `読み込みました: ${state.info.modelId}、${state.info.webgpu ? 'WebGPU' : 'CPU'}、${state.info.threads} スレッド、${(state.info.loadMs / 1000).toFixed(1)} 秒`
    case 'error':
      return `読み込みに失敗しました: ${state.message}`
  }
}

async function run(): Promise<void> {
  const size = element<HTMLSelectElement>('size').value
  if (!isModelSize(size)) throw new Error(`モデルの大きさが正しくありません: ${size}`)
  const config: EngineConfig = {
    size,
    device: element<HTMLSelectElement>('device').value as BrowserDevice,
    parallel: Number(element<HTMLSelectElement>('parallel').value),
  }
  const count = Number(element<HTMLSelectElement>('count').value)
  const referenceUrl = element<HTMLInputElement>('reference').value.trim()

  const requests: TranslateRequest[] = buildParagraphs(MATH_SENTENCES, count, 5).map((source) => ({
    source,
    sourceLang: 'en',
    targetLang: 'ja',
    maxTokens: 1024,
  }))
  const backend = new BrowserBackend(config)

  resultBox.textContent = ''
  // 読み込みを先に済ませて、生成の速度に読み込みの時間が入らないようにする。
  await ensureEngine(config)
  let done = 0
  const started = performance.now()
  const results = await mapWithConcurrency(requests, config.parallel, async (request) => {
    const result = await backend.translate(request)
    done += 1
    resultBox.textContent = `${done} / ${requests.length} 段落を訳しました。`
    return result
  })
  const finished = performance.now()

  const outputTokens = results.reduce((total, result) => total + (result.outputTokens ?? 0), 0)
  const seconds = (finished - started) / 1000

  let reference: TranslateResult[] | null = null
  if (referenceUrl) {
    const server = new LlamaServerBackend({ baseUrl: referenceUrl })
    reference = await mapWithConcurrency(requests, 4, (request) => server.translate(request))
  }
  const same = reference ? results.filter((result, index) => result.text === reference[index]?.text).length : null

  const lines = [
    describeEngine(),
    `段落: ${requests.length} 件、同時に処理する数: ${config.parallel}`,
    `生成したトークン: ${outputTokens}、時間: ${seconds.toFixed(1)} 秒、全体の速度: ${(outputTokens / seconds).toFixed(1)} トークン毎秒`,
    `途中で切れた訳文: ${results.filter((result) => result.stopReason !== 'eos').length} 件`,
    ...(same === null ? [] : [`llama-server と一字一句同じ訳文: ${same} / ${requests.length} 件`]),
    '',
    ...results.flatMap((result, index) => [
      `[${index + 1}] ${requests[index]?.source}`,
      `→ ${result.text}`,
      ...(reference && reference[index]?.text !== result.text ? [`(llama-server) ${reference[index]?.text}`] : []),
      '',
    ]),
  ]
  resultBox.textContent = lines.join('\n')
}

showEnvironment()
subscribeEngine(() => {
  statusBox.textContent = describeEngine()
})
runButton.addEventListener('click', () => {
  runButton.disabled = true
  run()
    .catch((error: unknown) => {
      resultBox.textContent = `失敗しました: ${error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)}`
    })
    .finally(() => {
      runButton.disabled = false
    })
})
element('unload').addEventListener('click', () => void unloadEngine())
