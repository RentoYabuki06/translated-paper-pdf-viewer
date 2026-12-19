import { describe, expect, it } from 'vitest'
import { joinChunks, splitChunks } from '../../src/sync/api.ts'
import type { HistoryUpload } from '../../src/sync/api.ts'
import type { RemoteDocument, RemoteHistoryEntry, RemoteTranslation, TranslationPage } from '../../src/sync/protocol.ts'
import { buildSyncLink, defaultBaseUrl, isSyncReady, normalizeSyncSettings, parseSyncLink } from '../../src/sync/settings.ts'
import { INITIAL_CURSOR, needsUpload, syncGlossary, syncHistory, syncReaders, syncTranslations } from '../../src/sync/sync.ts'
import type { ReaderMeta, ReaderStore } from '../../src/reader/store.ts'
import { READER_VERSION } from '../../src/reader/types.ts'
import type { ReaderDocument } from '../../src/reader/types.ts'
import type { CachedTranslation, TranslationCache } from '../../src/translate/cache.ts'
import { overflowIds, sortEntries } from '../../src/viewer/history.ts'
import type { HistoryEntry, HistoryStore } from '../../src/viewer/history.ts'

function memoryCache(initial: Record<string, CachedTranslation> = {}): TranslationCache & { data: Map<string, CachedTranslation> } {
  const data = new Map(Object.entries(initial))
  return {
    data,
    get: (key) => Promise.resolve(data.get(key)),
    set: (key, value) => {
      data.set(key, value)
      return Promise.resolve()
    },
    entriesSince: (savedAfter) =>
      Promise.resolve([...data].filter(([, value]) => value.savedAt > savedAfter).map(([key, value]) => ({ key, value }))),
  }
}

/** 共有先の訳文の表を、API と同じ規則(保存した時刻の新しいほうを残す。書き込む行ごとに通し番号を進める)でまねる。 */
function fakeTranslationServer(pageSize = 2) {
  const rows = new Map<string, RemoteTranslation & { seq: number }>()
  let counter = 0
  return {
    rows,
    pushes: [] as number[],
    pullTranslations(after: number): Promise<TranslationPage> {
      const items = [...rows.values()].filter((row) => row.seq > after).sort((a, b) => a.seq - b.seq).slice(0, pageSize)
      return Promise.resolve({
        items: items.map(({ seq: _seq, ...item }) => item),
        next: items.at(-1)?.seq ?? after,
        more: items.length === pageSize,
      })
    },
    pushTranslations(items: readonly RemoteTranslation[]): Promise<void> {
      this.pushes.push(items.length)
      for (const item of items) {
        counter += 1
        const existing = rows.get(item.key)
        if (!existing || item.savedAt > existing.savedAt) rows.set(item.key, { ...item, seq: counter })
      }
      return Promise.resolve()
    },
  }
}

describe('syncTranslations', () => {
  it('共有先の訳文を受け取り、この端末の訳文を送る', async () => {
    const server = fakeTranslationServer()
    await server.pushTranslations([
      { key: 'a', text: '共有先 A', savedAt: 10 },
      { key: 'b', text: '共有先 B', savedAt: 10, withoutGlossary: true },
      { key: 'c', text: '共有先 C', savedAt: 10 },
    ])
    const cache = memoryCache({ d: { text: '端末 D', savedAt: 20 } })

    const result = await syncTranslations(server, cache, INITIAL_CURSOR)

    expect(result.pulled).toBe(3)
    expect(cache.data.get('b')).toEqual({ text: '共有先 B', savedAt: 10, withoutGlossary: true })
    expect(server.rows.get('d')?.text).toBe('端末 D')
    expect(result.cursor).toEqual({ translationsPulled: 3, translationsPushedAt: 20 })
  })

  it('2 回目は、前回より後のものだけをやり取りする', async () => {
    const server = fakeTranslationServer()
    const cache = memoryCache({ a: { text: 'A', savedAt: 5 } })
    const first = await syncTranslations(server, cache, INITIAL_CURSOR)
    server.pushes.length = 0

    const second = await syncTranslations(server, cache, first.cursor)

    // 自分が送った訳文は、受け取っても書き込まない。送るものも無い。
    expect(second.pulled).toBe(0)
    expect(second.pushed).toBe(0)
    expect(server.pushes).toEqual([])
  })

  it('同じ鍵の訳文が両方にある場合は、保存した時刻の新しいほうを残す', async () => {
    const server = fakeTranslationServer()
    await server.pushTranslations([
      { key: 'old', text: '共有先の古い訳文', savedAt: 10 },
      { key: 'new', text: '共有先の新しい訳文', savedAt: 30 },
    ])
    const cache = memoryCache({ old: { text: '端末の新しい訳文', savedAt: 20 }, new: { text: '端末の古い訳文', savedAt: 20 } })

    await syncTranslations(server, cache, INITIAL_CURSOR)

    expect(cache.data.get('old')?.text).toBe('端末の新しい訳文')
    expect(server.rows.get('old')?.text).toBe('端末の新しい訳文')
    expect(cache.data.get('new')?.text).toBe('共有先の新しい訳文')
    expect(server.rows.get('new')?.text).toBe('共有先の新しい訳文')
  })

  it('訳文が多い場合は、上限の数ずつに分けて送る', async () => {
    const server = fakeTranslationServer()
    const entries = Object.fromEntries(Array.from({ length: 120 }, (_, index) => [`k${index}`, { text: 't', savedAt: index + 1 }]))
    const result = await syncTranslations(server, memoryCache(entries), INITIAL_CURSOR)
    expect(server.pushes).toEqual([50, 50, 20])
    expect(result.cursor.translationsPushedAt).toBe(120)
  })
})

