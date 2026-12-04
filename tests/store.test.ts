import { IDBFactory } from 'fake-indexeddb'
import { afterEach, expect, test, vi } from 'vitest'
import { identity, listPairs, removePair, type Pair } from '../src/store'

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
