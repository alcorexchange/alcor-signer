// A new device: the passkey synced, but there's no cache here (ADR-0010 §7).
//
// An assertion carries no public key, but an ECDSA signature recovers two candidates,
// and the chain tells which is real: the wrong one is on no account. The same touch
// brings the root PRF to find accounts we own. No backend: the chain is the registry.

import { p256 } from './vendor/wharfkit.js'
import { assertWithPrf } from './passkey.js'
import { CHAINS } from './chain.js'
import { ROOT_SALT, forgetFoundKeys, forgetRoot, rootAccounts, rootFromSecret } from './root.js'
import { accountsEverywhere } from './sign.js'
import { hostOf, presenceOf, signedDigest, webAuthnPublicKey } from './webauthn.js'

/**
 * `immediate` — this device's passkeys only, with no dialogs of the browser's own
 * (`assertWithPrf`): a `NotAllowedError` at once when there is none.
 *
 * One touch if the key is on some account. If not, the chain can't tell the candidates
 * apart, so a second touch with the same credential: the real key is common to both.
 *
 * @returns {Promise<{ passkey: { credentialId: string, publicKey: string, prf: boolean }, root: import('./root.js').Root }>}
 */
export async function discoverPasskey({ immediate = false } = {}) {
  const first = await assertWithPrf(null, [ROOT_SALT], undefined, { immediate })
  const root = rootFromSecret(first.secrets[0])

  // The root is the caller's to wipe only once it is returned.
  try {
    const candidates = recoverWebAuthnKeys(first.response)
    const found = await Promise.all(
      candidates.map(async (key) => ({ key, used: (await accountsEverywhere(key)).length > 0 }))
    )
    const used = found.filter((entry) => entry.used)

    let publicKey = used.length === 1 ? used[0].key : null

    if (!publicKey) {
      const second = await assertWithPrf({ credentialId: first.credentialId }, [ROOT_SALT])
      // Only its signature is needed: the secret is the same root.
      for (const secret of second.secrets) secret.fill(0)
      const again = new Set(recoverWebAuthnKeys(second.response))
      publicKey = candidates.find((key) => again.has(key)) ?? null
    }

    if (!publicKey) throw new Error('Could not recognise this passkey. Try again.')

    return { passkey: { credentialId: first.credentialId, publicKey, prf: true }, root }
  } catch (error) {
    forgetRoot(root)
    throw error
  }
}

/**
 * Which accounts a passkey holds, in one touch: any passkey of this origin, picked in the
 * system's prompt. For a passkey this Signer does not know yet (`passkeysScreen`), so unlike
 * `discoverPasskey` there is no second touch: a passkey on no account needs no exact key
 * to be called one with no accounts. Accounts are those with the passkey on a permission
 * and those with an owner key from its 24 words.
 *
 * @returns {Promise<{
 *   credentialId: string,
 *   passkey: { credentialId: string, publicKey: string, prf: true } | null,
 *   accounts: { chain, name: string }[],
 *   failed: string[],
 *   root: import('./root.js').Root,
 * }>} `touched` — called once the touch is in, before the networks are asked;
 *   `passkey` — only when the chain told its key (it is on some account); `failed` —
 *   names of networks that did not answer; `root` is the caller's to wipe
 */
export async function identifyPasskey({ touched = () => {} } = {}) {
  const touch = await assertWithPrf(null, [ROOT_SALT])
  const root = rootFromSecret(touch.secrets[0])
  touched()

  try {
    const failedIds = new Set()
    const [byKey, byRoot] = await Promise.all([
      Promise.all(recoverWebAuthnKeys(touch.response).map(async (key) => ({ key, accounts: await accountsEverywhere(key, failedIds) }))),
      rootAccounts(root),
    ])
    forgetFoundKeys(byRoot.accounts)

    // Both candidates on accounts never happens by chance; if it does, neither is trusted.
    const used = byKey.filter((entry) => entry.accounts.length)
    const real = used.length === 1 ? used[0] : null

    const accounts = new Map()
    for (const { chain, name } of [...(real?.accounts ?? []), ...byRoot.accounts]) {
      accounts.set(`${chain.chainId} ${name}`, { chain, name })
    }

    const failedById = Object.values(CHAINS).filter((chain) => failedIds.has(chain.chainId)).map((chain) => chain.name)

    return {
      credentialId: touch.credentialId,
      passkey: real ? { credentialId: touch.credentialId, publicKey: real.key, prf: true } : null,
      accounts: [...accounts.values()],
      failed: [...new Set([...failedById, ...byRoot.failed])],
      root,
    }
  } catch (error) {
    forgetRoot(root)
    throw error
  }
}

// The host comes from `clientDataJSON` — exactly what the chain checks when signing.
export function recoverWebAuthnKeys(response) {
  const authData = new Uint8Array(response.authenticatorData)
  const clientDataJSON = new Uint8Array(response.clientDataJSON)
  const digest = signedDigest(authData, clientDataJSON)

  const signature = p256.Signature.fromDER(new Uint8Array(response.signature))
  const presence = presenceOf(authData[32])
  const host = hostOf(clientDataJSON)

  const keys = []
  for (const bit of [0, 1]) {
    try {
      const point = signature.addRecoveryBit(bit).recoverPublicKey(digest).toRawBytes(true)
      keys.push(String(webAuthnPublicKey(point, presence, host)))
    } catch {
      // An unrecoverable bit is normal.
    }
  }

  return keys
}
