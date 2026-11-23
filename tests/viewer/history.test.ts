import { describe, expect, it } from 'vitest'
import { cleanMetadataTitle, cleanTitle, displayName, formatBytes, formatTime, MAX_HISTORY, overflowIds, sortEntries } from '../../src/viewer/history.ts'
import type { HistoryEntry } from '../../src/viewer/history.ts'

function entry(id: string, openedAt: number): HistoryEntry {
  return { id, name: `${id}.pdf`, pages: 10, bytes: 1000, openedAt }
}

describe('sortEntries', () => {
  it('最後に開いた時刻の新しい順に並べる', () => {
    const sorted = sortEntries([entry('a', 10), entry('b', 30), entry('c', 20)])
    expect(sorted.map((item) => item.id)).toEqual(['b', 'c', 'a'])
  })

  it('渡した並びは変えない', () => {
    const entries = [entry('a', 10), entry('b', 30)]
    sortEntries(entries)
    expect(entries.map((item) => item.id)).toEqual(['a', 'b'])
  })
})

describe('overflowIds', () => {
  it('上限以下なら、何も消さない', () => {
    expect(overflowIds([entry('a', 10), entry('b', 30)], 2)).toEqual([])
  })

  it('上限を超えた分を、古いものから選ぶ', () => {
    expect(overflowIds([entry('a', 10), entry('b', 30), entry('c', 20), entry('d', 5)], 2)).toEqual(['a', 'd'])
  })

  it('既定の上限は MAX_HISTORY', () => {
    const entries = Array.from({ length: MAX_HISTORY + 1 }, (_, index) => entry(`e${index}`, index))
    expect(overflowIds(entries)).toEqual(['e0'])
  })
})

describe('formatBytes', () => {
  it('1 MB 以上は MB、それ未満は KB で表す', () => {
    expect(formatBytes(2_215_244)).toBe('2.2 MB')
    expect(formatBytes(1_000_000)).toBe('1.0 MB')
    expect(formatBytes(512_400)).toBe('512 KB')
    expect(formatBytes(200)).toBe('1 KB')
  })
})

describe('formatTime', () => {
  it('年月日と、時刻を表す', () => {
    expect(formatTime(new Date(2026, 10, 7, 9, 5).getTime())).toBe('2026/11/7 09:05')
  })
})

describe('cleanTitle', () => {
  it('数式の目印と、末尾の脚注の記号を除く', () => {
    expect(cleanTitle('Scaling  laws for <m1> models ∗')).toBe('Scaling laws for models')
    expect(cleanTitle('A Study of Things†')).toBe('A Study of Things')
  })

  it('語が残らない場合は null', () => {
    expect(cleanTitle('<m1> 12')).toBeNull()
    expect(cleanTitle('')).toBeNull()
  })
})

describe('cleanMetadataTitle', () => {
  it('題名らしい文字列は、そのまま使う', () => {
    expect(cleanMetadataTitle('Reasoning about molecules')).toBe('Reasoning about molecules')
  })

  it('ファイルの名前や、作ったソフトの名前は使わない', () => {
    expect(cleanMetadataTitle('Microsoft Word - draft v3')).toBeNull()
    expect(cleanMetadataTitle('paper_final.pdf')).toBeNull()
    expect(cleanMetadataTitle('main.tex')).toBeNull()
    expect(cleanMetadataTitle('jacs.6c12123')).toBeNull()
    expect(cleanMetadataTitle(undefined)).toBeNull()
  })
})

describe('displayName', () => {
  it('題名が分かっていれば題名、分からなければファイルの名前', () => {
    expect(displayName({ ...entry('a', 1), title: 'A Paper Title' })).toBe('A Paper Title')
    expect(displayName(entry('a', 1))).toBe('a.pdf')
  })
})
