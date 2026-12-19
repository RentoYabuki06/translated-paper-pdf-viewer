/** 翻訳サーバーとの接続の状態を、短く表示する。押すと、設定の画面に切り替わる。 */

import { describeTarget } from '../translate/settings.ts'
import { describeEngineState, useEngineState } from './BrowserEnginePanel.tsx'
import { useTranslator } from './translatorContext.ts'

export function ConnectionBadge({ onOpen }: { onOpen: () => void }) {
  const { settings, connection } = useTranslator()
  const engine = useEngineState()
  // ブラウザの中で動かす場合は、モデルの取得と読み込みの進み具合を出す。最初の翻訳は、これが終わるまで始まらない。
  const engineBusy = settings.kind === 'browser' && (engine.phase === 'downloading' || engine.phase === 'loading' || engine.phase === 'error')
  const text = engineBusy
    ? describeEngineState(engine)
    : connection.state === 'ok'
      ? `接続済み: ${connection.info.modelId}`
      : connection.state === 'error'
        ? '接続できません'
        : connection.state === 'checking'
          ? '確かめています…'
          : '未確認'
  return (
    <button type="button" className={`badge ${connection.state}`} onClick={onOpen} title="翻訳サーバーの設定を開く">
      {describeTarget(settings)} — {text}
    </button>
  )
}
