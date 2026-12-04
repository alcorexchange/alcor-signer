// Owner keys ready ahead: the public halves of a passkey's first slots on every network,
// written while its root is open anyway (a sign-in, a new passkey, a new account). One
// more account then needs no passkey touch: the first of them with no account on chain.
//
// Public only — nothing here can sign, and the chain shows each key once it is used.
// Rewritten from the root every time the root is open, so a stale or altered list
// lasts only until the next touch.

import { CHAINS } from './chain.js'
import { ownerPublicKey } from './root.js'
import { accountsForKey } from './sign.js'

const KEY = 'alcor-signer/owners/v1'

// Slots kept per network. More accounts than this under one passkey on one network
// cost a touch again, as before.
const AHEAD = 12

/** @returns {Record<string, Record<string, string[]>>} passkey public key → chainId → keys by slot */
function read() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) ?? {}
  } catch {
    return {}
  }
}

function write(all) {
  try {
    localStorage.setItem(KEY, JSON.stringify(all))
  } catch {
    // Private window or full storage: the next account costs a touch, nothing else.
  }
}

/** Public owner keys of the root's first slots on every network, for this passkey. */
export function rememberOwnerKeys(passkey, root) {
  if (!passkey?.publicKey || !root) return
  const byChain = {}
  for (const chain of Object.values(CHAINS)) {
    byChain[chain.chainId] = Array.from({ length: AHEAD }, (_, index) => ownerPublicKey(root, chain, index))
  }
  write({ ...read(), [passkey.publicKey]: byChain })
}

/** Whether keys are ready for this passkey on this network — to say "Continue", not "Continue with passkey". */
export const hasOwnerKeys = (passkey, chain) => (read()[passkey?.publicKey]?.[chain.chainId]?.length ?? 0) > 0

/**
 * The first ready key with no account on chain, or null: none ready, all used, or the
 * node did not answer. Null costs a touch (`nextFreeIndex` from the root), never a
 * guess: a used key would tie two accounts to one owner.
 */
export async function readyOwnerKey(passkey, chain) {
  const keys = read()[passkey?.publicKey]?.[chain.chainId] ?? []
  try {
    for (const publicKey of keys) {
      if (!(await accountsForKey(chain, publicKey)).length) return publicKey
    }
  } catch {
    return null
  }
  return null
}
