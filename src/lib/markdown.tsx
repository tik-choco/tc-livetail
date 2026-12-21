import { Fragment, type ComponentChildren } from 'preact'

type Inline =
  | string
  | { kind: 'break' }
  | { kind: 'code'; text: string }
  | { kind: 'strong' | 'em' | 'del'; children: Inline[] }
  | { kind: 'link'; href: string; children: Inline[]; image: boolean }

type Align = 'left' | 'right' | 'center' | undefined
type ListItem = { checked?: boolean; blocks: Block[] }
type Block =
  | { kind: 'paragraph'; children: Inline[] }
  | { kind: 'heading'; level: number; children: Inline[] }
  | { kind: 'code'; text: string; language?: string }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'list'; start?: number; items: ListItem[] }
  | { kind: 'rule' }
  | { kind: 'table'; align: Align[]; header: Inline[][]; rows: Inline[][][] }

type Frame = { marker: string; start: number; children: Inline[] }

// Bound the depth of both the parsed tree and the rendered DOM.
const maxDepth = 32
const punctuation = /[\p{P}\p{S}]/u
const escape = /[!-/:-@[-`{-~]/
const escaped = (source: string, at: number) => source[at] === '\\' && escape.test(source[at + 1] ?? '')
const space = (character: string) => !character || /\s/.test(character)

function safeHref(url: string) {
  if (!/^(?:https?|mailto):/i.test(url) || /\s/.test(url)) return
  try {
    new URL(url)
    return url
  } catch {
    return
  }
}

// Index closing delimiters once so malformed spans do not repeatedly scan the rest of the input.
function inlineEnds(source: string) {
  const ticks = new Map<number, number>()
  const lastRun = new Map<number, number>()
  for (const run of [...source.matchAll(/`+/g)].reverse()) {
    const start = run.index
    const length = run[0].length
    const next = lastRun.get(length)
    if (next !== undefined) ticks.set(start, next)
    if (source[start - 1] === '\\' && length > 1) {
      const afterEscape = lastRun.get(length - 1)
      if (afterEscape !== undefined) ticks.set(start + 1, afterEscape)
    }
    lastRun.set(length, start)
  }

  const parens = new Map<number, number>()
  const openings: number[] = []
  for (let at = 0; at < source.length; at++) {
    if (escaped(source, at)) at++
    else if (source[at] === '(') openings.push(at)
    else if (source[at] === ')' && openings.length) parens.set(openings.pop()!, at)
  }
  return { ticks, parens }
}

function bareUrlEnd(url: string) {
  let parens = 0
  let braces = 0
  for (const character of url) {
    if (character === '(') parens++
    if (character === ')') parens--
    if (character === '{') braces++
    if (character === '}') braces--
  }
  let end = url.length
  while (end > 0) {
    const last = url[end - 1]
    if (last === ')' && parens < 0) parens++
    else if (last === '}' && braces < 0) braces++
    else if (!/[.,!?;:…。、！？]/u.test(last)) break
    end--
  }
  return end
}

