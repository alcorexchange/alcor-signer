// Owner keys ready ahead (`owners.js`): only public halves, the same the root derives.

import assert from 'node:assert/strict'
import { test } from 'node:test'

const store = new Map()
globalThis.localStorage = {
  getItem: (key) => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
}

const { CHAINS } = await import('../../public/chain.js')
const { ownerPublicKey, rootFromSecret } = await import('../../public/root.js')
const { hasOwnerKeys, rememberOwnerKeys } = await import('../../public/owners.js')

const passkey = { publicKey: 'PUB_WA_test' }
const xpr = Object.values(CHAINS).find((chain) => chain.id === 'xpr')

test('owners: the ready keys are the root slots, public only, per passkey', () => {
  const started = performance.now()
  rememberOwnerKeys(passkey, rootFromSecret(new Uint8Array(32).fill(7)))
  const took = performance.now() - started

  const saved = JSON.parse(store.get('alcor-signer/owners/v1'))
  const keys = saved[passkey.publicKey][xpr.chainId]
  const root = rootFromSecret(new Uint8Array(32).fill(7))
  assert.equal(keys.length, 12)
  assert.deepEqual(keys.slice(0, 3), [0, 1, 2].map((index) => ownerPublicKey(root, xpr, index)))
  assert.ok(keys.every((key) => key.startsWith('PUB_K1_')))
  assert.ok(!JSON.stringify(saved).match(/PVT_|"words"/), 'nothing secret is stored')

  assert.equal(hasOwnerKeys(passkey, xpr), true)
  assert.equal(hasOwnerKeys({ publicKey: 'PUB_WA_other' }, xpr), false)
  console.log(`derived ${Object.keys(CHAINS).length * 12} keys in ${took.toFixed(0)} ms`)
})
