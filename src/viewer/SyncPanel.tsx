/**
 * 端末の間でデータを共有する設定の画面。共有先の URL と合言葉を入れ、共有の状態を確かめる。
 */

import qrcode from 'qrcode-generator'
import { useMemo, useState, useSyncExternalStore } from 'react'
import { SyncClient } from '../sync/api.ts'
import { getSyncSettings, getSyncStatus, subscribeSyncStatus, syncNow, updateSyncSettings } from '../sync/manager.ts'
import { buildSyncLink, isSyncReady } from '../sync/settings.ts'
import { formatTime } from './history.ts'

type CheckState = { state: 'idle' } | { state: 'checking' } | { state: 'ok' } | { state: 'error'; message: string }

export function SyncPanel() {
  const settings = useSyncExternalStore(subscribeSyncStatus, getSyncSettings)
  const status = useSyncExternalStore(subscribeSyncStatus, getSyncStatus)
  const [check, setCheck] = useState<CheckState>({ state: 'idle' })
  const ready = isSyncReady(settings)
  /** 設定を渡すための QR コードを、出しているかどうか。合言葉を含むので、押すまでは出さない。 */
  const [showLink, setShowLink] = useState(false)
  const [copied, setCopied] = useState(false)
  const link = ready ? buildSyncLink(settings) : null
  const qrSvg = useMemo(() => {
    if (!link || !showLink) return null
    const code = qrcode(0, 'M')
    code.addData(link)
    code.make()
    return code.createSvgTag({ cellSize: 5, margin: 4, scalable: true })
  }, [link, showLink])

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

      {link && (
        <section className="panel">
          <strong>ほかの端末に、設定を渡す</strong>
          <p className="status">
            QR コードを、ほかの端末(スマホなど)で読み取ると、その端末に、共有先の URL と合言葉が入ります。QR コードとリンクは、合言葉を
            含みます。人に見せたり、送ったりしないでください。
          </p>
          <div className="row">
            <button type="button" onClick={() => setShowLink((current) => !current)}>
              {showLink ? 'QR コードを隠す' : 'QR コードを出す'}
            </button>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(link).then(() => setCopied(true))
              }}
            >
              {copied ? 'リンクをコピーしました' : 'リンクをコピーする'}
            </button>
          </div>
          {/* QR コードは、このページの中で作る画像で、外部には送らない。 */}
          {qrSvg && <div className="sync-qr" role="img" aria-label="設定を渡すための QR コード" dangerouslySetInnerHTML={{ __html: qrSvg }} />}
          {showLink && (
            <p className="status">
              iPhone のカメラで読み取ると、Safari で開きます。Chrome で使う場合は、Chrome の QR コードの読み取り(Chrome
              のアイコンを長押しして「QR コードをスキャン」)を使うか、「リンクをコピーする」で写したリンクを、Chrome で開きます。
            </p>
          )}
        </section>
      )}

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