function memoryHistory(initial: { entry: HistoryEntry; data: ArrayBuffer }[]): HistoryStore & { entries: Map<string, HistoryEntry> } {
  const entries = new Map(initial.map(({ entry }) => [entry.id, entry]))
  const files = new Map(initial.map(({ entry, data }) => [entry.id, data]))
  return {
    entries,
    list: () => Promise.resolve(sortEntries([...entries.values()])),
    save: (entry, data) => {
      entries.set(entry.id, entry)
      files.set(entry.id, data)
      for (const id of overflowIds([...entries.values()])) entries.delete(id)
      return Promise.resolve()
    },
    setTitle: () => Promise.resolve(),
    load: (id) => Promise.resolve(files.get(id)),
    remove: (id) => {
      entries.delete(id)
      files.delete(id)
      return Promise.resolve()
    },
  }
}

function entry(id: string, openedAt: number, title?: string): HistoryEntry {
  return { id, name: `${id}.pdf`, pages: 1, bytes: 3, openedAt, ...(title === undefined ? {} : { title }) }
}

function remoteEntry(id: string, openedAt: number, extra: Partial<RemoteHistoryEntry> = {}): RemoteHistoryEntry {
  return { id, name: `${id}.pdf`, pages: 1, bytes: 3, openedAt, chunks: 1, readerChunks: 0, readerAt: 0, ...extra }
}

function fakeHistoryServer(remote: RemoteHistoryEntry[]) {
  return {
    puts: [] as HistoryUpload[],
    uploads: [] as string[],
    listHistory: () => Promise.resolve(remote),
    putHistory(upload: HistoryUpload) {
      this.puts.push(upload)
      const existing = remote.find((item) => item.id === upload.id)
      return Promise.resolve({ chunks: existing?.deletedAt === undefined ? (existing?.chunks ?? 0) : 0, deleted: false })
    },
    uploadFile(id: string) {
      this.uploads.push(id)
      return Promise.resolve()
    },
  }
}

describe('needsUpload', () => {
  it('共有先に無い PDF は送る', () => {
    expect(needsUpload(entry('a', 10), undefined)).toBe(true)
  })

  it('共有先と同じ内容なら送らない', () => {
    expect(needsUpload(entry('a', 10, '題名'), remoteEntry('a', 10, { title: '題名' }))).toBe(false)
    // 共有先のほうが、最後に開いた時刻が新しい場合も、送らない。
    expect(needsUpload(entry('a', 10), remoteEntry('a', 20))).toBe(false)
  })

  it('この端末のほうが新しい情報を持つ場合は送る', () => {
    expect(needsUpload(entry('a', 20), remoteEntry('a', 10))).toBe(true)
    expect(needsUpload(entry('a', 10, '題名'), remoteEntry('a', 10))).toBe(true)
    expect(needsUpload(entry('a', 10), remoteEntry('a', 10, { chunks: 0 }))).toBe(true)
  })

  it('共有先で消した PDF は、消したあとに開いた場合だけ送る', () => {
    expect(needsUpload(entry('a', 10), remoteEntry('a', 5, { deletedAt: 20, chunks: 0 }))).toBe(false)
    expect(needsUpload(entry('a', 30), remoteEntry('a', 5, { deletedAt: 20, chunks: 0 }))).toBe(true)
  })
})

