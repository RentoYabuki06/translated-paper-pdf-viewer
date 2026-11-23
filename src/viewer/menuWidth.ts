/**
 * メニューの横幅。右端をドラッグして変えた幅を、ブラウザの localStorage に保存する。
 */

/** はじめの横幅(CSS の画素)。 */
export const DEFAULT_MENU_WIDTH = 304
/** 横幅の下限と上限(CSS の画素)。上限は、画面の幅の 85% を超えない。 */
export const MIN_MENU_WIDTH = 220
export const MAX_MENU_WIDTH = 720
const VIEWPORT_RATIO = 0.85
/** 矢印キーを 1 回押したときに変える幅(CSS の画素)。 */
export const MENU_WIDTH_STEP = 16

const STORAGE_KEY = 'translated-paper-pdf-viewer-menu-width'

/** 画面の幅に対する、横幅の上限。 */
export function maxMenuWidth(viewportWidth: number): number {
  return Math.max(MIN_MENU_WIDTH, Math.min(MAX_MENU_WIDTH, Math.floor(viewportWidth * VIEWPORT_RATIO)))
}

/** 横幅を、下限と上限の間に収める。数として読めない値は、はじめの横幅にする。 */
export function clampMenuWidth(width: number, viewportWidth: number): number {
  if (!Number.isFinite(width)) return Math.min(DEFAULT_MENU_WIDTH, maxMenuWidth(viewportWidth))
  return Math.round(Math.min(maxMenuWidth(viewportWidth), Math.max(MIN_MENU_WIDTH, width)))
}

/** 保存してある横幅を読む。無い場合と、読めない場合は、はじめの横幅。 */
export function loadMenuWidth(): number {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored !== null) return clampMenuWidth(Number(stored), window.innerWidth)
  } catch {
    // localStorage が使えない場合は、はじめの横幅を使う。
  }
  return clampMenuWidth(DEFAULT_MENU_WIDTH, window.innerWidth)
}

export function saveMenuWidth(width: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(width))
  } catch {
    // 保存できなくても、表示は続ける。
  }
}
