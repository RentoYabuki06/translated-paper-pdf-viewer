import { cpSync, createReadStream, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import type { Connect, Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const root = dirname(fileURLToPath(import.meta.url))
const pdfjsRoot = join(root, 'node_modules/pdfjs-dist')

const ortRoot = join(root, 'node_modules/onnxruntime-web/dist')

/**
 * Cloudflare Pages に置くためのビルドかどうか(npm run build:cloudflare)。
 *
 * Pages は、1 ファイルが 25 MiB までである。ONNX Runtime Web の WebAssembly の本体(約 29 MB)は置けないので、
 * このビルドでは、同じ版のファイルを jsDelivr(npm のパッケージを配る CDN)から読む。
 */
const forCloudflare = process.env.DEPLOY_TARGET === 'cloudflare'
const CLOUDFLARE_MAX_FILE_BYTES = 25 * 1024 * 1024
const ortVersion = (JSON.parse(readFileSync(join(root, 'node_modules/onnxruntime-web/package.json'), 'utf8')) as { version: string })
  .version
/** ONNX Runtime Web のファイルを読む先。null の場合は、このアプリと同じ配信元の /ort/ から読む。 */
const ortWasmBase = forCloudflare ? `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ortVersion}/dist/` : null

/**
 * ライブラリが実行時に読むファイルの置き場所。
 * URL の先頭(base)は、src/pdf/pdfjs.ts と src/layout/ortWeb.worker.ts の指定と合わせる。
 */
interface AssetMount {
  /** URL の先頭。 */
  base: string
  /** 複製元のディレクトリ。 */
  source: string
  /** 配ってよいファイルかどうか。引数は、複製元からの相対パス。 */
  allows: (relative: string) => boolean
}

const PDFJS_ASSET_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs']

const ASSET_MOUNTS: AssetMount[] = [
  // PDF.js: 文字コードの対応表、標準フォント、画像の復号器など。
  { base: '/pdfjs/', source: pdfjsRoot, allows: (relative) => PDFJS_ASSET_DIRS.some((dir) => relative.startsWith(`${dir}/`)) },
  // ONNX Runtime Web: WebAssembly の本体と、その読み込み用のスクリプト。
  { base: '/ort/', source: ortRoot, allows: (relative) => /^ort-wasm[\w.-]*\.(wasm|mjs)$/.test(relative) },
]

const CONTENT_TYPES: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.mjs': 'text/javascript',
}

/**
 * ASSET_MOUNTS のファイルを配る。開発時は node_modules から直接返し、ビルド時は dist/ へ複製する。
 */
function libraryAssets(): Plugin {
  let outDir = join(root, 'dist')
  /** ビルドの最中かどうか。テスト(vitest)もこの設定を読むが、そのときは、ビルドの出力に手を入れない。 */
  let building = false
  return {
    name: 'library-assets',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
      building = config.command === 'build' && !process.env.VITEST
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = decodeURIComponent((request.url ?? '').split('?')[0] ?? '')
        const mount = ASSET_MOUNTS.find((candidate) => path.startsWith(candidate.base))
        if (!mount) return next()
        const relative = normalize(path.slice(mount.base.length))
        const file = join(mount.source, relative)
        if (!mount.allows(relative) || !existsSync(file) || !statSync(file).isFile()) return next()
        const type = CONTENT_TYPES[extname(file)]
        if (type) response.setHeader('Content-Type', type)
        createReadStream(file).pipe(response)
      })
    },
    closeBundle() {
      if (!building) return
      for (const mount of ASSET_MOUNTS) {
        if (forCloudflare && mount.base === '/ort/') continue
        cpSync(mount.source, join(outDir, mount.base), {
          recursive: true,
          filter: (source) => {
            if (statSync(source).isDirectory()) {
              const relative = source.slice(mount.source.length + 1)
              return relative === '' || PDFJS_ASSET_DIRS.includes(relative)
            }
            return mount.allows(source.slice(mount.source.length + 1))
          },
        })
      }
      if (forCloudflare) finishCloudflareBuild(outDir)
    },
  }
}

function listFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? listFiles(path) : [path]
  })
}

/**
 * Cloudflare Pages 向けに、ビルドの出力を整える。
 * - 応答ヘッダーを指定するファイル(_headers)を書く。
 * - バンドラーが複製した ONNX Runtime Web の WebAssembly を消す。実行時には CDN から読むので、使わない。
 * - それでも上限を超えるファイルが残っていたら、ビルドを失敗させる。置けないファイルを、公開の前に見つけるためである。
 */
function finishCloudflareBuild(outDir: string): void {
  const headers = {
    ...ISOLATION_HEADERS,
    // Hugging Face は、参照元(Referer)が *.workers.dev のリクエストを、HTTP 404 で拒む(2026-12-02 に確認)。
    // 参照元を送らないようにして、モデルのファイルを取得できるようにする。
    'Referrer-Policy': 'no-referrer',
  }
  const headerLines = Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`)
  writeFileSync(join(outDir, '_headers'), ['/*', ...headerLines, ''].join('\n'))
  // 端末の間の共有の合言葉(npm run sync:setup が .env.development.local に書く)が、公開するファイルに入っていないことを確かめる。
  // 合言葉は、開発用のサーバーだけが読む。ここで見つかった場合は、設定の誤りなので、公開の前に止める。
  const secretFile = join(root, '.env.development.local')
  const secret = existsSync(secretFile) ? /^VITE_SYNC_TOKEN=(.+)$/m.exec(readFileSync(secretFile, 'utf8'))?.[1]?.trim() : undefined
  for (const file of listFiles(outDir)) {
    if (secret && /\.(js|mjs|html|css|json|map)$/.test(file) && readFileSync(file, 'utf8').includes(secret)) {
      throw new Error(`公開するファイルに、共有の合言葉が入っています: ${file}`)
    }
    if (/\/ort-wasm[\w.-]*\.wasm$/.test(file)) rmSync(file)
    else if (statSync(file).size > CLOUDFLARE_MAX_FILE_BYTES) {
      throw new Error(`Cloudflare Pages に置けない大きさのファイルがあります(25 MiB まで): ${file}`)
    }
  }
}

/**
 * WebAssembly を複数のスレッドで動かすために必要な応答ヘッダー。
 * この 2 つが無いと、ブラウザは SharedArrayBuffer を使わせず、レイアウト検出が 1 スレッドで動く。
 * credentialless は、arXiv や Hugging Face からの取得(認証情報なし)を妨げない。
 *
 * Cloudflare Pages 向けのビルドでは、require-corp にする。iPhone のブラウザ(WebKit)が credentialless に
 * 対応していないためである。このアプリが外部から取得するもの(arXiv、Hugging Face、jsDelivr)は、どれも
 * 別の配信元からの読み取りを許す応答ヘッダーを返すので、require-corp でも取得できる。
 */
const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': forCloudflare ? 'require-corp' : 'credentialless',
}

/**
 * すべての応答に ISOLATION_HEADERS を付ける。
 *
 * Vite の server.headers の指定では、「変更なし」(HTTP 304)の応答にヘッダーが付かない。
 * その場合、ブラウザはヘッダーの無い古い保存分を使い続け、ワーカーのスクリプトの読み込みを拒む。
 * 実際に、PDF.js のワーカーが起動しなくなった。そのため、304 を含むすべての応答に付ける。
 */
function isolationHeaders(): Plugin {
  const middleware: Connect.NextHandleFunction = (_request, response, next) => {
    for (const [name, value] of Object.entries(ISOLATION_HEADERS)) response.setHeader(name, value)
    next()
  }
  return {
    name: 'isolation-headers',
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}

export default defineConfig({
  plugins: [react(), isolationHeaders(), libraryAssets()],
  worker: { format: 'es' },
  define: { __ORT_WASM_BASE__: JSON.stringify(ortWasmBase) },
  build: {
    rollupOptions: {
      // probe.html は、ブラウザの中での翻訳を、端末ごとに確かめる試験ページ。
      input: { main: join(root, 'index.html'), probe: join(root, 'probe.html') },
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
})