describe('syncHistory', () => {
  const data = new Uint8Array([1, 2, 3]).buffer

  it('この端末にしか無い PDF を送り、共有先にしか無い PDF を返す', async () => {
    const server = fakeHistoryServer([remoteEntry('remote', 50)])
    const store = memoryHistory([{ entry: entry('local', 10), data }])

    const remoteOnly = await syncHistory(server, store)

    expect(server.puts.map((put) => put.id)).toEqual(['local'])
    expect(server.uploads).toEqual(['local'])
    expect(remoteOnly.map((item) => item.id)).toEqual(['remote'])
  })

  it('共有先にファイルがある PDF は、情報だけを送り、ファイルは送らない', async () => {
    const server = fakeHistoryServer([remoteEntry('a', 10)])
    const store = memoryHistory([{ entry: entry('a', 20), data }])

    const remoteOnly = await syncHistory(server, store)

    expect(server.puts.map((put) => put.openedAt)).toEqual([20])
    expect(server.uploads).toEqual([])
    expect(remoteOnly).toEqual([])
  })

  it('共有先で消した PDF は、この端末からも消す。消したあとに開いた PDF は、消さずに送り直す', async () => {
    const server = fakeHistoryServer([
      remoteEntry('gone', 5, { deletedAt: 20, chunks: 0 }),
      remoteEntry('reopened', 5, { deletedAt: 20, chunks: 0 }),
    ])
    const store = memoryHistory([
      { entry: entry('gone', 10), data },
      { entry: entry('reopened', 30), data },
    ])

    const remoteOnly = await syncHistory(server, store)

    expect([...store.entries.keys()]).toEqual(['reopened'])
    expect(server.uploads).toEqual(['reopened'])
    // 消した PDF は、共有先にしか無い PDF としては返さない。
    expect(remoteOnly).toEqual([])
  })

  it('ファイルが共有先に届いていない PDF は、一覧に出さない', async () => {
    const server = fakeHistoryServer([remoteEntry('pending', 10, { chunks: 0 })])
    expect(await syncHistory(server, memoryHistory([]))).toEqual([])
  })
})

function readerDocument(id: string, createdAt: number): ReaderDocument {
  return { version: READER_VERSION, id, createdAt, modelId: 'plamo-3-translate-2b-Q4_K_M', pages: 1, blocks: [] }
}

function memoryReaders(initial: ReaderDocument[]): ReaderStore & { documents: Map<string, ReaderDocument> } {
  const documents = new Map(initial.map((document) => [document.id, document]))
  return {
    documents,
    listMeta: () => Promise.resolve([...documents.values()].map((document): ReaderMeta => ({ id: document.id, createdAt: document.createdAt }))),
    get: (id) => Promise.resolve(documents.get(id)),
    put: (document) => {
      documents.set(document.id, document)
      return Promise.resolve()
    },
    remove: (id) => {
      documents.delete(id)
      return Promise.resolve()
    },
  }
}

describe('syncReaders', () => {
  function server(remote: RemoteHistoryEntry[]) {
    return {
      uploads: [] as { id: string; createdAt: number; document: ReaderDocument }[],
      listHistory: () => Promise.resolve(remote),
      uploadReader(id: string, data: ArrayBuffer, createdAt: number) {
        this.uploads.push({ id, createdAt, document: JSON.parse(new TextDecoder().decode(data)) as ReaderDocument })
        return Promise.resolve()
      },
    }
  }

  it('この端末のほうが新しい記事のデータを送る', async () => {
    const api = server([remoteEntry('new', 10), remoteEntry('newer', 10, { readerChunks: 1, readerAt: 50 }), remoteEntry('same', 10, { readerChunks: 1, readerAt: 100 })])
    const store = memoryReaders([readerDocument('new', 100), readerDocument('newer', 100), readerDocument('same', 100)])

    const available = await syncReaders(api, store)

    expect(api.uploads.map((upload) => [upload.id, upload.createdAt])).toEqual([
      ['new', 100],
      ['newer', 100],
    ])
    expect(api.uploads[0]?.document).toEqual(readerDocument('new', 100))
    expect(available).toEqual([])
  })

  it('共有先のほうが新しい、または、この端末に無いデータを返す。受け取るのは、開くときである', async () => {
    const api = server([remoteEntry('missing', 10, { readerChunks: 3, readerAt: 50 }), remoteEntry('old', 10, { readerChunks: 2, readerAt: 200 }), remoteEntry('none', 10)])
    const store = memoryReaders([readerDocument('old', 100)])

    expect(await syncReaders(api, store)).toEqual([
      { id: 'missing', chunks: 3, createdAt: 50 },
      { id: 'old', chunks: 2, createdAt: 200 },
    ])
    expect(api.uploads).toEqual([])
  })

  it('共有先で消した PDF の記事のデータは、この端末からも消す。履歴に無い PDF のデータは、送らない', async () => {
    const api = server([remoteEntry('gone', 10, { deletedAt: 500, chunks: 0 })])
    const store = memoryReaders([readerDocument('gone', 100), readerDocument('unlisted', 100)])

    expect(await syncReaders(api, store)).toEqual([])
    expect([...store.documents.keys()]).toEqual(['unlisted'])
    expect(api.uploads).toEqual([])
  })
})

