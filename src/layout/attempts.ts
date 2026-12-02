/**
 * レイアウト検出の動かし方の候補と、試した記録。
 *
 * スマホでは、検出のモデルを読み込む途中で、メモリが足りずに、ブラウザがページごと閉じることがある。
 * ページが閉じると、エラーを受け取れない。そこで、試す前に「これから試す動かし方」をブラウザに書いておく。
 * 次に開いたときに、その記録が残っていれば、前回はその動かし方でページが閉じた、と分かる。
 * その動かし方は避けて、より軽い動かし方を試す。
 */

import type { LayoutBackend } from './types.ts'

/** 動かし方。threads は、CPU の計算に使うスレッドの数。null は、端末の CPU の数に合わせる。 */
export interface LayoutConfig {
  backend: LayoutBackend
  threads: number | null
}

/** どこまで進んだか。init は、モデルの取得と読み込み。detect は、最初のページの検出。 */
export type AttemptStage = 'init' | 'detect'

export interface Attempt {
  config: LayoutConfig
  stage: AttemptStage
}

export function configKey(config: LayoutConfig): string {
  return `${config.backend}:${config.threads ?? 'auto'}`
}

/** 動かし方を、画面に出す短い文字列にする。 */
export function describeConfig(config: LayoutConfig): string {
  const threads = config.threads === null ? '' : `、${config.threads} スレッド`
  return config.backend === 'webgpu' ? `WebGPU${threads}` : `WebAssembly${threads}`
}

/** iPhone と iPad のブラウザかどうか。iPad は、Mac と同じ名乗り方をするので、タッチの有無でも見分ける。 */
export function isAppleMobile(userAgent: string, maxTouchPoints: number): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
}

/**
 * 試す順に並べた、動かし方の候補。先頭は、利用者が選んだ計算の装置(preferred)を使う。
 *
 * パソコンでは、これまでどおり、CPU の数に合わせたスレッドで動かす。ページが閉じた場合に限り、軽い動かし方へ下げる。
 * iPhone と iPad では、はじめから 1 スレッドにする。複数スレッドでは、WebAssembly のメモリを端末の間で共有する形になり、
 * 大きな領域を先に確保するため、メモリが足りなくなりやすい。
 */
export function configLadder(preferred: LayoutBackend, appleMobile: boolean): LayoutConfig[] {
  const ladder: LayoutConfig[] = appleMobile
    ? [
        { backend: preferred, threads: 1 },
        { backend: 'wasm', threads: 1 },
      ]
    : [
        { backend: preferred, threads: null },
        { backend: preferred, threads: 1 },
        { backend: 'wasm', threads: 1 },
      ]
  const seen = new Set<string>()
  return ladder.filter((config) => {
    const key = configKey(config)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** 候補のうち、ページが閉じた記録が無い、最初のものを返す。すべて閉じた場合は null。 */
export function chooseConfig(ladder: readonly LayoutConfig[], crashed: readonly string[]): LayoutConfig | null {
  return ladder.find((config) => !crashed.includes(configKey(config))) ?? null
}

const ATTEMPT_KEY = 'layoutAttempt'
const CRASHED_KEY = 'layoutCrashed'

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // 書けない場合は、記録なしで動かす。
  }
}

/** ページが閉じた動かし方の一覧。 */
export function loadCrashed(): string[] {
  const stored = read<unknown>(CRASHED_KEY)
  return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string') : []
}

/** ページが閉じた記録を消す。もう一度、先頭の候補から試せるようにする。 */
export function clearCrashed(): void {
  write(CRASHED_KEY, null)
}

/** 「これから試す動かし方」を書く。段階が進んだときにも呼ぶ。 */
export function markAttempt(attempt: Attempt): void {
  write(ATTEMPT_KEY, attempt)
}

/** 試し終えた(ページが閉じなかった)ので、記録を消す。 */
export function clearAttempt(): void {
  write(ATTEMPT_KEY, null)
}

/**
 * 前回の「これから試す動かし方」が残っていれば、ページが閉じた動かし方として覚え、その記録を返す。
 * 残っていなければ null。
 */
export function takeCrashedAttempt(): Attempt | null {
  const attempt = read<Attempt>(ATTEMPT_KEY)
  if (!attempt || typeof attempt !== 'object' || !attempt.config) return null
  write(CRASHED_KEY, [...new Set([...loadCrashed(), configKey(attempt.config)])])
  clearAttempt()
  return attempt
}
