import './style.css'
import { jsonl } from './demo'
import { defaultRelays, LiveClient, readRelays } from './live'
import { type Event, fingerprint } from './protocol'
import { identity, listPairs, removePair, type Pair } from './store'
import { el, settingsFrom, type Panel } from './view'

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id)
  if (!node) throw new Error(`Missing element ${id}`)
  return node as T
}

const panels = element('panels')
const windowSelect = element<HTMLSelectElement>('window')
const file = element<HTMLInputElement>('log-file')
const mode = element<HTMLAnchorElement>('mode-link')
const note = element('notice')
const dialog = element<HTMLDialogElement>('pair-dialog')
const verification = element('verification')
const form = element<HTMLFormElement>('pair-form')
const code = element<HTMLInputElement>('code')
const relays = element<HTMLInputElement>('relays')
const approve = element<HTMLButtonElement>('approve')
const decline = element<HTMLButtonElement>('decline')
const pairNote = element('connection-note')
const status = element('status')
const pairList = element('pairs')
const dropZone = element('drop-zone')
const connect = element<HTMLButtonElement>('connect')
const maxEvents = 10_000
let demo = new URLSearchParams(location.search).has('demo')
let events: Event[] = []
let demoEnd: number | undefined
let settings = settingsFrom({})
let requested = false
let pairing = false
let pairs: Pair[] = []
let selected: string | undefined
let inputGeneration = 0

relays.value = defaultRelays.join(', ')
const definitions = Object.values(import.meta.glob<Panel>('./panels/*.ts', { eager: true, import: 'default' }))
const renderers = definitions.sort((a, b) => a.order - b.order).map((panel) => {
  const section = el('section', undefined, panel.wide ? 'panel wide' : 'panel')
  panels.append(section)
  return panel.mount(section)
})

function setStatus(text: string) {
  status.textContent = text
  status.classList.toggle('online', text === 'Connected')
  pairNote.textContent = text
}

function setNotice(text: string) {
  note.textContent = text
  note.hidden = !text
}

function redraw() {
  if (requested) return
  requested = true
  requestAnimationFrame(() => {
    requested = false
    const end = demoEnd ?? Date.now()
    const view = { settings, start: end - Number(windowSelect.value), end }
    for (const render of renderers) render(events, view)
  })
}

function changeMode(value: boolean) {
  demo = value
  const destination = new URL(location.href)
  if (value) destination.searchParams.set('demo', '')
  else destination.searchParams.delete('demo')
  history.replaceState(null, '', destination)
  mode.textContent = value ? 'Live mode' : 'Demo mode'
  mode.href = value ? location.pathname : '?demo'
  element('load').hidden = !value
  setStatus(value ? 'Demo mode' : 'Disconnected')
}

function resetEvents() {
  events = []
  settings = settingsFrom({})
  demoEnd = undefined
  setNotice('')
  redraw()
}

function endPairing() {
  pairing = false
  verification.hidden = true
  form.hidden = false
  code.value = ''
}

const live = new LiveClient({
  status(text) {
    setStatus(text)
    if (pairing && !['Finding host…', 'Waiting for both approvals'].includes(text)) endPairing()
  },
  check(peer, decide) {
    if (!pairing) return
    element('fingerprint').textContent = peer.fingerprint
    element('host-did').textContent = peer.did
    element('sas').textContent = peer.sas
    approve.disabled = decline.disabled = false
    approve.onclick = () => {
      approve.disabled = decline.disabled = true
      decide(true)
    }
    decline.onclick = () => {
      approve.disabled = decline.disabled = true
      decide(false)
    }
    verification.hidden = false
    form.hidden = true
    setStatus('Approval required')
  },
  paired(pair) {
    selected = pair.did
    endPairing()
    void refreshPairs()
    dialog.close()
  },
  view(value, _, gap) {
    settings = settingsFrom(value)
    if (gap) {
      events = []
      setNotice('Some events are no longer available. Showing retained history.')
    }
    redraw()
  },
  events(batch) {
    events = events.concat(batch).slice(-maxEvents)
    redraw()
  },
  removed(did) {
    void removePair(did).then(refreshPairs).catch(showError)
  },
})

function showError(error: unknown) {
  setStatus(error instanceof Error ? error.message : 'Operation failed')
}

async function refreshPairs() {
  try {
    pairs = await listPairs()
    drawPairs()
  } catch (error) {
    showError(error)
  }
}