function parseInline(source: string): Inline[] {
  const { ticks, parens } = inlineEnds(source)
  const root: Frame = { marker: '', start: 0, children: [] }
  const frames = [root]
  const current = () => frames[frames.length - 1].children
  const angleLink = /<((?:https?:\/\/|mailto:)[^\s<>]+)>/iy
  const bareLink = /https?:\/\/(?:\[[0-9a-f:.]+\])?[^\s<>"'`*[\]]*/iy
  const angleDestination = /<([^\s<>]+)>[ \t]*\)/y
  const html = /<\/?[a-z][\w:-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/iy
  const lineEnd = /[^\n]*/y
  let literal = 0

  function flush(end: number) {
    if (literal < end) current().push(source.slice(literal, end))
  }
  function add(node: Inline, start: number, end: number) {
    flush(start)
    current().push(node)
    literal = end
    return end
  }
  function unwind() {
    const frame = frames.pop()!
    current().push(frame.marker)
    for (const child of frame.children) current().push(child)
  }

  for (let at = 0; at < source.length;) {
    const char = source[at]
    if (escaped(source, at)) {
      at = add(source[at + 1], at, at + 2)
      continue
    }
    if (char === '\n' || (char === '\\' && source[at + 1] === '\n')) {
      at = add({ kind: 'break' }, at, at + (char === '\n' ? 1 : 2))
      continue
    }
    if (char === '`') {
      let end = at + 1
      while (source[end] === char) end++
      const close = ticks.get(at)
      if (close !== undefined) {
        let code = source.slice(end, close).replaceAll('\n', ' ')
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1)
        at = add({ kind: 'code', text: code }, at, close + end - at)
      } else {
        at = end
      }
      continue
    }
    if (char === '<') {
      angleLink.lastIndex = at
      const angle = angleLink.exec(source)
      if (angle) {
        const href = safeHref(angle[1])
        at = add(href ? { kind: 'link', href, children: [href], image: false } : angle[0], at, at + angle[0].length)
        continue
      }
      html.lastIndex = at
      const tag = html.exec(source)
      if (tag) {
        flush(at)
        for (const part of literalLines(tag[0].split('\n'))) current().push(part)
        at += tag[0].length
        literal = at
        continue
      }
    }
    const marker = frames.at(-1)!.marker
    if ((char === 'h' || char === 'H') && (!/[\p{L}\p{N}_]/u.test(source[at - 1] ?? '')
      || (marker.startsWith('_') && at === literal))) {
      bareLink.lastIndex = at
      const bare = bareLink.exec(source)?.[0]
      if (bare) {
        let end = bareUrlEnd(bare)
        // Leave a closing emphasis or strike marker for the delimiter parser.
        if (marker[0] === '_' || marker[0] === '~') {
          for (let frame = frames.length - 1; frame > 0; frame--) {
            const delimiter = frames[frame].marker
            if (delimiter[0] !== marker[0] || !bare.endsWith(delimiter, end)) break
            end -= delimiter.length
          }
        }
        const href = safeHref(bare.slice(0, end))
        at = href ? add({ kind: 'link', href, children: [href], image: false }, at, at + end) : at + bare.length
        continue
      }
    }
    if (char === '[' || (char === '!' && source[at + 1] === '[')) {
      const marker = char === '[' ? '[' : '!['
      if (frames.length < maxDepth) {
        flush(at)
        frames.push({ marker, start: at, children: [] })
        literal = at + marker.length
      }
      at += marker.length
      continue
    }
    if (char === ']') {
      const bracket = frames.findLastIndex(({ marker }) => marker.endsWith('['))
      if (bracket > 0) {
        flush(at)
        while (frames.length - 1 > bracket) unwind()
        if (source[at + 1] === '(') {
          const frame = frames.pop()!
          const start = at + 2
          const close = parens.get(at + 1)
          angleDestination.lastIndex = start
          const angle = angleDestination.exec(source)
          if (angle || close !== undefined) {
            const end = angle ? start + angle[0].length : close! + 1
            const url = (angle?.[1] ?? source.slice(start, close).trim()).replace(/\\([!-/:-@[-`{-~])/g, '$1')
            const href = safeHref(url)
            current().push(href ? { kind: 'link', href, children: frame.children, image: frame.marker === '![' }
              : source.slice(frame.start, end))
            at = literal = end
            continue
          }
          lineEnd.lastIndex = start
          at = literal = start + lineEnd.exec(source)![0].length
          current().push(source.slice(frame.start, at))
          continue
        }
        unwind()
        literal = at
      }
    }
    if (char === '*' || char === '_' || char === '~') {
      let end = at + 1
      while (source[end] === char) end++
      const before = source[at - 1] ?? ''
      const after = source[end] ?? ''
      const left = !space(after) && (!punctuation.test(after) || space(before) || punctuation.test(before))
      const right = !space(before) && (!punctuation.test(before) || space(after) || punctuation.test(after))
      const canOpen = left && (char !== '_' || !right || punctuation.test(before))
      const canClose = right && (char !== '_' || !left || punctuation.test(after))
      const minWidth = char === '~' ? 2 : 1
      let start = at
      if (canClose) {
        while (end - start >= minWidth) {
          const match = frames.findLastIndex(({ marker }) => marker.endsWith('[')
            || (marker[0] === char && marker.length <= end - start))
          if (match < 0 || frames[match].marker[0] !== char) break
          flush(start)
          while (frames.length - 1 > match) unwind()
          const frame = frames.pop()!
          const kind = char === '~' ? 'del' : frame.marker.length === 2 ? 'strong' : 'em'
          current().push({ kind, children: frame.children })
          start += frame.marker.length
          literal = start
        }
      }
      if (canOpen) {
        while (end - start >= minWidth && frames.length < maxDepth) {
          const width = Math.min(2, end - start)
          flush(start)
          frames.push({ marker: char.repeat(width), start, children: [] })
          start += width
          literal = start
        }
      }
      at = end
      continue
    }
    at++
  }
  flush(source.length)
  while (frames.length > 1) unwind()
  return root.children
}

const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/
const fence = /^( {0,3})(`{3,}|~{3,})(.*)/
const quote = /^ {0,3}>[ \t]?/
const rule = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const list = /^( {0,3})([-+*]|\d{1,9}[.)])(?:([ \t]+)(.*)|$)/
const blank = (line: string) => /^[ \t]*$/.test(line)

function openingFence(line: string) {
  const match = fence.exec(line)
  if (match && (match[2][0] !== '`' || !match[3].includes('`'))) return match
}

function startsBlock(line: string) {
  return heading.test(line) || quote.test(line) || rule.test(line) || list.test(line) || !!openingFence(line)
}

function indentation(line: string, limit = Infinity, offset = 0) {
  let columns = offset
  while (columns < limit) {
    if (line[offset] === ' ') columns++
    else if (line[offset] === '\t') columns += 4 - columns % 4
    else break
    offset++
  }
  return { offset, columns }
}

function stripIndent(line: string, columns: number) {
  const indent = indentation(line, columns)
  return ' '.repeat(Math.max(0, indent.columns - columns)) + line.slice(indent.offset)
}

function listMarker(line: string) {
  const match = list.exec(line)
  if (!match || rule.test(line)) return
  const [, leading, marker, , text = ''] = match
  const prefix = leading.length + marker.length
  const padding = indentation(line, Infinity, prefix).columns - prefix
  return {
    type: marker.at(-1),
    start: marker.length > 1 ? Number(marker.slice(0, -1)) : undefined,
    indent: prefix + (padding >= 1 && padding <= 4 ? padding : 1),
    text: padding > 4 ? ' '.repeat(padding - 1) + text : text,
  }
}

function readList(lines: string[], at: number, first: NonNullable<ReturnType<typeof listMarker>>, depth: number) {
  const items: ListItem[] = []
  let marker: ReturnType<typeof listMarker> = first
  while (marker && marker.type === first.type) {
    const task = /^\[([ xX])\](?:[ \t]+|$)/.exec(marker.text)
    const content = [marker.text.slice(task?.[0].length ?? 0)]
    at++
    let lazy = !!content[0] && !startsBlock(content[0])
    while (at < lines.length) {
      const line = lines[at]
      if (blank(line)) {
        let next = at + 1
        while (next < lines.length && blank(lines[next])) next++
        if (next === lines.length || indentation(lines[next], marker.indent).columns < marker.indent) {
          at = next
          break
        }
        while (at < next) content.push(lines[at++])
        lazy = false
        continue
      }
      if (indentation(line, marker.indent).columns >= marker.indent) {
        const continuation = stripIndent(line, marker.indent)
        content.push(continuation)
        if (startsBlock(continuation)) lazy = false
      } else if (lazy && !startsBlock(line)) {
        content.push(line)
      } else {
        break
      }
      at++
    }
    items.push({ checked: task ? task[1] !== ' ' : undefined, blocks: parseBlocks(content, depth + 1) })
    marker = at < lines.length ? listMarker(lines[at]) : undefined
  }
  const block: Block = { kind: 'list', start: first.start, items }
  return { at, block }
}

function tableRow(line: string) {
  const cells: string[] = []
  const row = line.trim()
  let cell = ''
  let hasPipe = false
  let trailingPipe = false
  for (let at = 0; at < row.length; at++) {
    const char = row[at]
    if (char === '\\' && (row[at + 1] === '|' || row[at + 1] === '\\')) {
      cell += row[++at] === '|' ? '|' : '\\\\'
    } else if (char === '|') {
      if (at > 0) cells.push(cell.trim())
      cell = ''
      hasPipe = true
      trailingPipe = at === row.length - 1
    } else {
      cell += char
    }
  }
  if (!trailingPipe) cells.push(cell.trim())
  return { cells, hasPipe }
}

function readTable(lines: string[], at: number) {
  const next = lines[at + 1]
  if (!next || !/^[ \t|:-]+$/.test(next) || !next.includes('-')) return
  const header = tableRow(lines[at])
  const separator = tableRow(next)
  if ((!header.hasPipe && !separator.hasPipe) || header.cells.length !== separator.cells.length
    || !separator.cells.every((cell) => /^:?-+:?$/.test(cell))) return
  const align = separator.cells.map<Align>((cell) => cell.startsWith(':')
    ? cell.endsWith(':') ? 'center' : 'left'
    : cell.endsWith(':') ? 'right' : undefined)
  const rows: Inline[][][] = []
  at += 2
  while (at < lines.length && !blank(lines[at]) && !startsBlock(lines[at])) {
    const { cells } = tableRow(lines[at++])
    rows.push(align.map((_, index) => parseInline(cells[index] ?? '')))
  }
  const block: Block = { kind: 'table', align, header: header.cells.map(parseInline), rows }
  return { at, block }
}

function literalLines(lines: string[]): Inline[] {
  return lines.flatMap<Inline>((line, index) => index ? [{ kind: 'break' }, line] : [line])
}

function parseBlocks(lines: string[], depth: number): Block[] {
  if (depth >= maxDepth) return [{ kind: 'paragraph', children: literalLines(lines) }]
  const blocks: Block[] = []
  for (let at = 0; at < lines.length;) {
    const line = lines[at]
    if (blank(line)) {
      at++
      continue
    }
    const open = openingFence(line)
    if (open) {
      const [, indent, marker, info] = open
      let close = at + 1
      while (close < lines.length) {
        const end = fence.exec(lines[close])
        if (end && end[2][0] === marker[0] && end[2].length >= marker.length && blank(end[3])) break
        close++
      }
      if (close === lines.length) {
        blocks.push({ kind: 'paragraph', children: literalLines(lines.slice(at)) })
        break
      }
      const text = lines.slice(at + 1, close).map((line) => stripIndent(line, indent.length)).join('\n')
      blocks.push({ kind: 'code', text, language: info.trim().split(/\s+/, 1)[0] || undefined })
      at = close + 1
      continue
    }
    const title = heading.exec(line)
    if (title) {
      const text = (title[2] ?? '').trimEnd()
      let end = text.length
      while (end > 0 && text[end - 1] === '#') end--
      const content = end === text.length || (end > 0 && !space(text[end - 1])) ? text : text.slice(0, end).trimEnd()
      blocks.push({ kind: 'heading', level: title[1].length, children: parseInline(content) })
      at++
      continue
    }
    if (quote.test(line)) {
      const content = []
      while (at < lines.length && quote.test(lines[at])) content.push(lines[at++].replace(quote, ''))
      blocks.push({ kind: 'quote', blocks: parseBlocks(content, depth + 1) })
      continue
    }
    if (rule.test(line)) {
      blocks.push({ kind: 'rule' })
      at++
      continue
    }
    const marker = listMarker(line)
    const result = marker ? readList(lines, at, marker, depth) : readTable(lines, at)
    if (result) {
      blocks.push(result.block)
      at = result.at
      continue
    }
    const start = at++
    while (at < lines.length && !blank(lines[at]) && !startsBlock(lines[at])) at++
    blocks.push({ kind: 'paragraph', children: parseInline(lines.slice(start, at).join('\n')) })
  }
  return blocks
}

export function parseMarkdown(text: string): Block[] {
  return parseBlocks(text.replace(/\r\n?/g, '\n').split('\n'), 0)
}

function renderInline(nodes: Inline[], mode: 'normal' | 'label' | 'alt' = 'normal'): ComponentChildren {
  return nodes.map((node, index) => {
    if (typeof node === 'string') return node
    if (mode === 'alt') {
      if (node.kind === 'break') return ' '
      if (node.kind === 'code') return node.text
      return renderInline(node.children, 'alt')
    }
    switch (node.kind) {
      case 'break': return <br key={index} />
      case 'code': return <code key={index}>{node.text}</code>
      case 'strong': return <strong key={index}>{renderInline(node.children, mode)}</strong>
      case 'em': return <em key={index}>{renderInline(node.children, mode)}</em>
      case 'del': return <del key={index}>{renderInline(node.children, mode)}</del>
      case 'link': {
        const label = renderInline(node.children, node.image ? 'alt' : 'label')
        return mode === 'normal'
          ? <a key={index} href={node.href} target="_blank" rel="noopener noreferrer">{label}</a>
          : <Fragment key={index}>{label}</Fragment>
      }
    }
  })
}

function renderBlocks(blocks: Block[], task?: boolean): ComponentChildren {
  return blocks.map((block, index) => {
    switch (block.kind) {
      case 'paragraph': return <p key={index}>
        {index === 0 && task !== undefined && <input type="checkbox" checked={task} disabled />}
        {renderInline(block.children)}
      </p>
      case 'heading': return <p key={index} class={`md-h md-h${block.level}`}><strong>{renderInline(block.children)}</strong></p>
      case 'code': return <pre key={index}><code data-lang={block.language}>{block.text}</code></pre>
      case 'quote': return <blockquote key={index}>{renderBlocks(block.blocks)}</blockquote>
      case 'rule': return <hr key={index} />
      case 'list': {
        const Tag = block.start === undefined ? 'ul' : 'ol'
        return <Tag key={index} start={block.start}>{block.items.map(({ checked, blocks }, item) =>
          <li key={item} class={checked === undefined ? undefined : 'md-task'}>
            {checked !== undefined && blocks[0]?.kind !== 'paragraph' && <input type="checkbox" checked={checked} disabled />}
            {renderBlocks(blocks, checked)}
          </li>)}</Tag>
      }
      case 'table': return <div class="md-table" key={index}>
        <table>
          <thead><tr>{block.header.map((cell, column) =>
            <th key={column} style={{ textAlign: block.align[column] }}>{renderInline(cell)}</th>)}</tr></thead>
          {block.rows.length > 0 && <tbody>{block.rows.map((row, rowIndex) =>
            <tr key={rowIndex}>{row.map((cell, column) =>
              <td key={column} style={{ textAlign: block.align[column] }}>{renderInline(cell)}</td>)}</tr>)}</tbody>}
        </table>
      </div>
    }
  })
}

export function Markdown({ text, class: className }: { text: string; class?: string }) {
  return <div class={['md', className].filter(Boolean).join(' ')}>{renderBlocks(parseMarkdown(text))}</div>
}
