/**
 * 端末の間でデータを共有するための API。Cloudflare Workers の上で動き、データは D1(SQLite)に置く。
 *
 * /api/ 以下だけを受け持つ。それ以外のパスは、Cloudflare が、ビルドしたアプリのファイル(dist/)をそのまま配る
 * (wrangler.jsonc の assets)。
 *
 * 認証は、利用者が決めた合言葉 1 つで行う(Authorization: Bearer <合言葉>)。
 * 合言葉は、wrangler secret put SYNC_TOKEN で登録する。登録するまでは、すべての依頼を断る。
 *
 * API の形は、アプリの側の src/sync/api.ts と対になっている。
 */

import { HISTORY_LIMIT, MAX_CHUNK_BYTES, MAX_TRANSLATIONS_PER_REQUEST } from '../src/sync/protocol.ts'
import type { RemoteDocument, RemoteHistoryEntry, RemoteTranslation, TranslationPage } from '../src/sync/protocol.ts'

// D1 の型のうち、ここで使う部分だけを書いている。
interface D1Result<T> {
  results: T[]
}
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement
  first<T>(): Promise<T | null>
  all<T>(): Promise<D1Result<T>>
  run(): Promise<unknown>
}
interface D1Database {
  prepare(query: string): D1PreparedStatement
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>
}

interface Env {
  DB: D1Database
  /** 合言葉。登録していない場合は undefined。 */
  SYNC_TOKEN?: string
}

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
}

/** 2 つの文字列が同じかどうかを、かかる時間が中身によって変わらない方法で比べる。 */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder()
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', encoder.encode(a)), crypto.subtle.digest('SHA-256', encoder.encode(b))])
  const left = new Uint8Array(x)
  const right = new Uint8Array(y)
  let difference = 0
  for (let index = 0; index < left.length; index += 1) difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  return difference === 0
}

async function authorize(request: Request, env: Env): Promise<void> {
  if (!env.SYNC_TOKEN) throw new HttpError(503, '合言葉(SYNC_TOKEN)が、サーバーに登録されていません。')
  const header = request.headers.get('Authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (token === '' || !(await sameSecret(token, env.SYNC_TOKEN))) throw new HttpError(401, '合言葉が違います。')
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const value: unknown = await request.json().catch(() => null)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '本文を JSON として読めません。')
  return value as Record<string, unknown>
}

function integer(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new HttpError(400, `${name} が正しくありません。`)
  return value
}

function text(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) throw new HttpError(400, `${name} が正しくありません。`)
  return value
}

// ---- 訳文 ----

interface TranslationRow {
  key: string
  text: string
  saved_at: number
  without_glossary: number
  seq: number
}

/** after より後の通し番号の訳文を、番号の小さい順に返す。 */
async function listTranslations(env: Env, url: URL): Promise<Response> {
  const after = integer(Number(url.searchParams.get('after') ?? '0'), 'after')
  const { results } = await env.DB.prepare('SELECT key, text, saved_at, without_glossary, seq FROM translations WHERE seq > ? ORDER BY seq LIMIT ?')
    .bind(after, MAX_TRANSLATIONS_PER_REQUEST)
    .all<TranslationRow>()
  const page: TranslationPage = {
    items: results.map((row) => ({
      key: row.key,
      text: row.text,
      savedAt: row.saved_at,
      ...(row.without_glossary ? { withoutGlossary: true } : {}),
    })),
    next: results.at(-1)?.seq ?? after,
    // 上限まで返した場合は、続きがあるかもしれない。
    more: results.length === MAX_TRANSLATIONS_PER_REQUEST,
  }
  return json(page)
}

