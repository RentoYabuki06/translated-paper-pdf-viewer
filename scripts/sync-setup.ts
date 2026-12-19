/**
 * 端末の間の共有に使う合言葉を、自動で用意する。
 *
 * - ランダムな合言葉を作り、Cloudflare に置いた共有先に登録する(wrangler secret put SYNC_TOKEN)。
 * - 共有先の URL と合言葉を、.env.development.local に書く。このファイルは、Git で管理しない(.gitignore)。
 *   自分のパソコンで npm run dev を動かしている間だけ、アプリがこの値を読み、共有の設定のはじめの値にする。
 *   公開用のビルドには、入らない(vite.config.ts が、入っていないことを確かめる)。
 *
 * 合言葉の値は、画面に表示しない。スマホへは、アプリの「端末の間の共有」の画面に出る QR コードで渡す。
 *
 * 使い方:
 *   npm run sync:setup -- --url https://translated-paper-pdf-viewer.<アカウントの名前>.workers.dev
 *   npm run sync:setup -- --rotate     合言葉を作り直す(URL は、前回のものを使う)
 */

import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { runMain, UsageError } from './lib/cli.ts'

const ENV_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '.env.development.local')

function readEnv(): Record<string, string> {
  if (!existsSync(ENV_FILE)) return {}
  const values: Record<string, string> = {}
  for (const line of readFileSync(ENV_FILE, 'utf8').split('\n')) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim())
    if (match) values[match[1] as string] = match[2] as string
  }
  return values
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { url: { type: 'string' }, rotate: { type: 'boolean', default: false } } })
  const existing = readEnv()
  const url = (values.url ?? existing.VITE_SYNC_URL ?? '').replace(/\/+$/, '')
  if (!/^https:\/\//.test(url)) {
    throw new UsageError('共有先の URL を、--url で指定してください(npm run deploy が表示した、https:// で始まる URL)。')
  }
  // 前に作った合言葉があれば、それを使う。端末に入れた設定を、そのまま使い続けられる。
  const reuse = !values.rotate && typeof existing.VITE_SYNC_TOKEN === 'string' && existing.VITE_SYNC_TOKEN.length >= 32
  const token = reuse ? (existing.VITE_SYNC_TOKEN as string) : randomBytes(32).toString('base64url')

  // 合言葉は、引数ではなく、標準入力で渡す。引数にすると、ほかのプロセスから見える。
  const result = spawnSync('npx', ['wrangler', 'secret', 'put', 'SYNC_TOKEN'], { input: token, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`合言葉を、Cloudflare に登録できませんでした。\n${(result.stderr || result.stdout).split(token).join('(合言葉)')}`)
  }

  const lines = [
    '# npm run sync:setup が書いたファイル。Git で管理しない。合言葉を含むので、人に渡さない。',
    `VITE_SYNC_URL=${url}`,
    `VITE_SYNC_TOKEN=${token}`,
    '',
  ]
  writeFileSync(ENV_FILE, lines.join('\n'), { mode: 0o600 })

  console.log(reuse ? '前に作った合言葉を、Cloudflare に登録し直しました。' : '新しい合言葉を作り、Cloudflare に登録しました。')
  console.log(`共有先: ${url}`)
  console.log('設定を .env.development.local に書きました。npm run dev を起動し直すと、アプリに反映されます。')
  console.log('スマホには、アプリの「端末の間の共有」の画面に出る QR コードで、設定を渡せます。')
}

await runMain(main)
