import { IDBFactory } from 'fake-indexeddb'
import { createDidIdentity, publicDidIdentity, type DidIdentity } from '@tik-choco/mistseed/identity'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { identity, listPairs, pinSuite, removePair, savePair, type Pair } from '../src/store'

afterEach(() => vi.unstubAllGlobals())

test('migrates saved pairs and a non-extractable legacy key before retiring the old database', async () => {
  const dbFactory = new IDBFactory()
  vi.stubGlobal('indexedDB', dbFactory)
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])
  const key = { publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', publicKey)), privateKey }
  const pair: Pair = { did: 'first-host', secret: 'first', expires: 2_000_000_000 }
  const other: Pair = { ...pair, did: 'second-host', leaf: 'local-leaf', secret: 'second' }
  await new Promise<void>((resolve, reject) => {
    const request = dbFactory.open('livetail-v1', 1)
    request.onerror = () => reject(request.error)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('identity').put(key, 'leaf')
      const pairs = db.createObjectStore('pairs', { keyPath: 'did' })
      pairs.put({ ...pair, obsoleteSetting: [] })
      pairs.put(other)
    }
    request.onsuccess = () => { request.result.close(); resolve() }
  })

  const [pairs, signer] = await Promise.all([listPairs(), identity(pair)])
  expect(pairs).toStrictEqual([pair, other])
  const data = new Uint8Array([1, 2, 3])
  expect(await crypto.subtle.verify('Ed25519', publicKey, await signer.sign(data), data)).toBe(true)
  expect(await dbFactory.databases()).toEqual([{ name: 'tc-livetail', version: 1 }])
  await removePair(pair.did)
  expect(await listPairs()).toEqual([other])
})

test('saves a suite on the matching pair only and does not restore a removed pair', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  const pair: Pair = { did: 'host', leaf: 'leaf', secret: 'dummy', expires: 2_000_000_000 }
  await savePair(pair)
  await pinSuite({ ...pair, secret: 'replaced' }, 'suite')
  expect(await listPairs()).toStrictEqual([pair])
  await pinSuite(pair, 'suite')
  await pinSuite(pair, 'other')
  expect(await listPairs()).toStrictEqual([{ ...pair, suite: 'suite' }])
  await removePair(pair.did)
  await pinSuite(pair, 'suite')
  expect(await listPairs()).toEqual([])
})