/** 訳文を書き込む。同じ鍵の訳文がすでにある場合は、保存した時刻の新しいほうを残す。 */
async function putTranslations(env: Env, request: Request): Promise<Response> {
  const body = await readJson(request)
  if (!Array.isArray(body.items) || body.items.length > MAX_TRANSLATIONS_PER_REQUEST) throw new HttpError(400, 'items が正しくありません。')
  const items = (body.items as unknown[]).map((item): RemoteTranslation => {
    const source = (item !== null && typeof item === 'object' ? item : {}) as Record<string, unknown>
    return {
      key: text(source.key, 'key', 64),
      text: text(source.text, 'text', 100_000),
      savedAt: integer(source.savedAt, 'savedAt'),
      ...(source.withoutGlossary === true ? { withoutGlossary: true } : {}),
    }
  })
  if (items.length === 0) return json({ written: 0 })
  // 訳文 1 件ごとに、別の通し番号を付ける。同じ番号の行があると、端末が受け取るときに、区切りをまたいだ行が抜ける。
  // 番号の更新と書き込みは、まとめて 1 つの処理として行われる。
  await env.DB.batch([
    env.DB.prepare("UPDATE counters SET value = value + ? WHERE name = 'translations'").bind(items.length),
    ...items.map((item, index) =>
      env.DB.prepare(
        `INSERT INTO translations (key, text, saved_at, without_glossary, seq)
         VALUES (?, ?, ?, ?, (SELECT value FROM counters WHERE name = 'translations') - ?)
         ON CONFLICT (key) DO UPDATE SET text = excluded.text, saved_at = excluded.saved_at,
           without_glossary = excluded.without_glossary, seq = excluded.seq
         WHERE excluded.saved_at > translations.saved_at`,
      ).bind(item.key, item.text, item.savedAt, item.withoutGlossary ? 1 : 0, items.length - 1 - index),
    ),
  ])
  return json({ written: items.length })
}

// ---- 履歴と PDF のファイル ----

interface HistoryRow {
  id: string
  name: string
  title: string | null
  pages: number
  bytes: number
  opened_at: number
  chunks: number
  deleted_at: number | null
  reader_chunks: number
  reader_at: number
}

/** 「読みやすい表示」の記事のデータを、file_chunks に置くときの id。 */
function readerFileId(id: string): string {
  return `reader:${id}`
}

async function listHistory(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare('SELECT id, name, title, pages, bytes, opened_at, chunks, deleted_at, reader_chunks, reader_at FROM history ORDER BY opened_at DESC').all<HistoryRow>()
  const entries: RemoteHistoryEntry[] = results.map((row) => ({
    id: row.id,
    name: row.name,
    ...(row.title === null ? {} : { title: row.title }),
    pages: row.pages,
    bytes: row.bytes,
    openedAt: row.opened_at,
    chunks: row.chunks,
    ...(row.deleted_at === null ? {} : { deletedAt: row.deleted_at }),
    readerChunks: row.reader_chunks,
    readerAt: row.reader_at,
  }))
  return json({ entries })
}

/**
 * 履歴の 1 件を書き込む。最後に開いた時刻は、新しいほうを残す。題名は、渡されなければ、すでにあるものを残す。
 * 消した記録がある PDF を、消したあとに開いた場合は、消した記録を取り消す。
 * 上限を超えた分は、最後に開いた時刻の古いものから消す。
 */
