/**
 * 端末の間でデータを共有する API(worker/index.ts)を呼ぶ。
 */

import { MAX_CHUNK_BYTES } from './protocol.ts'
import type { RemoteDocument, RemoteHistoryEntry, RemoteTranslation, TranslationPage } from './protocol.ts'

export class SyncError extends Error {
  /** HTTP の状態コード。接続できなかった場合は undefined。 */
  readonly status: number | undefined

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'SyncError'
    this.status = status
  }
}

export interface SyncClientOptions {
  baseUrl: string
  token: string
  /** テストで差し替えるための fetch。 */
  fetch?: typeof fetch
}

/** 履歴の 1 件として送る情報。 */
export type HistoryUpload = Pick<RemoteHistoryEntry, 'id' | 'name' | 'title' | 'pages' | 'bytes' | 'openedAt'>

/** データを、決まった大きさの断片に分ける。 */
export function splitChunks(data: ArrayBuffer, chunkBytes: number = MAX_CHUNK_BYTES): ArrayBuffer[] {
  const chunks: ArrayBuffer[] = []
  for (let offset = 0; offset < data.byteLength; offset += chunkBytes) chunks.push(data.slice(offset, offset + chunkBytes))
  return chunks
}

/** 断片をつないで、1 つのデータに戻す。 */
export function joinChunks(chunks: readonly ArrayBuffer[]): ArrayBuffer {
  const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    joined.set(new Uint8Array(chunk), offset)
    offset += chunk.byteLength
  }
  return joined.buffer
}

export class SyncClient {
  private readonly baseUrl: string
  private readonly token: string
  private readonly fetchImpl: typeof fetch

  constructor(options: SyncClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.token = options.token
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis)
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${this.token}` },
      })
    } catch {
      throw new SyncError(`共有先(${this.baseUrl})に接続できません。`)
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: unknown } | null
      const detail = typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`
      throw new SyncError(`共有先がエラーを返しました: ${detail}`, response.status)
    }
    return response
  }

  private async json<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await this.request(path, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    })
    return (await response.json()) as T
  }

  /** 接続と合言葉を確かめる。 */
  async status(): Promise<void> {
    await this.json('status')
  }

  pullTranslations(after: number): Promise<TranslationPage> {
    return this.json(`translations?after=${after}`)
  }

  async pushTranslations(items: readonly RemoteTranslation[]): Promise<void> {
    await this.json('translations', 'POST', { items })
  }

  async listHistory(): Promise<RemoteHistoryEntry[]> {
    return (await this.json<{ entries: RemoteHistoryEntry[] }>('history')).entries
  }

  /** 履歴の 1 件を送る。返す chunks が 0 の場合は、PDF のファイルが共有先に無い。 */
  putHistory(entry: HistoryUpload): Promise<{ chunks: number; deleted: boolean }> {
    const { id, ...body } = entry
    return this.json(`history/${encodeURIComponent(id)}`, 'PUT', body)
  }

  async deleteHistory(id: string): Promise<void> {
    await this.json(`history/${encodeURIComponent(id)}`, 'DELETE')
  }

  /** PDF のファイルを、断片に分けて送る。 */
  async uploadFile(id: string, data: ArrayBuffer): Promise<void> {
    const chunks = splitChunks(data)
    for (const [index, chunk] of chunks.entries()) {
      await this.request(`files/${encodeURIComponent(id)}/${index}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: chunk,
      })
    }
    await this.json(`files/${encodeURIComponent(id)}/complete`, 'POST', { chunks: chunks.length })
  }

  /** PDF のファイルを、断片ごとに受け取って、つなぐ。 */
  async downloadFile(id: string, chunks: number): Promise<ArrayBuffer> {
    const parts: ArrayBuffer[] = []
    for (let index = 0; index < chunks; index += 1) {
      const response = await this.request(`files/${encodeURIComponent(id)}/${index}`)
      parts.push(await response.arrayBuffer())
    }
    return joinChunks(parts)
  }

  async getDocument(name: string): Promise<RemoteDocument | null> {
    return (await this.json<{ document: RemoteDocument | null }>(`documents/${name}`)).document
  }

  /** 書き込み、共有先に残ったほう(更新した時刻の新しいほう)を返す。 */
  async putDocument(name: string, document: RemoteDocument): Promise<RemoteDocument | null> {
    return (await this.json<{ document: RemoteDocument | null }>(`documents/${name}`, 'PUT', document)).document
  }
}
