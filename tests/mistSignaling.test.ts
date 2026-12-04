import { MistNode } from '@tik-choco/mistlib-web'
import { expect, test } from 'vitest'
import { mistSignalingConfig } from '../src/lib/mistSignaling'

test('the web wrapper accepts the dashboard’s nostr_auto configuration', () => {
  const config = mistSignalingConfig()
  expect(config.signaling.mode).toBe('nostr_auto')
  expect(() => new MistNode('livetail-test', config)).not.toThrow()
})
