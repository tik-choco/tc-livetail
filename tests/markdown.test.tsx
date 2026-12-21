import { render } from 'preact'
import { afterEach, expect, test } from 'vitest'
import { Markdown } from '../src/lib/markdown'

afterEach(() => render(null, document.body))

function mount(text: string) {
  render(<Markdown text={text} class="answer" />, document.body)
  return document.querySelector('.md.answer')!
}

test('renders headings, CRLF line breaks, paragraphs, and horizontal rules', () => {
  const root = mount('# Title\r\n###### Detail\r\n\r\nFirst line\r\nSecond line\r\n\r\nAnother paragraph\r\n\r\n---\r\n***\r\n___')
  expect(root.querySelector('.md-h1 strong')?.textContent).toBe('Title')
  expect(root.querySelector('.md-h6 strong')?.textContent).toBe('Detail')
  expect(root.querySelector('h1, h6')).toBeNull()
  expect(root.querySelectorAll('p')).toHaveLength(4)
  expect(root.querySelector('p br')?.nextSibling?.textContent).toBe('Second line')
  expect(root.querySelectorAll('hr')).toHaveLength(3)
})

test('renders emphasis, strikethrough, and variable-length code spans', () => {
  const root = mount('**strong and *nested*** __also strong__ _italic_ ~~removed~~ `a_b` ``a`b`` `**code**` snake_case a_b_c \\*literal\\* **open')
  expect([...root.querySelectorAll('strong')].map((node) => node.textContent)).toEqual(['strong and nested', 'also strong'])
  expect([...root.querySelectorAll('em')].map((node) => node.textContent)).toEqual(['nested', 'italic'])
  expect(root.querySelector('del')?.textContent).toBe('removed')
  expect([...root.querySelectorAll('code')].map((node) => node.textContent)).toEqual(['a_b', 'a`b', '**code**'])
  expect(root.textContent).toContain('snake_case a_b_c *literal* **open')
})

test('keeps code in backtick and tilde fences literal and preserves indentation', () => {
  const root = mount('```ts\n  **code**\n```\n\n~~~~sh other\n~~~\n<a>\n~~~~')
  const codes = [...root.querySelectorAll('pre > code')]
  expect(codes.map((node) => node.getAttribute('data-lang'))).toEqual(['ts', 'sh'])
  expect(codes.map((node) => node.textContent)).toEqual(['  **code**', '~~~\n<a>'])
  expect(root.querySelector('a, strong')).toBeNull()
})

test('renders nested lists, list continuation lines, ordered starts, and disabled task boxes', () => {
  const root = mount('- Parent\n  continuation\n  + [x] Done\n  + [ ] Pending\n- Sibling\n\n5) First\n6) Second\n\n0. Zero')
  expect(root.querySelectorAll(':scope > ul > li')).toHaveLength(2)
  expect(root.querySelector('ul > li > p > br')?.nextSibling?.textContent).toBe('continuation')
  expect(root.querySelectorAll('ul > li > ul > li')).toHaveLength(2)
  const boxes = [...root.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]
  expect(boxes.map(({ checked, disabled }) => [checked, disabled])).toEqual([[true, true], [false, true]])
  expect([...root.querySelectorAll('ol')].map((node) => node.getAttribute('start'))).toEqual(['5', '0'])
  expect(root.querySelectorAll('ol[start="5"] > li')).toHaveLength(2)
})

test('renders a table with alignment, inline content, escaped pipes, and empty cells', () => {
  const root = mount('| Left | Middle | Right | Default |\n| :--- | :-: | ---: | --- |\n| **A** | B\\|C | D | E |\n| F |')
  const table = root.querySelector('.md-table > table')!
  expect([...table.querySelectorAll<HTMLElement>('th')].map((cell) => cell.style.textAlign || '')).toEqual(['left', 'center', 'right', ''])
  expect(table.querySelector('td strong')?.textContent).toBe('A')
  expect([...table.querySelectorAll('tbody tr:first-child td')].map((cell) => cell.textContent)).toEqual(['A', 'B|C', 'D', 'E'])
  expect(table.querySelector('tbody tr:last-child td:last-child')?.textContent).toBe('')
})

test('parses block markup recursively inside quotes', () => {
  const root = mount('> ## Title\n>\n> - Item\n>\n> > Inner\n\nOutside')
  expect(root.querySelector('blockquote > .md-h2')?.textContent).toBe('Title')
  expect(root.querySelector('blockquote > ul li')?.textContent).toBe('Item')
  expect(root.querySelector('blockquote blockquote p')?.textContent).toBe('Inner')
  expect(root.querySelector(':scope > p')?.textContent).toBe('Outside')
})

test('links allowed URLs, keeps surrounding punctuation, and displays images as alt-text links', () => {
  const root = mount('[site](http://example.test) [mail](mailto:a@example.test) <https://example.test/a> (https://example.test/(b)). ![**alt**](https://example.test/img)')
  const links = [...root.querySelectorAll('a')]
  expect(links.map((link) => [link.getAttribute('href'), link.textContent])).toEqual([
    ['http://example.test', 'site'], ['mailto:a@example.test', 'mail'], ['https://example.test/a', 'https://example.test/a'],
    ['https://example.test/(b)', 'https://example.test/(b)'], ['https://example.test/img', 'alt'],
  ])
  expect(links[3].nextSibling?.textContent).toBe('). ')
  expect(links.every((link) => link.target === '_blank' && link.rel === 'noopener noreferrer')).toBe(true)
  expect(root.querySelector('img')).toBeNull()
})

test('keeps unsafe URLs, raw HTML, and unclosed constructs as text', () => {
  const first = '[click](javascript:alert(1)) ![alt](data:image/png,x) [relative](/page) <img src="https://example.test/a" title="**raw**"> **open'
  const link = '[unfinished](https://example.test'
  const fence = '```js\n**literal**\n<img src=x>'
  const root = mount(`${first}\n\n${link}\n\n${fence}`)
  expect([...root.querySelectorAll('p')].map((p) => p.textContent)).toEqual([first, link, fence.replaceAll('\n', '')])
  expect(root.querySelector('a, img, strong, pre')).toBeNull()
})

test('handles long runs of unmatched delimiters and deep quotes', () => {
  const text = '[link]('.repeat(10_000) + 'x'
  const root = mount(`${text}\n\n${'> '.repeat(10_000)}end`)
  expect(root.querySelector(':scope > p')?.textContent).toBe(text)
  expect(root.querySelector('blockquote')?.textContent?.endsWith('end')).toBe(true)
})