describe('a DID replaced by another app on the origin', () => {
  const mirror = 'tc-livetail:did-identity-v1', publicRecord = 'tc-livetail-did-public-v1', app = 'tc-livetail'
  const names = async () => (await indexedDB.databases()).map(({ name }) => name).sort()

  // The layout in mistseed's docs/identity-key-store.md.
  async function keyStore(identities: DidIdentity[], bindings: Record<string, string>) {
    const records = await Promise.all(identities.map(async (identity) => ({
      v: 1,
      identity: publicDidIdentity(identity),
      privateKey: await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(identity.privateKeyPkcs8), (c) => c.charCodeAt(0)), { name: 'Ed25519' }, false, ['sign']),
    })))
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('tc-shared-did-keys', 1)
      request.onupgradeneeded = () => { request.result.createObjectStore('keys'); request.result.createObjectStore('bindings') }
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const tx = request.result.transaction(['keys', 'bindings'], 'readwrite')
        for (const record of records) tx.objectStore('keys').put(record, record.identity.did)
        for (const [key, did] of Object.entries(bindings)) tx.objectStore('bindings').put(did, key)
        tx.oncomplete = () => { request.result.close(); resolve() }
      }
    })
  }
  const reload = async () => { vi.resetModules(); return import('../src/store') }

  beforeEach(() => { localStorage.clear(); vi.stubGlobal('indexedDB', new IDBFactory()) })

  test('follows the replacement, drops the old plaintext key and keeps the new DID on later loads', async () => {
    const [old, middle, next] = await Promise.all([createDidIdentity(), createDidIdentity(), createDidIdentity()])
    localStorage.setItem(mirror, JSON.stringify(old))
    const before = await (await reload()).identity()
    expect(before.did).toBe(old.did)
    expect(await names()).not.toContain('tc-shared-did-keys')

    await keyStore([old, middle, next], { ['replaced:' + old.did]: middle.did, ['replaced:' + middle.did]: next.did })
    for (let load = 0; load < 2; load++) {
      const store = await reload()
      const signer = await store.identity()
      expect(signer.did).toBe(next.did)
      const data = new Uint8Array([1, 2, 3])
      const key = await crypto.subtle.importKey('raw', signer.publicKey, { name: 'Ed25519' }, false, ['verify'])
      expect(await crypto.subtle.verify('Ed25519', key, await signer.sign(data), data)).toBe(true)
      expect(JSON.parse(localStorage.getItem(publicRecord)!)).toEqual(publicDidIdentity(next))
      expect(Object.values({ ...localStorage }).join()).not.toContain(old.privateKeyPkcs8)
      const pair: Pair = { did: 'host', leaf: old.did, secret: 'dummy', expires: 2_000_000_000 }
      await expect(store.identity(pair)).rejects.toMatchObject({ key: 'status.pairAgain' })
      expect((await store.identity({ ...pair, leaf: next.did })).did).toBe(next.did)
    }
  })

  test('follows it from a mirror of another app', async () => {
    const [old, next] = await Promise.all([createDidIdentity(), createDidIdentity()])
    localStorage.setItem('tc-chat-did-identity-v1', JSON.stringify(old))
    await keyStore([old, next], { ['replaced:' + old.did]: next.did })
    expect((await (await reload()).identity()).did).toBe(next.did)
    expect(localStorage.getItem(mirror)).toBeNull()
    expect(localStorage.getItem('tc-chat-did-identity-v1')).toBe(JSON.stringify(old))
  })

  test.each([false, true])('uses the new key that mistseed wrote to its mirror, with a public record: %s', async (followed) => {
    const [old, next] = await Promise.all([createDidIdentity(), createDidIdentity()])
    localStorage.setItem(mirror, JSON.stringify(old))
    expect((await (await reload()).identity()).did).toBe(old.did)

    await keyStore([old, next], { ['replaced:' + old.did]: next.did })
    localStorage.setItem(mirror, JSON.stringify(next))
    if (followed) localStorage.setItem(publicRecord, JSON.stringify(publicDidIdentity(next)))
    for (let load = 0; load < 2; load++) {
      const store = await reload()
      expect((await store.identity()).did).toBe(next.did)
      expect(localStorage.getItem(mirror)).toBe(JSON.stringify(next))
      expect(Object.values({ ...localStorage }).join()).not.toContain(old.privateKeyPkcs8)
      const pair: Pair = { did: 'host', leaf: old.did, secret: 'dummy', expires: 2_000_000_000 }
      await expect(store.identity(pair)).rejects.toMatchObject({ key: 'status.pairAgain' })
    }
  })

  test('keeps a DID that was not replaced', async () => {
    const [own, old, next] = await Promise.all([createDidIdentity(), createDidIdentity(), createDidIdentity()])
    localStorage.setItem(mirror, JSON.stringify(own))
    await keyStore([old, next], { shared: next.did, ['replaced:' + old.did]: next.did })
    expect((await (await reload()).identity()).did).toBe(own.did)
    expect(localStorage.getItem(mirror)).toBe(JSON.stringify(own))
    expect(localStorage.getItem(publicRecord)).toBeNull()
  })

  test('changes nothing while the new key cannot be read', async () => {
    const [old, next] = await Promise.all([createDidIdentity(), createDidIdentity()])
    localStorage.setItem(mirror, JSON.stringify(old))
    await keyStore([old], { ['replaced:' + old.did]: next.did })
    await expect((await reload()).identity()).rejects.toMatchObject({ key: 'status.identityFailed' })
    expect({ ...localStorage }).toEqual({ [mirror]: JSON.stringify(old) })

    localStorage.clear()
    localStorage.setItem(publicRecord, JSON.stringify(publicDidIdentity(next)))
    await expect((await reload()).identity()).rejects.toMatchObject({ key: 'status.identityFailed' })
    expect(Object.keys({ ...localStorage })).toEqual([publicRecord])
  })

  test('keeps the old plaintext key if the key store has no copy of it', async () => {
    const [old, next] = await Promise.all([createDidIdentity(), createDidIdentity()])
    localStorage.setItem(mirror, JSON.stringify(old))
    await keyStore([next], { ['replaced:' + old.did]: next.did })
    expect((await (await reload()).identity()).did).toBe(next.did)
    expect(localStorage.getItem(mirror)).toBe(JSON.stringify(old))
  })

  test.each([mirror, app + '-did-identity-v1'])('does not write a new DID over an unreadable %s', async (key) => {
    localStorage.setItem(key, '{"unreadable":true}')
    await expect((await reload()).identity()).rejects.toMatchObject({ key: 'status.identityFailed' })
    expect({ ...localStorage }).toEqual({ [key]: '{"unreadable":true}' })
  })
})
