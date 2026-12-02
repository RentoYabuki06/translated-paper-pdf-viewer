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

export function loadSyncSettings(): SyncSettings {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    return normalizeSyncSettings(stored ? JSON.parse(stored) : null, defaultBaseUrl(location))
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
