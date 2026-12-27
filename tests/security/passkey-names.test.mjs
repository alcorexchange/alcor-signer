// A passkey's name here is the person's own, and the name the system's prompt shows is
// kept beside it: that one is how a row is matched to the prompt.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { heldPasskey, loadPasskeys, passkeyLabel, passkeyNameError, rememberPasskey, savePasskeys, setPasskeyName, systemNameOf } from '../../public/keys.js'

const store = new Map()
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
}

const A = 'PUB_WA_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1111aa'
const B = 'PUB_WA_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2222bb'

beforeEach(() => store.clear())

test('label: a name of its own, else a fingerprint; an old stored fingerprint is not a name', () => {
  assert.equal(passkeyLabel({ publicKey: A, name: 'Main' }), 'Main')
  assert.equal(passkeyLabel({ publicKey: A }), 'Passkey …1111aa')
  assert.equal(passkeyLabel({ publicKey: A, name: 'Passkey …zzzzzz' }), 'Passkey …1111aa')
  assert.equal(passkeyLabel({ publicKey: A, name: 'No accounts' }), 'Passkey …1111aa')
})

test('prompt name: kept apart, or a name this Signer gave at creation', () => {
  assert.equal(systemNameOf({ name: 'Main', systemName: 'Alcor 3 Dec 2026, 18:42:10' }), 'Alcor 3 Dec 2026, 18:42:10')
  assert.equal(systemNameOf({ name: 'Alcor 3 Dec 2026, 18:42:10' }), 'Alcor 3 Dec 2026, 18:42:10')
  assert.equal(systemNameOf({ name: 'key-3' }), 'key-3')
  // Found, not made here: the prompt's name never came back.
  assert.equal(systemNameOf({ name: 'Main' }), null)
  assert.equal(systemNameOf({}), null)
})

test('rename: keeps the prompt name it replaces', () => {
  savePasskeys([{ publicKey: A, name: 'key-3' }])
  assert.equal(setPasskeyName(A, '  Main  '), null)
  assert.deepEqual(loadPasskeys()[0], { publicKey: A, name: 'Main', systemName: 'key-3' })
  assert.equal(passkeyLabel(loadPasskeys()[0]), 'Main')
})

test('rename: no empty name, none that reads as a status, none another passkey has', () => {
  savePasskeys([{ publicKey: A, name: 'Main' }, { publicKey: B, name: 'Test' }])
  assert.equal(passkeyNameError(B, '   '), 'Type a name.')
  assert.equal(passkeyNameError(B, 'No accounts'), 'That reads like a status. Pick another name.')
  assert.equal(passkeyNameError(B, 'Passkey …abcdef'), 'That reads like a status. Pick another name.')
  assert.equal(passkeyNameError(B, 'main'), 'Another passkey already has this name.')
  assert.equal(passkeyNameError(A, 'Main'), null)
  assert.equal(setPasskeyName(B, 'No accounts'), 'That reads like a status. Pick another name.')
  assert.equal(loadPasskeys()[1].name, 'Test')
})

test('found again: keeps both names, and a fingerprint is never stored as a name', () => {
  savePasskeys([{ publicKey: A, name: 'Main', systemName: 'key-3', transports: ['internal'] }])
  rememberPasskey({ publicKey: A, credentialId: 'x', prf: true })
  assert.deepEqual(loadPasskeys()[0], { publicKey: A, credentialId: 'x', prf: true, name: 'Main', systemName: 'key-3', transports: ['internal'] })

  rememberPasskey({ publicKey: B, credentialId: 'y', prf: true })
  assert.equal(loadPasskeys()[1].name, undefined)
  assert.equal(passkeyLabel(loadPasskeys()[1]), 'Passkey …2222bb')
})

test('held: only a key the app named, never one it did not, and nothing for a broken request', () => {
  savePasskeys([{ publicKey: A }])
  assert.equal(heldPasskey([B, A]), A)
  assert.equal(heldPasskey([B]), null)
  for (const broken of [undefined, null, [], {}, A, [null], [{ publicKey: A }]]) assert.equal(heldPasskey(broken), null)
})
