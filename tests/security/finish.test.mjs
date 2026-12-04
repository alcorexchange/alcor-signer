import test from 'node:test'
import assert from 'node:assert/strict'
import { appFunctions } from './harness.mjs'
import { onlyKey } from '../../public/sign.js'

const { onlyOurs } = appFunctions(['onlyOurs', 'finishedActive'], { onlyKey })

const OWNER = 'PUB_K1_owner'
const PASSKEY = 'PUB_WA_passkey'
const FAST = 'PUB_R1_fast'
const STRANGER = 'PUB_R1_stranger'

const auth = (keys, extra = {}) => ({ threshold: 1, keys: keys.map((key) => ({ key, weight: 1 })), accounts: [], waits: [], ...extra })
const account = (active) => [
  { name: 'owner', parent: '', ...auth([OWNER]) },
  { name: 'active', parent: 'owner', ...active },
]

test('finish: an account the memo opened with the owner key alone is ours', () => {
  assert.equal(onlyOurs(account(auth([OWNER])), OWNER, PASSKEY), true)
})

test('finish: an account finished before, passkey alone or with this browser’s fast key, is ours', () => {
  assert.equal(onlyOurs(account(auth([PASSKEY])), OWNER, PASSKEY), true)
  assert.equal(onlyOurs(account(auth([PASSKEY, FAST])), OWNER, PASSKEY, FAST), true)
})

test('finish: a key next to the passkey that this browser did not make is not ours', () => {
  assert.equal(onlyOurs(account(auth([PASSKEY, FAST])), OWNER, PASSKEY), false)
  assert.equal(onlyOurs(account(auth([PASSKEY, STRANGER])), OWNER, PASSKEY, FAST), false)
  assert.equal(onlyOurs(account(auth([PASSKEY, FAST, STRANGER])), OWNER, PASSKEY, FAST), false)
})

test('finish: the fast key alone, a heavier weight or an account on active is not ours', () => {
  assert.equal(onlyOurs(account(auth([FAST])), OWNER, PASSKEY, FAST), false)
  assert.equal(onlyOurs(account({ ...auth([PASSKEY, FAST]), keys: [{ key: PASSKEY, weight: 1 }, { key: FAST, weight: 2 }] }), OWNER, PASSKEY, FAST), false)
  assert.equal(onlyOurs(account(auth([PASSKEY, FAST], { accounts: [{ permission: { actor: 'x', permission: 'active' }, weight: 1 }] })), OWNER, PASSKEY, FAST), false)
})