function drawPairs() {
  pairList.replaceChildren()
  if (!pairs.length) pairList.append(el('li', 'No paired hosts.', 'muted'))
  for (const pair of pairs) {
    const row = el('li', undefined, 'pair-row')
    const name = el('span', pair.did, 'ellipsis')
    name.title = pair.did
    const open = el('button', 'Connect')
    open.type = 'button'
    open.disabled = pair.expires <= Date.now() / 1000
    if (open.disabled) open.textContent = 'Expired'
    open.addEventListener('click', () => {
      endPairing()
      inputGeneration++
      resetEvents()
      changeMode(false)
      selected = pair.did
      live.connect(pair)
      dialog.close()
    })
    const remove = el('button', 'Remove')
    remove.type = 'button'
    remove.addEventListener('click', () => {
      remove.disabled = true
      void removePair(pair.did).then(async () => {
        if (selected === pair.did) {
          if (!live.revoke(pair.did)) {
            live.stop()
            setStatus('Pair removed locally')
          }
          selected = undefined
          resetEvents()
        }
        await refreshPairs()
      }).catch((error: unknown) => {
        remove.disabled = false
        showError(error)
      })
    })
    row.append(name, open, remove)
    pairList.append(row)
  }
}

connect.addEventListener('click', () => {
  void refreshPairs()
  dialog.showModal()
})
element('dialog-close').addEventListener('click', () => dialog.close())
dialog.addEventListener('close', () => {
  if (pairing) {
    live.stop()
    endPairing()
    setStatus('Pairing cancelled')
  }
})
form.addEventListener('submit', (event) => {
  event.preventDefault()
  try {
    const urls = readRelays(relays.value)
    const invite = code.value
    inputGeneration++
    resetEvents()
    changeMode(false)
    selected = undefined
    pairing = true
    code.value = ''
    form.hidden = true
    element('browser-fingerprint').textContent = ''
    void identity().then((signer) => fingerprint(signer.publicKey)).then((value) => {
      element('browser-fingerprint').textContent = value
    }).catch(() => undefined)
    live.pair(invite, urls)
  } catch (error) {
    showError(error)
  }
})

function displayDemo(text: string, source: string) {
  const parsed = jsonl(text)
  events = parsed.events.slice(-maxEvents)
  demoEnd = events.reduce((end, item) => Math.max(end, item.at), 0) || Date.now()
  setNotice(parsed.skipped ? `${source} · ${parsed.skipped} invalid lines skipped` : source)
  redraw()
}

async function loadSample() {
  const generation = ++inputGeneration
  const sample = await import('./sample.jsonl?raw')
  if (generation === inputGeneration && demo) displayDemo(sample.default, 'Fictional sample · Drop a JSONL file to view it locally')
}

async function loadFile(blob: File) {
  const generation = ++inputGeneration
  try {
    if (blob.size > 32 * 1024 * 1024) throw new Error('Choose a JSONL file up to 32 MiB')
    const contents = await blob.text()
    if (generation === inputGeneration && demo) displayDemo(contents, blob.name)
  } catch (error) {
    setNotice(error instanceof Error ? error.message : 'Could not open the file')
  } finally {
    file.value = ''
  }
}

mode.addEventListener('click', (event) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  live.stop()
  endPairing()
  selected = undefined
  inputGeneration++
  resetEvents()
  changeMode(!demo)
  if (demo) void loadSample().catch(showError)
})
file.addEventListener('change', () => {
  const blob = file.files?.[0]
  if (blob && demo) void loadFile(blob)
})
windowSelect.addEventListener('change', redraw)
dropZone.addEventListener('dragover', (event) => {
  if (demo && event.dataTransfer?.types.includes('Files')) {
    event.preventDefault()
    dropZone.classList.add('dragging')
  }
})
dropZone.addEventListener('dragleave', (event) => {
  if (!(event.relatedTarget instanceof Node) || !dropZone.contains(event.relatedTarget)) dropZone.classList.remove('dragging')
})
dropZone.addEventListener('drop', (event) => {
  if (!demo) return
  event.preventDefault()
  dropZone.classList.remove('dragging')
  const blob = event.dataTransfer?.files[0]
  if (blob) void loadFile(blob)
})
changeMode(demo)
redraw()
if (demo) void loadSample().catch(showError)
setInterval(() => { if (!demo && events.length) redraw() }, 5_000)
