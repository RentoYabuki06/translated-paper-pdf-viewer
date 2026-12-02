/**
 * 端末の間でデータを共有する設定。共有先の URL と、合言葉を持つ。設定は、ブラウザの localStorage に保存する。
 */

import { isLocalHost } from '../translate/settings.ts'

export interface SyncSettings {
  /** 共有するかどうか。 */
  enabled: boolean
  /** 共有先(このアプリを置いた Cloudflare Workers)の URL。例: https://example.workers.dev */
  baseUrl: string
  /** 合言葉。共有先に登録したもの(SYNC_TOKEN)と同じ文字列。 */
  token: string
}

const STORAGE_KEY = 'syncSettings'

/**
 * 設定が保存されていないときの、共有先の URL。
 * インターネット上に置いたページでは、そのページと同じ場所にある API を使う。自分のパソコンの上で開いたページでは、空にする。
 */
export function defaultBaseUrl(location: Pick<Location, 'hostname' | 'origin'>): string {
  return isLocalHost(location.hostname) ? '' : location.origin
}

export function normalizeSyncSettings(value: unknown, fallbackBaseUrl: string): SyncSettings {
  const source = (value !== null && typeof value === 'object' ? value : {}) as Record<string, unknown>
  return {
    enabled: source.enabled === true,
    baseUrl: (typeof source.baseUrl === 'string' ? source.baseUrl : fallbackBaseUrl).trim().replace(/\/+$/, ''),
    token: typeof source.token === 'string' ? source.token.trim() : '',
  }
}

/** 共有を始められる設定かどうか。 */
export function isSyncReady(settings: SyncSettings): boolean {
  return settings.enabled && /^https?:\/\//.test(settings.baseUrl) && settings.token.length > 0
}

/**
 * 設定を渡すためのリンクを作る。開くと、その端末に、共有先の URL と合言葉が入る(applySyncLink)。
 * 合言葉は、URL の「#」より後ろに置く。ブラウザは、この部分をサーバーへ送らない。
 */
export function buildSyncLink(settings: Pick<SyncSettings, 'baseUrl' | 'token'>): string {
  return `${settings.baseUrl}/#sync=${encodeURIComponent(settings.token)}`
}

/** リンクの「#」より後ろから、合言葉を取り出す。設定を渡すためのリンクでなければ null。 */
export function parseSyncLink(hash: string): string | null {
  const match = /^#sync=([^&]+)$/.exec(hash)
  if (!match) return null
  try {
    const token = decodeURIComponent(match[1] as string).trim()
    return token.length > 0 ? token : null
  } catch {
    return null
  }
}

/**
 * 設定を渡すためのリンクで開いた場合に、設定を保存する。共有先は、いま開いているページと同じ場所にする。
 * 合言葉がアドレスの欄や履歴に残らないよう、URL から取り除く。設定を保存した場合は true を返す。
 */
export function applySyncLink(): boolean {
  // ブラウザの外(テストなど)では、何もしない。
  if (typeof location === 'undefined' || typeof history === 'undefined') return false
  const token = parseSyncLink(location.hash)
  if (token === null) return false
  history.replaceState(null, '', `${location.pathname}${location.search}`)
  saveSyncSettings({ enabled: true, baseUrl: location.origin, token })
  return true
}

/**
 * 自分のパソコンで、開発用のサーバー(npm run dev)を動かしているときの、はじめの設定。
 * npm run sync:setup が .env.development.local に書いた、共有先の URL と合言葉を使う。無ければ null。
 * 公開用のビルドでは、この関数の中身は取り除かれる(import.meta.env.DEV が false になる)。
 */
function developmentSettings(): SyncSettings | null {
  if (!import.meta.env.DEV) return null
  const baseUrl: unknown = import.meta.env.VITE_SYNC_URL
  const token: unknown = import.meta.env.VITE_SYNC_TOKEN
  if (typeof baseUrl !== 'string' || typeof token !== 'string' || !baseUrl || !token) return null
  return { enabled: true, baseUrl: baseUrl.replace(/\/+$/, ''), token }
}

export function loadSyncSettings(): SyncSettings {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    const settings = stored ? normalizeSyncSettings(JSON.parse(stored), defaultBaseUrl(location)) : null
    // npm run sync:setup で用意した共有先と合言葉がある場合は、それを使う。合言葉を作り直したときに、
    // このブラウザに残っている前の合言葉で、共有が失敗し続けないようにするためである。
    // 共有するかどうかは、画面で切り替えた設定があれば、それに従う。
    const development = developmentSettings()
    if (development) return { ...development, enabled: settings?.enabled ?? true }
    return settings ?? normalizeSyncSettings(null, defaultBaseUrl(location))
  } catch {
    return normalizeSyncSettings(null, '')
  }
}

export function saveSyncSettings(settings: SyncSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // 保存できない場合(プライベートウィンドウなど)は、今回の設定だけを使う。
  }
}
