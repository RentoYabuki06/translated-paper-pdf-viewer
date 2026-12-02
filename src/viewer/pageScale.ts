/**
 * ページの表示の倍率。決まった倍率のほかに、「幅に合わせる」を選べる。
 */

/** 表示の倍率の設定。fit は、ページの幅を、画面の幅に合わせる。 */
export type ScaleSetting = number | 'fit'

/** 選べる、決まった倍率。 */
export const SCALES = [1, 1.25, 1.5, 2]

/** 「幅に合わせる」のときの、倍率の下限と上限。 */
const MIN_FIT_SCALE = 0.25
const MAX_FIT_SCALE = 3
/** 原文と訳文を並べるときの、2 つのページの間隔(CSS の画素)。index.css の .page-row の gap と同じ値。 */
const ROW_GAP = 16
/** 画面の幅がこれ以下の場合は、スマホとみなして、「幅に合わせる」を既定にする(CSS の画素)。 */
export const NARROW_SCREEN_WIDTH = 768

/** はじめの設定。狭い画面では「幅に合わせる」、広い画面では 150%。 */
export function initialScaleSetting(screenWidth: number): ScaleSetting {
  return screenWidth <= NARROW_SCREEN_WIDTH ? 'fit' : 1.5
}

/**
 * 「幅に合わせる」のときの倍率を求める。
 * availableWidth は、ページを置ける幅(CSS の画素)。pageWidth は、ページの幅(ポイント)。
 * 原文と訳文を並べる場合は、2 ページと間隔が、幅に収まるようにする。
 * 幅が少し変わるたびに描き直さないよう、小数第 2 位までに切り捨てる。
 */
export function fitScale(availableWidth: number, pageWidth: number, sideBySide: boolean): number {
  if (!(availableWidth > 0) || !(pageWidth > 0)) return 1
  const scale = sideBySide ? (availableWidth - ROW_GAP) / (pageWidth * 2) : availableWidth / pageWidth
  return Math.min(MAX_FIT_SCALE, Math.max(MIN_FIT_SCALE, Math.floor(scale * 100) / 100))
}

/** 設定から、実際の倍率を求める。 */
export function resolveScale(setting: ScaleSetting, availableWidth: number, pageWidth: number, sideBySide: boolean): number {
  return setting === 'fit' ? fitScale(availableWidth, pageWidth, sideBySide) : setting
}
