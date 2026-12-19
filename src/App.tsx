import { useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { ConnectionBadge } from './viewer/ConnectionBadge.tsx'
import { GlossaryPanel } from './viewer/GlossaryPanel.tsx'
import { GlossaryProvider } from './viewer/GlossaryProvider.tsx'
import { PasteTranslate } from './viewer/PasteTranslate.tsx'
import { PdfViewer } from './viewer/PdfViewer.tsx'
import { ServerPanel } from './viewer/ServerPanel.tsx'
import { SyncPanel } from './viewer/SyncPanel.tsx'
import { TranslatorProvider } from './viewer/TranslatorProvider.tsx'
import { clampMenuWidth, DEFAULT_MENU_WIDTH, loadMenuWidth, maxMenuWidth, MENU_WIDTH_STEP, MIN_MENU_WIDTH, saveMenuWidth } from './viewer/menuWidth.ts'

type Tab = 'pdf' | 'paste' | 'glossary' | 'server' | 'sync'

const TABS: { id: Tab; label: string }[] = [
  { id: 'pdf', label: 'PDF を開く' },
  { id: 'paste', label: '文章を貼り付けて訳す' },
  { id: 'glossary', label: '用語集' },
  { id: 'server', label: '翻訳サーバー' },
  { id: 'sync', label: '端末の間の共有' },
]

export function App() {
  const [tab, setTab] = useState<Tab>('pdf')
  /** 左のメニュー(画面の切り替えと、開いた PDF の履歴)を開いているかどうか。 */
  const [menuOpen, setMenuOpen] = useState(false)
  /** メニューの中の、履歴を置く場所。PdfViewer が、ここに履歴の一覧を描く。 */
  const [historySlot, setHistorySlot] = useState<HTMLDivElement | null>(null)
  /** メニューの横幅(CSS の画素)。右端をドラッグして変える。 */
  const [menuWidth, setMenuWidth] = useState(loadMenuWidth)
  /** 右端をドラッグしている間は true。 */
  const [resizing, setResizing] = useState(false)
  const menuWidthRef = useRef(menuWidth)

  function changeMenuWidth(width: number, save: boolean): void {
    const next = clampMenuWidth(width, window.innerWidth)
    menuWidthRef.current = next
    setMenuWidth(next)
    if (save) saveMenuWidth(next)
  }

  function startResize(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setResizing(true)
  }

  // メニューは画面の左端から始まるので、ポインターの横の位置が、そのまま横幅になる。
  function moveResize(event: PointerEvent<HTMLDivElement>): void {
    if (resizing) changeMenuWidth(event.clientX, false)
  }

  function endResize(): void {
    if (!resizing) return
    setResizing(false)
    saveMenuWidth(menuWidthRef.current)
  }

  function resizeByKey(event: KeyboardEvent<HTMLDivElement>): void {
    const step = event.key === 'ArrowRight' ? MENU_WIDTH_STEP : event.key === 'ArrowLeft' ? -MENU_WIDTH_STEP : 0
    if (step === 0) return
    event.preventDefault()
    changeMenuWidth(menuWidthRef.current + step, true)
  }

  return (
    <TranslatorProvider>
      <GlossaryProvider>
        {/* 画面の左上に置く、メニューを開くボタン。 */}
        <button
          type="button"
          className="menu-button"
          onClick={() => setMenuOpen((current) => !current)}
          aria-expanded={menuOpen}
          aria-controls="menu-panel"
          aria-label="メニュー(画面の切り替えと、開いた PDF の履歴)"
          title="メニュー(画面の切り替えと、開いた PDF の履歴)"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>

        {/* 閉じている間も、履歴を置く場所を残すため、隠すだけにする。 */}
        <aside id="menu-panel" className={resizing ? 'menu resizing' : 'menu'} hidden={!menuOpen} aria-label="メニュー" style={{ width: menuWidth }}>
          <div className="menu-body">
            <div className="menu-head">
              <strong>メニュー</strong>
              <button type="button" onClick={() => setMenuOpen(false)} aria-label="メニューを閉じる">
                ×
              </button>
            </div>
            <nav className="menu-nav">
              {TABS.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={tab === id}
                  onClick={() => {
                    setTab(id)
                    setMenuOpen(false)
                  }}
                >
                  {label}
                </button>
              ))}
            </nav>
            <div ref={setHistorySlot} />
          </div>
          {/* 右端の、横幅を変えるつまみ。ドラッグか、左右の矢印キーで変える。ダブルクリックで、はじめの横幅に戻す。 */}
          <div
            className="menu-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="メニューの横幅"
            aria-valuemin={MIN_MENU_WIDTH}
            aria-valuemax={maxMenuWidth(window.innerWidth)}
            aria-valuenow={menuWidth}
            tabIndex={0}
            title="ドラッグで横幅を変える(ダブルクリックで元に戻す)"
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onDoubleClick={() => changeMenuWidth(DEFAULT_MENU_WIDTH, true)}
            onKeyDown={resizeByKey}
          />
        </aside>

        <main className="app">
          <header className="app-head">
            <div className="app-title">
              <h1>ローカル完結の翻訳論文 PDF ビューア</h1>
              <p className="tagline">論文を外部に送らず、自分のパソコンの中だけで翻訳します</p>
            </div>
            <ConnectionBadge onOpen={() => setTab('server')} />
          </header>

          {/* 画面を切り替えても入力や開いた PDF が消えないよう、すべてを描画したまま表示だけを切り替える。 */}
          <div hidden={tab !== 'pdf'}>
            <PdfViewer
              onOpenGlossary={() => setTab('glossary')}
              historySlot={historySlot}
              onSelectHistory={() => {
                setTab('pdf')
                setMenuOpen(false)
              }}
            />
          </div>
          <div hidden={tab !== 'paste'}>
            <PasteTranslate onOpenServerSettings={() => setTab('server')} onOpenGlossary={() => setTab('glossary')} />
          </div>
          <div hidden={tab !== 'glossary'}>
            <GlossaryPanel />
          </div>
          <div hidden={tab !== 'server'}>
            <ServerPanel />
          </div>
          <div hidden={tab !== 'sync'}>
            <SyncPanel />
          </div>

          <footer className="status">Built with PLaMo</footer>
        </main>
      </GlossaryProvider>
    </TranslatorProvider>
  )
}
