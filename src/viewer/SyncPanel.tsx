/**
 * 端末の間でデータを共有する設定の画面。共有先の URL と合言葉を入れ、共有の状態を確かめる。
 */

import { useState, useSyncExternalStore } from 'react'
import { SyncClient } from '../sync/api.ts'
import { getSyncSettings, getSyncStatus, subscribeSyncStatus, syncNow, updateSyncSettings } from '../sync/manager.ts'
import { isSyncReady } from '../sync/settings.ts'
import { formatTime } from './history.ts'

type CheckState = { state: 'idle' } | { state: 'checking' } | { state: 'ok' } | { state: 'error'; message: string }

export function SyncPanel() {
  const settings = useSyncExternalStore(subscribeSyncStatus, getSyncSettings)
  const status = useSyncExternalStore(subscribeSyncStatus, getSyncStatus)
  const [check, setCheck] = useState<CheckState>({ state: 'idle' })
  const ready = isSyncReady(settings)

  function update(patch: Parameters<typeof updateSyncSettings>[0]): void {
    updateSyncSettings(patch)
    setCheck({ state: 'idle' })
  }

  async function checkConnection(): Promise<void> {
    setCheck({ state: 'checking' })
    try {
      await new SyncClient({ baseUrl: settings.baseUrl, token: settings.token }).status()
      setCheck({ state: 'ok' })
    } catch (error) {
      setCheck({ state: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  return (
    <>
      <p>
        訳文、開いた PDF の履歴と PDF のファイル、用語集を、ほかの端末(パソコンとスマホなど)と共有します。共有するデータは、共有先の
        サーバー(Cloudflare)に保存されます。共有しない場合は、これまでどおり、データはこのブラウザの中だけにあります。
      </p>

      <section className="panel">
        <label className="choice">
          <input type="checkbox" checked={settings.enabled} onChange={(event) => update({ enabled: event.target.checked })} />
          <span>
            <strong>ほかの端末と共有する</strong>
          </span>
        </label>
        <label htmlFor="sync-url">共有先の URL</label>
        <input
          id="sync-url"
          type="url"
          className="wide"
          value={settings.baseUrl}
          onChange={(event) => update({ baseUrl: event.target.value })}
          placeholder="https://(このアプリを置いた場所).workers.dev"
          spellCheck={false}
        />
        <label htmlFor="sync-token">合言葉</label>
        <input
          id="sync-token"
          type="password"
          className="wide"
          value={settings.token}
          onChange={(event) => update({ token: event.target.value })}
          autoComplete="off"
          spellCheck={false}
        />
        <p className="status">
          合言葉は、共有先に登録したもの(npx wrangler secret put SYNC_TOKEN で入れた文字列)と同じものを入れます。共有する端末のすべてに、同じ
          URL と合言葉を入れます。
        </p>
      </section>

      <section className="panel">
        <div className="row">
          <button type="button" onClick={() => void checkConnection()} disabled={check.state === 'checking' || !settings.baseUrl || !settings.token}>
            接続を確かめる
          </button>
          <button type="button" className="primary" onClick={() => void syncNow()} disabled={!ready || status.phase === 'syncing'}>
            いま共有する
          </button>
        </div>
        <div className="connection" role="status">
          {check.state === 'checking' && <p className="status">確かめています…</p>}
          {check.state === 'ok' && <p className="ok">接続できました。合言葉も合っています。</p>}
          {check.state === 'error' && <p className="error">{check.message}</p>}
          {status.phase === 'off' && <p className="status">共有していません。</p>}
          {status.phase === 'syncing' && <p className="status">共有しています…</p>}
          {status.phase === 'error' && <p className="error">共有できませんでした: {status.message}</p>}
          {status.phase === 'idle' && (
            <p className="status">
              {status.lastSyncedAt === null ? 'まだ共有していません。' : `最後に共有した時刻: ${formatTime(status.lastSyncedAt)}`}
              {status.summary && `(${status.summary})`}
            </p>
          )}
        </div>
      </section>
    </>
  )
}
