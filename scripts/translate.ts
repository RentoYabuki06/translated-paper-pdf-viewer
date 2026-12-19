/**
 * PDF を、ブラウザを手で操作せずに、ターミナルだけで日本語に訳して PDF に保存する。
 *
 * 中身は、Vite の開発サーバーを起動し、ヘッドレスの Chrome でこのアプリを開いて、
 * 画面の操作(PDF を開く、翻訳する、PDF として保存する)を自動で行うもの。
 * 翻訳の処理は、ブラウザ版と同じコードなので、訳文と見た目も同じになる。
 *
 * 使い方:
 *   npm run translate -- 論文.pdf                       論文_ja.pdf を、元の PDF と同じ場所に保存する
 *   npm run translate -- 論文.pdf --side-by-side        原文と訳文を並べた 論文_en-ja.pdf を保存する
 *   npm run translate -- 論文.pdf --model plamo-3-translate-8b --out ~/Downloads
 *   npm run translate -- 論文.pdf --backend llama-server --llama-url http://127.0.0.1:8081
 *
 * 前提: Ollama(または llama-server)が動いていること。Google Chrome が入っていること。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    model: { type: 'string', default: 'plamo-3-translate-2b' },
    backend: { type: 'string', default: 'ollama' },
    'ollama-url': { type: 'string', default: 'http://127.0.0.1:11434' },
    'llama-url': { type: 'string', default: 'http://127.0.0.1:8080' },
    parallel: { type: 'string', default: '1' },
    'side-by-side': { type: 'boolean', default: false },
    port: { type: 'string', default: '5199' },
    'chrome-path': { type: 'string' },
    headed: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
})

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

if (values.help || positionals.length !== 1) {
  console.error('使い方: npm run translate -- <PDF のパス> [--out <保存先のフォルダー>] [--model <Ollama のモデルの名前>] [--side-by-side]')
  process.exit(values.help ? 0 : 1)
}

const input = resolve(positionals[0]!)
if (!existsSync(input) || !statSync(input).isFile()) fail(`PDF が見つかりません: ${input}`)
if (values.backend !== 'ollama' && values.backend !== 'llama-server') fail('--backend は ollama か llama-server のどちらかです')

const outDir = resolve(values.out ?? dirname(input))
mkdirSync(outDir, { recursive: true })
const sideBySide = values['side-by-side']
const outPath = join(outDir, `${basename(input, extname(input))}${sideBySide ? '_en-ja' : '_ja'}.pdf`)
const port = Number(values.port)
const baseUrl = `http://127.0.0.1:${port}/`

/** 翻訳の依頼先に、先に接続できるか確かめる。ブラウザを起動する前に、早く失敗するため。 */
async function checkBackend(): Promise<void> {
  const url = values.backend === 'ollama' ? `${values['ollama-url']}/api/tags` : `${values['llama-url']}/v1/models`
  let body: unknown
  try {
    body = await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json()
  } catch {
    fail(`翻訳の依頼先に接続できません: ${url}\n${values.backend === 'ollama' ? 'ollama serve' : 'npm run model'} が動いているか確かめてください`)
  }
  if (values.backend === 'ollama') {
    const names = ((body as { models?: { name: string }[] }).models ?? []).map((m) => m.name)
    if (!names.some((n) => n === values.model || n === `${values.model}:latest`)) {
      fail(`Ollama にモデル ${values.model} がありません。ollama list の表示: ${names.join(', ') || '(なし)'}`)
    }
  }
}

let vite: ChildProcess | null = null

/** 自分が起動した Vite だけを止める。 */
function stopVite(): void {
  if (vite && vite.exitCode === null) vite.kill('SIGTERM')
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopVite()
    process.exit(130)
  })
}

