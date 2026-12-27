import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { closeSync, createReadStream, createWriteStream, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { x25519 } from '@noble/curves/ed25519.js'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import { createDidIdentity, didSignerFromCryptoKey, signDelegation } from '@tik-choco/mistseed/identity/core'
import {
  Channel, ClientHello, decode, did, encode, fingerprint, hybrid, object, pairPsk, parseWire, roomFor, transcript,
  streamView, utf8, wireBytes, type Frame, type Signer, type Wire,
} from '../src/protocol'
import { consumeShareLink, openShareFrame, shareAccess, shareRequest } from '../src/share-protocol'

interface Vector {
  clientId: string; clientPrivate: string; clientPublic: string; code: string; fingerprint: string; hash: string
  pairSecret: string; privateRoom: string; proof: Record<string, unknown>; psk: string; room: string; sas: string
  sealed: { seq: number; ciphertext: string }; serverDid: string; serverId: string; serverPublic: string; shared: string
  timeMs: number
  stream: Frame[]
  hybrid: {
    suite: string; kemSeed: string; kemKey: string; kemCiphertext: string; kemShared: string; hash: string
    proof: Record<string, unknown>; sealed: Frame; sas: string; pairSecret: string
  }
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

/** Runs the CLI's handshake code in a separate process and exchanges real wire packets with it. */
function startRust(name: string, args: string[]) {
  const stdin = openFifo(name + '-in')
  const stdout = openFifo(name + '-out')
  const errors = join(scratch, name + '-stderr')
  const stderr = openSync(errors, 'w')
  const child = spawn('cargo', [...fixture, '--', ...args], { cwd, stdio: [stdin.read, stdout.write, stderr] })
  closeSync(stdin.read)
  closeSync(stdout.write)
  closeSync(stderr)
  const input = createWriteStream('', { fd: stdin.write })
  const output = createReadStream('', { fd: stdout.read })
  // The process may refuse a handshake and exit before the last packet is written.
  input.on('error', () => undefined)
  const reader = createInterface({ input: output })
  const lines = reader[Symbol.asyncIterator]()
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', resolve)
  })
  // Keep startup errors observable even if the line stream ends first.
  void exited.catch(() => undefined)
  return {
    send: (wire: Wire) => input.write(new TextDecoder().decode(wireBytes(wire)) + '\n'),
    receive: async () => {
      const next = await lines.next()
      if (next.done) throw new Error(readFileSync(errors, 'utf8') || 'Rust fixture closed its output')
      return parseWire(utf8.encode(next.value))
    },
    exit: async () => {
      input.end()
      return { status: await exited, errors: readFileSync(errors, 'utf8') }
    },
    close: () => {
      reader.close()
      input.destroy()
      output.destroy()
      child.kill()
    },
  }
}

async function browserSigner(): Promise<Signer> {
  const keys = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair
  return {
    publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)),
    sign: async (input) => new Uint8Array(await crypto.subtle.sign('Ed25519', keys.privateKey, input)),
  }
}

async function finish(hello: ClientHello, response: Wire, signer: Signer, required?: string) {
  if (response.t !== 'response') throw new Error('Expected Rust handshake response')
  return hello.finish(vector.room, vector.clientId, vector.serverId, await pairPsk(vector.code), response, signer,
    vector.serverDid, required)
}

