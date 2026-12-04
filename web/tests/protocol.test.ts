import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { x25519 } from '@noble/curves/ed25519.js'
import {
  Channel, ClientHello, decode, did, encode, fingerprint, object, pairPsk, parseWire, roomFor, transcript,
  utf8, wireBytes, type Wire,
} from '../src/protocol'

interface Vector {
  clientId: string; clientPrivate: string; clientPublic: string; code: string; fingerprint: string; hash: string
  pairSecret: string; privateRoom: string; proof: Record<string, string>; psk: string; room: string; sas: string
  sealed: { seq: number; ciphertext: string }; serverDid: string; serverId: string; serverPublic: string; shared: string
}

// The Rust fixture derives the v1 vectors from fixed test keys on every run.
const vector = JSON.parse(execFileSync('cargo', ['run', '--quiet', '--locked', '--example', 'protocol_fixture', 'vectors'], {
  cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8',
})) as Vector

describe('Livetail protocol v1', () => {
  test('normalizes pairing separators and rejects vertical tabs', async () => {
    expect(encode(await pairPsk('0123\t4567\n89ab\r\f -cdef'))).toBe(vector.psk)
    expect(() => pairPsk('0123\v4567-89AB-CDEF')).toThrow('pairing code')
  })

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

  test('performs a fresh TypeScript to Rust handshake and exchanges approvals over stdio', async () => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const child = spawn('cargo', ['run', '--quiet', '--locked', '--example', 'protocol_fixture'], { cwd: root })
    const reader = createInterface({ input: child.stdout })
    const lines = reader[Symbol.asyncIterator]()
    let errors = ''
    child.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString() })
    const exited = new Promise<number | null>((resolve, reject) => {
      child.on('error', reject)
      child.on('close', resolve)
    })
    // Keep startup errors observable even if the line stream ends first.
    void exited.catch(() => undefined)
    const send = (wire: Wire) => child.stdin.write(new TextDecoder().decode(wireBytes(wire)) + '\n')
    const receive = async () => {
      const next = await lines.next()
      if (next.done) throw new Error(errors || 'Rust fixture closed its output')
      return parseWire(utf8.encode(next.value))
    }
    try {
      const keys = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair
      const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))
      const signer = { publicKey, sign: async (message: Uint8Array<ArrayBuffer>) =>
        new Uint8Array(await crypto.subtle.sign('Ed25519', keys.privateKey, message)) }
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
      child.stdin.end()
      expect(await exited, errors).toBe(0)
    } finally {
      reader.close()
      child.kill()
    }
  }, 180_000)
})
