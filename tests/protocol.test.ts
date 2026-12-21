import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { closeSync, createReadStream, createWriteStream, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { x25519 } from '@noble/curves/ed25519.js'
import { createDidIdentity, didSignerFromCryptoKey, signDelegation } from '@tik-choco/mistseed/identity/core'
import {
  Channel, ClientHello, decode, did, encode, fingerprint, object, pairPsk, parseWire, roomFor, transcript,
  streamView, utf8, wireBytes, type Frame, type Wire,
} from '../src/protocol'
import { consumeShareLink, openShareFrame, shareAccess, shareRequest } from '../src/share-protocol'

interface Vector {
  clientId: string; clientPrivate: string; clientPublic: string; code: string; fingerprint: string; hash: string
  pairSecret: string; privateRoom: string; proof: Record<string, string>; psk: string; room: string; sas: string
  sealed: { seq: number; ciphertext: string }; serverDid: string; serverId: string; serverPublic: string; shared: string
  timeMs: number
  stream: Frame[]
}

const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '../cli')
const fixture = ['run', '--quiet', '--locked', '--example', 'protocol_fixture']
const cargoError: NodeJS.ErrnoException | undefined = spawnSync('cargo', ['--version'], { stdio: 'ignore' }).error
const cargoMissing = cargoError?.code === 'ENOENT'
const skipRust = cargoMissing && process.env.LIVETAIL_REQUIRE_RUST !== '1'
let scratch: string
let vector: Vector

function openFifo(name: string) {
  const path = join(scratch, name)
  execFileSync('mkfifo', [path], { stdio: 'inherit' })
  const anchor = openSync(path, 'r+')
  try {
    return { read: openSync(path, 'r'), write: openSync(path, 'w') }
  } finally {
    closeSync(anchor)
  }
}

test('normalizes pairing separators and rejects vertical tabs', async () => {
  expect(await pairPsk('0123\t4567\n89ab\r\f -cdef')).toEqual(await pairPsk('0123-4567-89AB-CDEF'))
  expect(() => pairPsk('0123\v4567-89AB-CDEF')).toThrow('pairing code')
})

if (skipRust) console.warn('Skipping Rust interoperability tests because cargo is unavailable on PATH.')

