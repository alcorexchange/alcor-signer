// The quick lookup (`uiMode: 'immediate'`): it asks only this device, with no dialogs of
// the browser's own, and a key it finds without PRF is asked once more the ordinary way
// before the device is called one whose passkeys make no keys.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NO_PRF, assertWithPrf } from '../../public/passkey.js'

const RAW_ID = new Uint8Array([1, 2, 3])

/** A browser whose `navigator.credentials.get` answers from `answers`, in turn, and keeps each request. */
function browser(answers) {
  const asked = []
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      credentials: {
        get: async (options) => {
          asked.push(options)
          const prf = answers.shift()
          return {
            rawId: RAW_ID.buffer,
            response: { userHandle: null },
            getClientExtensionResults: () => (prf ? { prf: { results: { first: new Uint8Array(32).fill(9).buffer } } } : {}),
          }
        },
      },
    },
  })
  globalThis.window = { isSecureContext: true }
  return asked
}

test('quick lookup: one request, this device only, no list of keys', async () => {
  const asked = browser([true])
  const found = await assertWithPrf(null, ['alcor/v1/root'], undefined, { immediate: true })

  assert.equal(asked.length, 1)
  assert.equal(asked[0].uiMode, 'immediate')
  assert.deepEqual(asked[0].publicKey.allowCredentials, [])
  assert.deepEqual(asked[0].publicKey.hints, ['client-device', 'hybrid'])
  assert.equal(found.secrets.length, 1)
})

test('quick lookup: a key found without PRF is asked again the ordinary way, by its id', async () => {
  const asked = browser([false, true])
  const found = await assertWithPrf(null, ['alcor/v1/root'], undefined, { immediate: true })

  assert.equal(asked.length, 2)
  assert.equal(asked[1].uiMode, undefined)
  assert.deepEqual(new Uint8Array(asked[1].publicKey.allowCredentials[0].id), RAW_ID)
  assert.equal(asked[1].publicKey.challenge, asked[0].publicKey.challenge)
  assert.equal(found.secrets.length, 1)
})

test('quick lookup: no PRF the ordinary way either is a device without PRF', async () => {
  browser([false, false])
  await assert.rejects(assertWithPrf(null, ['alcor/v1/root'], undefined, { immediate: true }), { name: NO_PRF })
})

test('ordinary lookup: no PRF is a device without PRF at once, and no uiMode is sent', async () => {
  const asked = browser([false])
  await assert.rejects(assertWithPrf(null, ['alcor/v1/root']), { name: NO_PRF })
  assert.equal(asked.length, 1)
  assert.equal(asked[0].uiMode, undefined)
})

test('quick lookup takes no passkey: the browser refuses a list of keys', async () => {
  const asked = browser([true])
  await assert.rejects(assertWithPrf({ credentialId: 'AQID' }, ['alcor/v1/root'], undefined, { immediate: true }))
  assert.equal(asked.length, 0)
})

test('a known passkey goes with where it lives, and nothing the browser would not know', async () => {
  const asked = browser([true, true])
  await assertWithPrf({ credentialId: 'AQID', transports: ['internal', 'hybrid', 'PUB_WA_x'] }, ['alcor/v1/root'])
  assert.deepEqual(asked[0].publicKey.allowCredentials[0].transports, ['internal', 'hybrid'])

  await assertWithPrf({ credentialId: 'AQID' }, ['alcor/v1/root'])
  assert.equal('transports' in asked[1].publicKey.allowCredentials[0], false)
})