async function startVite(): Promise<void> {
  vite = spawn(join(root, 'node_modules/.bin/vite'), ['--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  vite.stdout?.on('data', (chunk) => (log += chunk))
  vite.stderr?.on('data', (chunk) => (log += chunk))
  for (let i = 0; i < 60; i++) {
    if (vite.exitCode !== null) fail(`Vite を起動できませんでした(ポート ${port} が使用中かもしれません。--port で変えられます)\n${log}`)
    try {
      if ((await fetch(baseUrl)).ok) return
    } catch {
      // まだ起動中。
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  fail(`Vite が 30 秒以内に起動しませんでした\n${log}`)
}

function findChrome(): string | undefined {
  if (values['chrome-path']) return values['chrome-path']
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ]
  return candidates.find((path) => path && existsSync(path))
}

function elapsed(since: number): string {
  const seconds = Math.round((Date.now() - since) / 1000)
  return `${Math.floor(seconds / 60)}分${String(seconds % 60).padStart(2, '0')}秒`
}

async function main(): Promise<void> {
  await checkBackend()
  const executablePath = findChrome()
  if (!executablePath) fail('Google Chrome が見つかりません。--chrome-path か環境変数 CHROME_PATH で指定してください')

  console.log(`Vite を起動します(${baseUrl})`)
  await startVite()

  const browser = await chromium.launch({ executablePath, headless: !values.headed })
  try {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1400, height: 900 } })
    const settings = {
      kind: values.backend,
      llamaServerUrl: values['llama-url'],
      ollamaUrl: values['ollama-url'],
      ollamaModel: values.model,
      ollamaParallel: Number(values.parallel),
    }
    await context.addInitScript((value) => localStorage.setItem('translatorSettings', JSON.stringify(value)), settings)
    const page = await context.newPage()
    page.on('pageerror', (error) => console.error(`[ブラウザのエラー] ${error.message}`))
    if (process.env.TRANSLATE_DEBUG) {
      page.on('console', (message) => console.error(`[console.${message.type()}] ${message.text()}`))
      page.on('requestfailed', (request) => console.error(`[通信の失敗] ${request.url()} ${request.failure()?.errorText}`))
      page.on('response', (response) => {
        if (response.status() >= 400) console.error(`[HTTP ${response.status()}] ${response.url()}`)
      })
    }
    await page.goto(baseUrl)

    console.log(`PDF を開きます: ${input}`)
    await page.locator('input[type=file]').setInputFiles(input)

    // 翻訳は、PDF を開いて、レイアウトの検出が進むと、自動で始まる。
    const status = page.locator('.pdf-viewer .toolbar-status[role=status]')
    const started = Date.now()
    let last = ''
    let stableSince: number | null = null
    for (;;) {      const text = ((await status.first().textContent({ timeout: 1000 }).catch(() => null)) ?? '').trim()
      if (text && text !== last) {
        console.log(`[${elapsed(started)}] ${text}`)
        last = text
      }
      // 「終わりました」は、翻訳を始める前(0 / 0 段落)や、ページの準備の合間にも出うる。
      // 段落が 1 つ以上あり、同じ表示が 15 秒続いたら、終わったとみなす。
      const finished = /翻訳が終わりました: (\d+) \/ (\d+) 段落/.exec(text)
      if (finished && Number(finished[2]) > 0) {
        stableSince ??= Date.now()
        if (Date.now() - stableSince > 15_000) {
          if (/失敗/.test(text)) console.warn('注意: 訳せなかった段落があります')
          break
        }
      } else {
        stableSince = null
      }
      if (/中止しました/.test(text)) fail(`翻訳が中止されました: ${text}`)
      if (Date.now() - started > 3 * 60 * 60 * 1000) fail('3 時間待っても翻訳が終わりませんでした')
      await page.waitForTimeout(2000)
    }

    if (sideBySide) await page.getByLabel('原文を左に並べる').check()

    console.log('PDF として保存します(ページを画像にするため、時間がかかります)')
    const downloading = page.waitForEvent('download', { timeout: 10 * 60 * 1000 })
    await page.getByRole('button', { name: /PDF として保存|PDF のファイルにして保存/ }).first().click()
    const download = await downloading
    await download.saveAs(outPath)
    console.log(`保存しました: ${outPath}`)
  } finally {
    await browser.close()
  }
}

try {
  await main()
} finally {
  stopVite()
}