/** An original browser: X25519 only, and a proof without suites. */
async function finishOriginal(secret: Uint8Array<ArrayBuffer>, response: Wire, signer: Signer, suites?: string[]) {
  if (response.t !== 'response') throw new Error('Expected Rust handshake response')
  expect(response.kem).toBeUndefined()
  const server = decode(response.key, 32)
  const hash = await transcript(vector.room, vector.clientId, vector.serverId, new Uint8Array(x25519.getPublicKey(secret)), server)
  const channel = await Channel.derive(new Uint8Array(x25519.getSharedSecret(secret, server)), await pairPsk(vector.code), hash, 'client')
  const proof = object(await channel.open(response.frame))
  return { channel, proof, finish: await channel.seal({ ...await channel.proof(signer), suites }) }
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
      execFileSync('cargo', [...fixture, '--', 'vectors'], { cwd, stdio: ['ignore', stdout, 'inherit'] })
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
    // The fixture proof advertises the hybrid suite, so an X25519 channel must reject it.
    await expect(session.verify(proof)).rejects.toThrow('downgrade')
    const key = await session.verify({ ...object(proof), suites: undefined })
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
      const args = ['hybrid', ...(scenario === 'valid' || scenario === 'clock skew' ? [root.did] : [])]
      const { send, receive, exit, close } = startRust(scenario, args)
      try {
        const hello = await ClientHello.create()
        send(hello.wire)
        const result = await finish(hello, await receive(), signer)
        expect(result.channel.suite).toBe(hybrid)
        expect(result.remoteDid).toBe(vector.serverDid)
        send({ t: 'finish', frame: result.finish })
        send({ t: 'sealed', frame: await result.channel.seal({ t: 'approve', allow: true }) })
        for (const kind of ['approve', 'paired']) {
          const record = await receive()
          if (record.t !== 'sealed') throw new Error('Expected encrypted Rust record')
          expect(object(await result.channel.open(record.frame)).t).toBe(kind)
        }
        send({ t: 'sealed', frame: await result.channel.seal({ t: 'stored' }) })
        expect(await exit()).toEqual({ status: 0, errors: '' })
      } finally {
        close()
      }
    }, 180_000,
  )

  test('matches the Rust hybrid fixture and binds both exchanges to the transcript', async () => {
    const { hybrid: fixed } = vector
    expect(fixed.suite).toBe(hybrid)
    const { publicKey, secretKey } = ml_kem768.keygen(decode(fixed.kemSeed, 64))
    expect(encode(publicKey)).toBe(fixed.kemKey)
    const ciphertext = decode(fixed.kemCiphertext)
    const kem = ml_kem768.decapsulate(ciphertext, secretKey)
    expect(encode(kem)).toBe(fixed.kemShared)
    const client = decode(vector.clientPublic), server = decode(vector.serverPublic)
    const hash = await transcript(vector.room, vector.clientId, vector.serverId, client, server, { key: publicKey, ciphertext })
    expect(encode(hash)).toBe(fixed.hash)
    const session = await Channel.derive(decode(vector.shared), decode(vector.psk), hash, 'client', kem)
    expect([session.suite, session.sas, encode(session.pairSecret)]).toEqual([hybrid, fixed.sas, fixed.pairSecret])
    const proof = await session.open(fixed.sealed)
    expect(proof).toEqual(fixed.proof)
    expect(did(await session.verify(proof))).toBe(vector.serverDid)
    // With the shared secrets unchanged, any changed public value changes the transcript and the keys.
    const flip = (bytes: Uint8Array) => { const copy = new Uint8Array(bytes); copy[copy.length - 1] ^= 1; return copy }
    for (const [x, y, key, text] of [
      [flip(client), server, publicKey, ciphertext], [client, flip(server), publicKey, ciphertext],
      [client, server, flip(publicKey), ciphertext], [client, server, publicKey, flip(ciphertext)],
    ]) {
      const changed = await transcript(vector.room, vector.clientId, vector.serverId, x, y, { key, ciphertext: text })
      const other = await Channel.derive(decode(vector.shared), decode(vector.psk), changed, 'client', kem)
      await expect(other.open(fixed.sealed)).rejects.toThrow()
    }
    for (const [dh, secret] of [[flip(decode(vector.shared)), kem], [decode(vector.shared), flip(kem)]]) {
      const other = await Channel.derive(dh, decode(vector.psk), hash, 'client', secret)
      await expect(other.open(fixed.sealed)).rejects.toThrow()
    }
  })

  test('uses X25519 with an original CLI until the pair has a saved suite', async () => {
    const rust = startRust('new-old', ['original'])
    try {
      const hello = await ClientHello.create()
      rust.send(hello.wire)
      const response = await rust.receive()
      const result = await finish(hello, response, await browserSigner())
      expect(result.channel.suite).toBeUndefined()
      rust.send({ t: 'finish', frame: result.finish })
      rust.send({ t: 'sealed', frame: await result.channel.seal({ t: 'approve', allow: true }) })
      for (const kind of ['approve', 'paired']) {
        const record = await rust.receive()
        if (record.t !== 'sealed') throw new Error('Expected encrypted Rust record')
        expect(object(await result.channel.open(record.frame)).t).toBe(kind)
      }
      rust.send({ t: 'sealed', frame: await result.channel.seal({ t: 'stored' }) })
      expect(await rust.exit()).toEqual({ status: 0, errors: '' })
      await expect(finish(await ClientHello.create(), response, await browserSigner(), hybrid)).rejects.toThrow('downgrade')
    } finally {
      rust.close()
    }
  }, 180_000)

  test.each([
    ['open', undefined, ''],
    ['open', [hybrid], 'Key exchange downgrade'],
    ['pinned', undefined, 'Key exchange downgrade'],
  ] as const)('answers an X25519 hello as a CLI in mode %s with browser suites %s', async (mode, suites, error) => {
    const rust = startRust(`old-new-${mode}-${suites?.length ?? 0}`, [mode])
    try {
      const secret = crypto.getRandomValues(new Uint8Array(32))
      rust.send({ t: 'hello', key: encode(x25519.getPublicKey(secret)) })
      if (mode === 'pinned') {
        await expect(rust.receive()).rejects.toThrow(error)
        return
      }
      const result = await finishOriginal(secret, await rust.receive(), await browserSigner(), suites && [...suites])
      // An original browser ignores this field.
      expect(result.proof.suites).toEqual([hybrid])
      rust.send({ t: 'finish', frame: result.finish })
      if (error) {
        const { status, errors } = await rust.exit()
        expect(status).not.toBe(0)
        expect(errors).toContain(error)
        return
      }
      rust.send({ t: 'sealed', frame: await result.channel.seal({ t: 'approve', allow: true }) })
      for (const kind of ['approve', 'paired']) {
        const record = await rust.receive()
        if (record.t !== 'sealed') throw new Error('Expected encrypted Rust record')
        expect(object(await result.channel.open(record.frame)).t).toBe(kind)
      }
      rust.send({ t: 'sealed', frame: await result.channel.seal({ t: 'stored' }) })
      expect(await rust.exit()).toEqual({ status: 0, errors: '' })
    } finally {
      rust.close()
    }
  }, 180_000)

  test('detects an ML-KEM offer removed on the way to a new CLI, even on the first connection', async () => {
    const rust = startRust('stripped-offer', ['open'])
    try {
      const hello = await ClientHello.create()
      rust.send({ t: 'hello', key: hello.wire.key })
      await expect(finish(hello, await rust.receive(), await browserSigner())).rejects.toThrow('downgrade')
    } finally {
      rust.close()
    }
  }, 180_000)

  test.each(['kem removed', 'suite', 'ciphertext', 'X25519 key', 'proof frame'] as const)(
    'rejects a Rust response with a modified %s', async (field) => {
      const rust = startRust('tampered-' + field.replace(' ', '-'), ['hybrid'])
      try {
        const hello = await ClientHello.create()
        rust.send(hello.wire)
        const response = await rust.receive()
        if (response.t !== 'response' || !response.kem) throw new Error('Expected a hybrid response')
        const flip = (value: string) => { const bytes = decode(value); bytes[0] ^= 1; return encode(bytes) }
        if (field === 'kem removed') delete response.kem
        else if (field === 'suite') response.kem.suite = 'x25519-mlkem1024'
        else if (field === 'ciphertext') response.kem.ciphertext = flip(response.kem.ciphertext)
        else if (field === 'X25519 key') response.key = flip(response.key)
        else response.frame.ciphertext = flip(response.frame.ciphertext)
        await expect(finish(hello, response, await browserSigner())).rejects.toThrow()
      } finally {
        rust.close()
      }
    }, 180_000)

  test('authenticates Rust shared broadcasts and a browser join over stdio', async () => {
    const stdin = openFifo('shared-in')
    const stdout = openFifo('shared-out')
    const child = spawn('cargo', [...fixture, '--', 'shared'], { cwd, stdio: [stdin.read, stdout.write, 'inherit'] })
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