async function putHistory(env: Env, id: string, request: Request): Promise<Response> {
  const body = await readJson(request)
  const name = text(body.name, 'name', 500)
  const title = body.title === undefined ? null : text(body.title, 'title', 500)
  const pages = integer(body.pages, 'pages')
  const bytes = integer(body.bytes, 'bytes')
  const openedAt = integer(body.openedAt, 'openedAt')
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO history (id, name, title, pages, bytes, opened_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         name = excluded.name,
         title = COALESCE(excluded.title, history.title),
         pages = excluded.pages,
         bytes = excluded.bytes,
         opened_at = MAX(history.opened_at, excluded.opened_at),
         deleted_at = CASE WHEN history.deleted_at IS NOT NULL AND excluded.opened_at > history.deleted_at THEN NULL ELSE history.deleted_at END`,
    ).bind(id, name, title, pages, bytes, openedAt),
    env.DB.prepare(
      `UPDATE history SET deleted_at = ?, chunks = 0, reader_chunks = 0, reader_at = 0 WHERE deleted_at IS NULL AND id IN (
         SELECT id FROM history WHERE deleted_at IS NULL ORDER BY opened_at DESC LIMIT -1 OFFSET ?)`,
    ).bind(Date.now(), HISTORY_LIMIT),
    env.DB.prepare(
      `DELETE FROM file_chunks WHERE id IN (SELECT id FROM history WHERE deleted_at IS NOT NULL)
         OR id IN (SELECT 'reader:' || id FROM history WHERE deleted_at IS NOT NULL)`,
    ),
  ])
  const row = await env.DB.prepare('SELECT chunks, deleted_at FROM history WHERE id = ?').bind(id).first<Pick<HistoryRow, 'chunks' | 'deleted_at'>>()
  // chunks が 0 の場合、端末は、このあとで PDF のファイルを送る。
  return json({ chunks: row?.chunks ?? 0, deleted: row?.deleted_at != null })
}

async function deleteHistory(env: Env, id: string): Promise<Response> {
  await env.DB.batch([
    env.DB.prepare('UPDATE history SET deleted_at = ?, chunks = 0, reader_chunks = 0, reader_at = 0 WHERE id = ? AND deleted_at IS NULL').bind(Date.now(), id),
    env.DB.prepare('DELETE FROM file_chunks WHERE id = ? OR id = ?').bind(id, readerFileId(id)),
  ])
  return json({ ok: true })
}

/** 断片を書き込む。fileId は、file_chunks に置くときの id(PDF は履歴の id、記事のデータは readerFileId)。 */
async function putChunk(env: Env, id: string, fileId: string, index: number, request: Request): Promise<Response> {
  const data = await request.arrayBuffer()
  if (data.byteLength === 0 || data.byteLength > MAX_CHUNK_BYTES) throw new HttpError(400, 'ファイルの断片の大きさが正しくありません。')
  const row = await env.DB.prepare('SELECT deleted_at FROM history WHERE id = ?').bind(id).first<Pick<HistoryRow, 'deleted_at'>>()
  if (!row || row.deleted_at !== null) throw new HttpError(404, '履歴に、この PDF がありません。')
  await env.DB.prepare('INSERT INTO file_chunks (id, idx, data) VALUES (?, ?, ?) ON CONFLICT (id, idx) DO UPDATE SET data = excluded.data').bind(fileId, index, data).run()
  return json({ ok: true })
}

/** 届いた断片の数を確かめ、余った断片(前に置いた、より大きいデータの残り)を消す文を返す。数が合わない場合は、エラーにする。 */
async function checkChunks(env: Env, fileId: string, chunks: number): Promise<D1PreparedStatement> {
  const stored = await env.DB.prepare('SELECT COUNT(*) AS count FROM file_chunks WHERE id = ? AND idx < ?').bind(fileId, chunks).first<{ count: number }>()
  if (chunks === 0 || stored?.count !== chunks) throw new HttpError(409, '届いた断片の数が合いません。')
  return env.DB.prepare('DELETE FROM file_chunks WHERE id = ? AND idx >= ?').bind(fileId, chunks)
}

/** 記事のデータの断片を、すべて送り終えたことを記録する。 */
async function completeReader(env: Env, id: string, request: Request): Promise<Response> {
  const body = await readJson(request)
  const chunks = integer(body.chunks, 'chunks')
  const createdAt = integer(body.createdAt, 'createdAt')
  const cleanup = await checkChunks(env, readerFileId(id), chunks)
  await env.DB.batch([
    cleanup,
    env.DB.prepare('UPDATE history SET reader_chunks = ?, reader_at = ? WHERE id = ? AND deleted_at IS NULL').bind(chunks, createdAt, id),
  ])
  return json({ ok: true })
}

/** すべての断片を送り終えたことを記録する。数が合わない場合は、記録しない。 */
async function completeFile(env: Env, id: string, request: Request): Promise<Response> {
  const chunks = integer((await readJson(request)).chunks, 'chunks')
  const cleanup = await checkChunks(env, id, chunks)
  await env.DB.batch([
    cleanup,
    env.DB.prepare('UPDATE history SET chunks = ? WHERE id = ? AND deleted_at IS NULL').bind(chunks, id),
  ])
  return json({ ok: true })
}

async function getChunk(env: Env, fileId: string, index: number): Promise<Response> {
  const row = await env.DB.prepare('SELECT data FROM file_chunks WHERE id = ? AND idx = ?').bind(fileId, index).first<{ data: ArrayBuffer | number[] }>()
  if (!row) throw new HttpError(404, 'ファイルの断片がありません。')
  const data = row.data instanceof ArrayBuffer ? row.data : new Uint8Array(row.data)
  return new Response(data, { headers: { 'Content-Type': 'application/octet-stream' } })
}

// ---- 丸ごと置き換えるデータ(用語集) ----

const DOCUMENT_NAMES = ['glossary']

async function getDocument(env: Env, name: string): Promise<Response> {
  const row = await env.DB.prepare('SELECT value, updated_at FROM documents WHERE name = ?').bind(name).first<{ value: string; updated_at: number }>()
  const document: RemoteDocument | null = row ? { value: JSON.parse(row.value) as unknown, updatedAt: row.updated_at } : null
  return json({ document })
}

/** 書き込む。更新した時刻が、すでにあるものより新しい場合だけ、置き換える。 */
async function putDocument(env: Env, name: string, request: Request): Promise<Response> {
  const body = await readJson(request)
  const updatedAt = integer(body.updatedAt, 'updatedAt')
  const value = JSON.stringify(body.value ?? null)
  if (value.length > 200_000) throw new HttpError(400, 'データが大きすぎます。')
  await env.DB.prepare(
    `INSERT INTO documents (name, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
     WHERE excluded.updated_at > documents.updated_at`,
  ).bind(name, value, updatedAt).run()
  return getDocument(env, name)
}

// ---- 振り分け ----

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const parts = url.pathname.split('/').filter(Boolean).slice(1).map(decodeURIComponent)
  const method = request.method
  const [resource, id, extra] = parts

  await authorize(request, env)

  if (resource === 'status' && method === 'GET') return json({ ok: true })
  if (resource === 'translations' && parts.length === 1) {
    if (method === 'GET') return listTranslations(env, url)
    if (method === 'POST') return putTranslations(env, request)
  }
  if (resource === 'history') {
    if (parts.length === 1 && method === 'GET') return listHistory(env)
    if (parts.length === 2 && id) {
      if (method === 'PUT') return putHistory(env, text(id, 'id', 200), request)
      if (method === 'DELETE') return deleteHistory(env, id)
    }
  }
  if ((resource === 'files' || resource === 'reader') && id && extra !== undefined && parts.length === 3) {
    const reader = resource === 'reader'
    if (extra === 'complete' && method === 'POST') return reader ? completeReader(env, id, request) : completeFile(env, id, request)
    const index = integer(Number(extra), 'index')
    const fileId = reader ? readerFileId(id) : id
    if (method === 'PUT') return putChunk(env, id, fileId, index, request)
    if (method === 'GET') return getChunk(env, fileId, index)
  }
  if (resource === 'documents' && id && parts.length === 2 && DOCUMENT_NAMES.includes(id)) {
    if (method === 'GET') return getDocument(env, id)
    if (method === 'PUT') return putDocument(env, id, request)
  }
  throw new HttpError(404, 'その API はありません。')
}

/**
 * 別の配信元(自分のパソコンで開いたアプリなど)からの依頼を許す応答ヘッダー。
 * 認証は合言葉で行い、クッキーは使わないので、どの配信元からの依頼も受け付ける。
 */
function corsHeaders(request: Request): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': request.headers.get('Origin') ?? '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
    // アプリは、ほかの配信元の読み込みを制限する設定(COEP)で動く。その設定でも、応答を読めるようにする。
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Cache-Control': 'no-store',
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let response: Response
    if (request.method === 'OPTIONS') {
      response = new Response(null, { status: 204 })
    } else {
      try {
        response = await route(request, env)
      } catch (error) {
        if (error instanceof HttpError) response = json({ error: error.message }, error.status)
        else {
          console.error(error)
          response = json({ error: 'サーバーの中で、エラーが起きました。' }, 500)
        }
      }
    }
    const headers = new Headers(response.headers)
    for (const [name, value] of Object.entries(corsHeaders(request))) headers.set(name, value)
    return new Response(response.body, { status: response.status, headers })
  },
}