function fakeDocumentServer(initial: RemoteDocument | null) {
  return {
    document: initial,
    getDocument() {
      return Promise.resolve(this.document)
    },
    putDocument(_name: string, document: RemoteDocument) {
      this.document = document
      return Promise.resolve(document)
    },
  }
}

describe('syncGlossary', () => {
  const rows = [{ source: 'attention', target: '注意' }]

  it('共有先のほうが新しければ、置き換える内容を返す', async () => {
    const server = fakeDocumentServer({ value: rows, updatedAt: 20 })
    expect(await syncGlossary(server, { rows: [], updatedAt: 10 })).toEqual({ rows, updatedAt: 20 })
  })

  it('この端末のほうが新しければ、共有先へ送る', async () => {
    const server = fakeDocumentServer({ value: [], updatedAt: 10 })
    expect(await syncGlossary(server, { rows, updatedAt: 20 })).toBeNull()
    expect(server.document).toEqual({ value: rows, updatedAt: 20 })
  })

  it('どちらも変えたことが無ければ、何もしない', async () => {
    const server = fakeDocumentServer(null)
    expect(await syncGlossary(server, { rows: [], updatedAt: 0 })).toBeNull()
    expect(server.document).toBeNull()
  })

  it('同じ時刻なら、何もしない', async () => {
    const server = fakeDocumentServer({ value: rows, updatedAt: 20 })
    expect(await syncGlossary(server, { rows, updatedAt: 20 })).toBeNull()
  })
})

describe('splitChunks と joinChunks', () => {
  it('分けたデータをつなぐと、元に戻る', () => {
    const data = new Uint8Array(Array.from({ length: 25 }, (_, index) => index)).buffer
    const chunks = splitChunks(data, 10)
    expect(chunks.map((chunk) => chunk.byteLength)).toEqual([10, 10, 5])
    expect(new Uint8Array(joinChunks(chunks))).toEqual(new Uint8Array(data))
  })
})

describe('共有の設定', () => {
  it('インターネット上に置いたページでは、そのページと同じ場所を、共有先にする', () => {
    expect(defaultBaseUrl({ hostname: 'example.workers.dev', origin: 'https://example.workers.dev' })).toBe('https://example.workers.dev')
    expect(defaultBaseUrl({ hostname: 'localhost', origin: 'http://localhost:5173' })).toBe('')
  })

  it('保存された値を読む。末尾のスラッシュと、前後の空白は除く', () => {
    expect(normalizeSyncSettings({ enabled: true, baseUrl: ' https://example.workers.dev/ ', token: ' abc ' }, '')).toEqual({
      enabled: true,
      baseUrl: 'https://example.workers.dev',
      token: 'abc',
    })
    expect(normalizeSyncSettings(null, 'https://fallback.example')).toEqual({ enabled: false, baseUrl: 'https://fallback.example', token: '' })
  })

  it('URL と合言葉がそろい、有効にしている場合だけ、共有を始められる', () => {
    const ready = { enabled: true, baseUrl: 'https://example.workers.dev', token: 'abc' }
    expect(isSyncReady(ready)).toBe(true)
    expect(isSyncReady({ ...ready, enabled: false })).toBe(false)
    expect(isSyncReady({ ...ready, token: '' })).toBe(false)
    expect(isSyncReady({ ...ready, baseUrl: 'example.workers.dev' })).toBe(false)
  })
})

describe('設定を渡すためのリンク', () => {
  it('作ったリンクから、合言葉を取り出せる', () => {
    const token = 'aB3-_xyz/+= 記号'
    const link = buildSyncLink({ baseUrl: 'https://example.workers.dev', token })
    expect(link.startsWith('https://example.workers.dev/#sync=')).toBe(true)
    expect(parseSyncLink(new URL(link).hash)).toBe(token)
  })

  it('合言葉は、サーバーへ送られる部分(パスと問い合わせ)には入らない', () => {
    const url = new URL(buildSyncLink({ baseUrl: 'https://example.workers.dev', token: 'secret-token' }))
    expect(url.pathname + url.search).toBe('/')
  })

  it('設定を渡すためのリンクでなければ、null を返す', () => {
    expect(parseSyncLink('')).toBeNull()
    expect(parseSyncLink('#section')).toBeNull()
    expect(parseSyncLink('#sync=')).toBeNull()
    expect(parseSyncLink('#sync=%E0%A4%A')).toBeNull()
  })
})
