/**
 * 「読みやすい表示」の記事を表示する。上から順に、画面の幅で折り返して読める。
 */

import type { CSSProperties, ReactNode } from 'react'
import { splitByTags } from '../math/placeholders.ts'
import type { ReaderBlock, ReaderDocument, ReaderImageBlock, ReaderTextBlock } from './types.ts'

const IMAGE_LABELS: Record<ReaderImageBlock['kind'], string> = { figure: '図', table: '表', formula: '数式', algorithm: 'アルゴリズム' }

/** 文章を、文字と、文中の数式の画像に分けて並べる。 */
function inline(block: ReaderTextBlock): ReactNode[] {
  const math = new Map(block.math.map((item) => [item.id, item]))
  const nodes: ReactNode[] = []
  splitByTags(block.text).forEach((segment, index) => {
    if (segment.type === 'text') {
      nodes.push(segment.text)
      return
    }
    const item = math.get(segment.id)
    if (!item) return
    const parts = item.parts.filter((part) => part.src)
    // 画像が無い場合は、PDF から読み取った文字で代える。
    if (parts.length === 0) {
      nodes.push(item.text)
      return
    }
    parts.forEach((part, partIndex) => {
      const style: CSSProperties = { width: `${part.width}em`, height: `${part.height}em`, verticalAlign: `${-part.below}em` }
      nodes.push(<img key={`${index}-${partIndex}`} className="reader-math" src={part.src} alt={item.text} style={style} />)
    })
  })
  return nodes
}

function TextBlock({ block }: { block: ReaderTextBlock }) {
  const content = (
    <>
      {block.prefix && `${block.prefix} `}
      {inline(block)}
    </>
  )
  // 訳していない文章は、原文であることが分かるようにする。
  const className = `reader-${block.kind}${block.translated ? '' : ' reader-untranslated'}`
  const lang = block.translated ? undefined : 'en'
  if (block.kind === 'title') return <h1 className={className} lang={lang}>{content}</h1>
  if (block.kind === 'heading') return <h2 className={className} lang={lang}>{content}</h2>
  return <p className={className} lang={lang}>{content}</p>
}

function ImageBlock({ block }: { block: ReaderImageBlock }) {
  if (!block.src) return null
  // 幅は、もとのページの上での大きさ(ポイント)を、文字の大きさに対する長さに直して決める。画面より広い場合は、画面の幅に縮む。
  return (
    <figure className={`reader-image reader-image-${block.kind}`}>
      <img src={block.src} alt={`${IMAGE_LABELS[block.kind]}(${block.page} ページ)`} style={{ width: `${block.width / 10}em` }} loading="lazy" />
    </figure>
  )
}

function Block({ block }: { block: ReaderBlock }) {
  return block.type === 'text' ? <TextBlock block={block} /> : <ImageBlock block={block} />
}

export function ReaderView({ document }: { document: ReaderDocument }) {
  return (
    <article className="reader">
      {document.blocks.map((block, index) => (
        <Block key={index} block={block} />
      ))}
    </article>
  )
}