describe.skipIf(skipRust)('Livetail protocol v1 Rust interoperability', () => {
  beforeAll(() => {
    if (cargoMissing) throw new Error('Rust interoperability tests require cargo on PATH.')
    scratch = mkdtempSync(join(tmpdir(), 'livetail-protocol-'))
    const path = join(scratch, 'vectors.json')
    const stdout = openSync(path, 'w')
    try {
      // Explicit files and FIFOs keep Node's stdio sockets out of these Unix-only tests.
      execFileSync('cargo', [...fixture, 'vectors'], { cwd, stdio: ['ignore', stdout, 'inherit'] })
      vector = JSON.parse(readFileSync(path, 'utf8')) as Vector
    } finally {
      closeSync(stdout)
    }
  }, 180_000)

  afterAll(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }) })

  test('matches the Rust fixture and rejects modifications and replay', async () => {
    const psk = await pairPsk(vector.code.toLowerCase())
    expect(encode(psk)).toBe(vector.psk)
    expect(await roomFor(psk, true)).toBe(vector.room)
    const client = decode(vector.clientPublic, 32)
    const server = decode(vector.serverPublic, 32)
    const hash = await transcript(vector.room, vector.clientId, vector.serverId, client, server)
    expect(encode(hash)).toBe(vector.hash)
    const dh = new Uint8Array(x25519.getSharedSecret(decode(vector.clientPrivate), server))
    expect(encode(dh)).toBe(vector.shared)
    const session = await Channel.derive(dh, psk, hash, 'client')
    expect(session.sas).toBe(vector.sas)
    expect(encode(session.pairSecret)).toBe(vector.pairSecret)
    expect(await roomFor(session.pairSecret, false)).toBe(vector.privateRoom)
    const changed = decode(vector.sealed.ciphertext)
    changed[0] ^= 1
    await expect(session.open({ seq: 1, ciphertext: vector.sealed.ciphertext })).rejects.toThrow('counter')
    await expect(session.open({ seq: 0, ciphertext: encode(changed) })).rejects.toThrow()
    const proof = await session.open(vector.sealed)
    expect(proof).toEqual(vector.proof)
    const key = await session.verify(proof)
    expect(did(key)).toBe(vector.serverDid)
    expect(await fingerprint(key)).toBe(vector.fingerprint)
    await expect(session.open(vector.sealed)).rejects.toThrow('counter')
    const wrong = await Channel.derive(dh, await pairPsk('1123-4567-89AB-CDEF'), hash, 'client')
    await expect(wrong.open(vector.sealed)).rejects.toThrow()
  })

  test('reads the Rust replay boundary across a view update and an empty final batch', async () => {
    const client = await Channel.derive(decode(vector.shared), decode(vector.psk), decode(vector.hash), 'client')
    await client.open(vector.sealed)
    const raw = object(await client.open(vector.stream[0]))
    expect(raw).toMatchObject({ requests: true, attachments: { max_bytes: 25 * 1024 * 1024, max_files: 10 } })
    const initial = streamView(raw)!
    expect(initial.cursor).toEqual({ stream: 'fixture-stream', cursor: 3 })
    expect(initial.replayUntil).toBe(5)
    expect(streamView({ ...raw, replay_until: undefined })?.replayUntil).toBeUndefined()
    expect(streamView({ ...raw, replay_until: 3 })?.replayUntil).toBe(3)
    expect(() => streamView({ ...raw, replay_until: 2 })).toThrow('Invalid replay cursor')
    const batch = object(await client.open(vector.stream[1]))
    const cursor = { ...initial.cursor, cursor: Number(batch.cursor) }
    const update = object(await client.open(vector.stream[2]))
    expect(() => streamView(update)).toThrow('before stream initialization')
    expect(streamView({ ...update, stream: 'other', cursor: 99, gap: true }, cursor)).toEqual({
      settings: { panels: [{ kind: 'latest', title: 'Recent jobs' }] },
      cursor, gap: false, initial: false,
    })
    expect(await client.open(vector.stream[3])).toEqual({ t: 'events', cursor: initial.replayUntil, events: [] })
    expect(await client.open(vector.stream[4])).toEqual({ t: 'chunk_ack', id: 'u1', offset: 11264 })
    expect(await client.open(vector.stream[5])).toEqual({ t: 'upload_state', id: 'u1', ok: true, offset: 12000 })
  })

  test.each(['leaf only', 'valid', 'clock skew', 'expired', 'future', 'wrong leaf', 'tampered'] as const)(
    'performs a fresh TypeScript to Rust handshake over stdio with delegation case %s', async (scenario) => {
      const keys = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair
      const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))
      const leaf = did(publicKey)
      const root = await createDidIdentity()
      const minute = 60_000
      const offsets: Partial<Record<typeof scenario, number>> = {
        expired: -6 * minute, 'clock skew': 5 * minute, future: 5 * minute + 1,
      }
      const issued = vector.timeMs + (offsets[scenario] ?? 0)
      const delegation = scenario === 'leaf only' ? undefined
        : await signDelegation(root, scenario === 'wrong leaf' ? vector.serverDid : leaf, { now: issued, ttlMs: minute - 1 })
      if (scenario === 'tampered' && delegation) delegation.exp = new Date(issued + minute).toISOString()
      const { sign } = didSignerFromCryptoKey(leaf, keys.privateKey)
      const signer = {
        publicKey,
        sign: async (input: Uint8Array) => new Uint8Array(await sign(input)),
        delegation: async () => delegation,
      }
      const args = [...fixture]
      if (scenario === 'valid' || scenario === 'clock skew') args.push('--', root.did)
      const stdin = openFifo(scenario + '-in')
      const stdout = openFifo(scenario + '-out')
      const errors = join(scratch, scenario + '-stderr')
      const stderr = openSync(errors, 'w')
      const child = spawn('cargo', args, { cwd, stdio: [stdin.read, stdout.write, stderr] })
      closeSync(stdin.read)
      closeSync(stdout.write)
      closeSync(stderr)
      const input = createWriteStream('', { fd: stdin.write })
      const output = createReadStream('', { fd: stdout.read })
      const reader = createInterface({ input: output })
      const lines = reader[Symbol.asyncIterator]()
      const exited = new Promise<number | null>((resolve, reject) => {
        child.on('error', reject)
        child.on('close', resolve)
      })
      // Keep startup errors observable even if the line stream ends first.
      void exited.catch(() => undefined)
      const send = (wire: Wire) => input.write(new TextDecoder().decode(wireBytes(wire)) + '\n')
      const receive = async () => {
        const next = await lines.next()
        if (next.done) throw new Error(readFileSync(errors, 'utf8') || 'Rust fixture closed its output')
        return parseWire(utf8.encode(next.value))
      }
      try {
        const psk = await pairPsk(vector.code)
        const hello = await ClientHello.create()
        send({ t: 'hello', key: encode(hello.key) })
        const response = await receive()
        if (response.t !== 'response') throw new Error('Expected Rust handshake response')
        const result = await hello.finish(vector.room, vector.clientId, vector.serverId, psk, response, signer, vector.serverDid)
        expect(result.remoteDid).toBe(vector.serverDid)
        send({ t: 'finish', frame: result.finish })
        send({ t: 'sealed', frame: await result.channel.seal({ t: 'approve', allow: true }) })
        for (const kind of ['approve', 'paired']) {
          const record = await receive()
          if (record.t !== 'sealed') throw new Error('Expected encrypted Rust record')
          expect(object(await result.channel.open(record.frame)).t).toBe(kind)
        }
        send({ t: 'sealed', frame: await result.channel.seal({ t: 'stored' }) })
        input.end()
        const status = await exited
        expect(status, readFileSync(errors, 'utf8')).toBe(0)
      } finally {
        reader.close()
        input.destroy()
        output.destroy()
        child.kill()
      }
    }, 180_000,
  )

  test('authenticates Rust shared broadcasts and a browser join over stdio', async () => {
    const stdin = openFifo('shared-in')
    const stdout = openFifo('shared-out')
    const child = spawn('cargo', [...fixture, 'shared'], { cwd, stdio: [stdin.read, stdout.write, 'inherit'] })
    closeSync(stdin.read)
    closeSync(stdout.write)
    const input = createWriteStream('', { fd: stdin.write })
    const output = createReadStream('', { fd: stdout.read })
    const reader = createInterface({ input: output })
    const lines = reader[Symbol.asyncIterator]()
    const exited = new Promise<number | null>((resolve, reject) => {
      child.on('error', reject)
      child.on('close', resolve)
    })
    void exited.catch(() => undefined)
    try {
      const next = await lines.next()
      if (next.done) throw new Error('Rust fixture closed its output')
      const { invite, head } = JSON.parse(next.value) as { invite: string; head: string }
      const accessLink = consumeShareLink(new URL(invite), history)
      if (!accessLink || accessLink === 'invalid') throw new Error('Expected a shared invite')
      const access = await shareAccess(accessLink)
      const frame = decode(head)
      const host = 'fixture-server'
      expect(await openShareFrame(access, host, frame)).toMatchObject({ t: 'head', stream: 'fixture-stream', head: 4 })
      await expect(openShareFrame(access, 'different-host', frame)).rejects.toThrow('signature')
      const packet = JSON.parse(new TextDecoder().decode(frame)) as { ciphertext: string }
      const bytes = decode(packet.ciphertext)
      bytes[0] ^= 1
      packet.ciphertext = encode(bytes)
      await expect(openShareFrame(access, host, utf8.encode(JSON.stringify(packet)))).rejects.toThrow('signature')
      const session = encode(new Uint8Array(16).fill(5))
      const join = await shareRequest(access, 'fixture-client', { t: 'join', session, seq: 2, beacon: 1 })
      input.end(new TextDecoder().decode(join) + '\n')
      const response = await lines.next()
      if (response.done) throw new Error('Rust fixture closed its output')
      expect(await openShareFrame(access, host, decode(response.value))).toEqual({ t: 'presence', session, request: 2, accepted: true })
      expect(await exited).toBe(0)
    } finally {
      reader.close()
      input.destroy()
      output.destroy()
      child.kill()
    }
  }, 180_000)
})
