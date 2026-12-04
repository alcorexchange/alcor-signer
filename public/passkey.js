// A copy of lib/signers/webauthn/passkey.ts without types. A copy, not an import: the
// vault must not be able to reach the app bundle at all. Both are edited by hand.

import { PublicKey } from './vendor/wharfkit.js'
import { aaguidOf, createPublic, createSignature } from './webauthn.js'

// What the browser offers first: a passkey on this device, then one on a phone over a QR
// code. A security key — the "USB key" option of the Windows dialog that reads as "you
// need a device you don't have" — is left to the end. Advisory: a browser may ignore it.
const HINTS = ['client-device', 'hybrid']

// Where a passkey lives, as the browser said at creation (`getTransports`): sent back with
// its id, it lets the browser go straight there — Windows Hello for `internal`, the QR code
// for `hybrid` — instead of asking "this device, a phone or a security key?". Unknown for a
// passkey found rather than made here: then none is sent and the browser asks as before.
const TRANSPORTS = new Set(['usb', 'nfc', 'ble', 'smart-card', 'hybrid', 'internal'])
const transportsOf = (list) => (Array.isArray(list) ? list.filter((transport) => TRANSPORTS.has(transport)) : [])

/** The `allowCredentials` entry for a passkey: its id and, when known, where it lives. */
function descriptorOf(passkey) {
  const transports = transportsOf(passkey.transports)
  return { type: 'public-key', id: fromBase64Url(passkey.credentialId), ...(transports.length ? { transports } : {}) }
}

// Whether the browser can look for a passkey without dialogs of its own (`uiMode:
// 'immediate'`, Chrome 149+): none here → it says so at once, and the window offers a new
// passkey instead of the device's "use a phone or a security key". Asked once, at load.
let immediateGet = false
globalThis.PublicKeyCredential?.getClientCapabilities?.().then(
  (capabilities) => (immediateGet = capabilities?.immediateGet === true),
  () => {}
)
export const canAskImmediately = () => immediateGet

// ES256 / P-256, the only algorithm Antelope accepts: an authenticator without it should
// fail at creation, not hand out a credential that never becomes a key.
const ES256 = -7

/**
 * `userVerification: 'required'` is part of the key: it sets the presence byte in
 * `PUB_WA_` (verified = 2), which the chain checks exactly, so assertions must ask the same.
 * `residentKey: 'required'` makes the credential discoverable for one-touch sign-in.
 * `phone` — made on a phone over a QR code: where this device's own passkeys cannot hold one.
 * `salt` — PRF asked at creation already. Where the browser gives it (Chrome, Safari 18,
 * Android), `secret` is what a later touch with the same salt gives — verified, as every
 * touch here — and the caller needs no second one; elsewhere `secret` is null. Kept apart
 * from `passkey`, which is cached.
 *
 * @returns {Promise<{ passkey: {credentialId: string, publicKey: string, prf: boolean, authenticator: string | null, transports: string[]}, secret: Uint8Array | null }>}
 */
export async function createPasskey(userName, displayName = userName, { phone = false, salt = null } = {}) {
  assertSupported()

  const credential = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      // No rp.id: the browser uses the page origin, the same one the chain reads from clientDataJSON.
      rp: { name: 'Alcor' },
      user: {
        id: crypto.getRandomValues(new Uint8Array(16)),
        name: userName,
        displayName,
      },
      pubKeyCredParams: [{ type: 'public-key', alg: ES256 }],
      authenticatorSelection: {
        userVerification: 'required',
        residentKey: 'required',
        ...(phone ? { authenticatorAttachment: 'cross-platform' } : {}),
      },
      hints: phone ? ['hybrid'] : HINTS,
      attestation: 'none',
      // PRF can only be enabled at creation; a credential made without it never gets it.
      extensions: { prf: salt ? { eval: { first: new TextEncoder().encode(salt) } } : {} },
    },
  })

  if (!credential) throw new Error('Passkey creation returned no credential')

  const prf = credential.getClientExtensionResults().prf
  const first = prf?.results?.first
  return {
    passkey: {
      credentialId: toBase64Url(new Uint8Array(credential.rawId)),
      publicKey: createPublic(credential.response).toString(),
      prf: prf?.enabled === true || Boolean(first),
      // Which passkey manager made it, for the app's funnel: where PRF fails, by product.
      authenticator: aaguidOf(credential.response),
      transports: transportsOf(credential.response.getTransports?.()),
    },
    secret: first ? new Uint8Array(first) : null,
  }
}

/**
 * The digest goes in as the challenge as is: the chain decodes `clientDataJSON.challenge`
 * and requires those 32 bytes to *be* the digest, not hash into it.
 *
 * @param {{credentialId: string, publicKey: string}} passkey
 * @param {Checksum256} digest — `transaction.signingDigest(chainId)`
 * @returns {Promise<Signature>} `SIG_WA_…`
 */
export async function signDigest(passkey, digest) {
  const response = await assert(digest.array, [descriptorOf(passkey)])
  return createSignature(PublicKey.from(passkey.publicKey), response)
}

/**
 * Signature and PRF secrets in one touch: the challenge is the transaction digest.
 *
 * @returns {Promise<{ signature: Signature, secrets: Uint8Array[] }>}
 */
export async function signDigestWithPrf(passkey, digest, salts) {
  const { response, secrets } = await assertWithPrf(passkey, salts, digest.array)
  try {
    return { signature: createSignature(PublicKey.from(passkey.publicKey), response), secrets }
  } catch (error) {
    for (const secret of secrets) secret.fill(0)
    throw error
  }
}

// Empty `allowCredentials` means any discoverable credential of this origin.
async function assert(challenge, allowCredentials = []) {
  assertSupported()

  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge,
      userVerification: 'required',
      allowCredentials,
      hints: HINTS,
    },
  })

  if (!assertion) throw new Error('Passkey assertion returned no credential')

  return assertion.response
}

/**
 * Assertion with PRF: one touch, up to two secrets (WebAuthn's limit), signing `challenge`.
 *
 * PRF is deterministic: the same credential and salt give the same 32 bytes on every
 * device the passkey syncs to. It is computed inside the authenticator, so salts are
 * isolated by hardware (ADR-0010).
 *
 * `passkey = null` accepts any discoverable credential: a new device with no cache yet.
 *
 * `immediate` — only this device's passkeys and no dialogs of the browser's own
 * (`canAskImmediately`): none here, or the person dismissed the browser's list, is a
 * `NotAllowedError` at once. Only with `passkey = null`: the browser refuses a list.
 *
 * @returns {Promise<{ credentialId: string, userHandle: Uint8Array | null, response: AuthenticatorAssertionResponse, secrets: Uint8Array[] }>}
 */
export async function assertWithPrf(passkey, salts, challenge = crypto.getRandomValues(new Uint8Array(32)), { immediate = false } = {}) {
  assertSupported()
  if (immediate && passkey) throw new Error('An immediate lookup takes no passkey')

  const [first, second] = salts.map((salt) => (typeof salt === 'string' ? new TextEncoder().encode(salt) : salt))

  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge,
      userVerification: 'required',
      allowCredentials: passkey ? [descriptorOf(passkey)] : [],
      hints: HINTS,
      extensions: { prf: { eval: second ? { first, second } : { first } } },
    },
    ...(immediate ? { uiMode: 'immediate' } : {}),
  })

  if (!assertion) throw new Error('Passkey assertion returned no credential')

  const results = assertion.getClientExtensionResults().prf?.results
  const secrets = [results?.first, results?.second].filter(Boolean).map((value) => new Uint8Array(value))

  if (secrets.length < salts.length) {
    for (const secret of secrets) secret.fill(0)
    // The quick lookup found the key but brought no PRF: that says nothing about the
    // passkey yet, so it is asked once more the ordinary way, by its id.
    if (immediate) return assertWithPrf({ credentialId: toBase64Url(new Uint8Array(assertion.rawId)) }, salts, challenge)
    // Never return empty: without PRF there is no root and no fast sign key (ADR-0010 §2).
    throw noPrfError(NO_PRF_DEVICE)
  }

  return {
    credentialId: toBase64Url(new Uint8Array(assertion.rawId)),
    userHandle: assertion.response.userHandle ? new Uint8Array(assertion.response.userHandle) : null,
    response: assertion.response,
    secrets,
  }
}

export async function derivePrfSecret(passkey, salt) {
  return (await assertWithPrf(passkey, [salt])).secrets[0]
}

// A passkey without PRF: `explain` gives the title, the message says what to do instead.
export const NO_PRF = 'NoPrfError'
const NO_PRF_DEVICE = 'This browser or device cannot derive keys from passkeys. Update the browser or use another device.'

function noPrfError(message) {
  const error = new Error(message)
  error.name = NO_PRF
  return error
}

// A credential this origin cannot use, dropped from the device's list. Best effort: not
// every browser has the call, and nothing depends on it.
export function dropCredential(credentialId) {
  globalThis.PublicKeyCredential?.signalUnknownCredential?.({ rpId: location.hostname, credentialId })?.catch(() => {})
}

function assertSupported() {
  if (typeof navigator === 'undefined' || !navigator.credentials) {
    throw new Error('WebAuthn is not available in this browser')
  }
  if (!window.isSecureContext) {
    throw new Error('WebAuthn needs a secure context — serve the vault over https')
  }
}

export function toBase64Url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export function fromBase64Url(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
}
