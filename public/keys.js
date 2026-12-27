import { createPasskey } from './passkey.js'

const PASSKEYS = 'alcor-vault-passkeys'

export const loadPasskeys = () => JSON.parse(localStorage.getItem(PASSKEYS) ?? '[]')

export const findPasskey = (publicKey) => loadPasskeys().find((k) => k.publicKey === publicKey)

/** The first of `publicKeys` (from the app, so anything) that is a passkey of this browser, or null. */
export const heldPasskey = (publicKeys) =>
  (Array.isArray(publicKeys) && loadPasskeys().find((k) => publicKeys.includes(k.publicKey))?.publicKey) || null

// The OS shows this name in every passkey prompt, so it must tell keys apart: a counter
// of this browser's cache repeats across browsers and after a cleared cache.
const creationName = () =>
  `Alcor ${new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}`

// Names this Signer gave at creation before `systemName` was kept apart: the creation
// stamp and the old `key-N` counter. Anything else in `name` was never the prompt's.
const CREATION_NAME = /^(Alcor \d{1,2} \w{3} \d{4}, \d{2}:\d{2}(:\d{2})?|key-\d+)$/
// The fingerprint label below used to be stored as the name: it is not one.
const FINGERPRINT = /^Passkey …/

/** The name the system's passkey prompt shows, when this Signer knows it: only for one made here. */
export const systemNameOf = (passkey) => passkey.systemName ?? (CREATION_NAME.test(passkey.name ?? '') ? passkey.name : null)

// A stored name that reads as a status or a fingerprint is no name: shown as the fingerprint.
const ownName = (passkey) => (passkey.name && !passkeyNameError(passkey.publicKey, passkey.name, { taken: false }) ? passkey.name : null)

// A passkey found on a new device: the OS name never comes back, so it gets a fingerprint.
export const passkeyLabel = (passkey) => ownName(passkey) ?? `Passkey …${passkey.publicKey.slice(-6)}`

// Create a passkey but do NOT store it: it is cached only once PRF derived a root (ADR-0010 §2).
// `phone` — on a phone over a QR code; `salt` — PRF from this same touch, when the browser gives it (`createPasskey`).
export async function makePasskey({ phone = false, salt = null } = {}) {
  const name = creationName()
  const { passkey, secret } = await createPasskey(name, 'Alcor', { phone, salt })
  return { passkey: { ...passkey, name, systemName: name }, secret }
}

// A name of the person's own, shown on every screen here. Not the one the system's prompt
// shows: that is the passkey manager's, and Brave cannot change it (`systemName` keeps it).
export const PASSKEY_NAME_MAX = 32

// Words the passkey list shows as a status: a name equal to one would read as that status.
const STATUS_WORDS = new Set(['no accounts', 'some networks did not answer', 'the network did not answer'])

/**
 * @param {{ taken?: boolean }} [options] — `taken: false` skips the other passkeys' names
 * @returns {string | null} why `name` cannot be this passkey's, or null
 */
export function passkeyNameError(publicKey, name, { taken: checkTaken = true } = {}) {
  const clean = name.trim()
  if (!clean) return 'Type a name.'
  if (STATUS_WORDS.has(clean.toLowerCase()) || FINGERPRINT.test(clean)) return 'That reads like a status. Pick another name.'
  if (!checkTaken) return null
  const taken = loadPasskeys().some((entry) => entry.publicKey !== publicKey && passkeyLabel(entry).toLowerCase() === clean.toLowerCase())
  return taken ? 'Another passkey already has this name.' : null
}

/** @returns {string | null} the error that kept the name from being saved, or null */
export function setPasskeyName(publicKey, name) {
  const error = passkeyNameError(publicKey, name)
  if (error) return error
  const clean = name.trim().slice(0, PASSKEY_NAME_MAX)
  savePasskeys(
    loadPasskeys().map((entry) =>
      entry.publicKey === publicKey ? withoutEmpty({ ...entry, name: clean, systemName: systemNameOf(entry) }) : entry
    )
  )
  return null
}

const withoutEmpty = (entry) => Object.fromEntries(Object.entries(entry).filter(([, value]) => value != null))

export const savePasskeys = (list) => localStorage.setItem(PASSKEYS, JSON.stringify(list))

// The cache isn't the source of truth (ADR-0010 §2): losing it is fine.
// A passkey found again (no `transports`: an assertion does not say them) keeps those its
// creation here recorded, and the names it had here.
export function rememberPasskey(passkey) {
  const all = loadPasskeys()
  const before = all.find((entry) => entry.publicKey === passkey.publicKey)
  const rest = all.filter((entry) => entry.publicKey !== passkey.publicKey)
  const kept = withoutEmpty({
    ...passkey,
    name: passkey.name ?? before?.name,
    systemName: passkey.systemName ?? before?.systemName,
    transports: passkey.transports ?? before?.transports,
  })
  savePasskeys([...rest, kept])
  return kept
}

export function forgetPasskey(publicKey) {
  savePasskeys(loadPasskeys().filter((entry) => entry.publicKey !== publicKey))
}


// A replace that has not moved everything yet: old passkey → the new one it moves to.
// Public keys only. Kept until the move completes, so finishing it later reuses the same
// new key and words instead of making a third.
const MOVES = 'alcor-vault-pending-moves'

const loadMoves = () => {
  try {
    return JSON.parse(localStorage.getItem(MOVES) ?? '{}')
  } catch {
    return {}
  }
}

export function rememberMove(from, to) {
  localStorage.setItem(MOVES, JSON.stringify({ ...loadMoves(), [from]: to }))
}

export function forgetMove(from) {
  const moves = loadMoves()
  delete moves[from]
  localStorage.setItem(MOVES, JSON.stringify(moves))
}

// The passkey a move from `from` goes to, if both are still on this device.
export function pendingMoveOf(from) {
  const to = loadMoves()[from.publicKey]
  return to && findPasskey(from.publicKey) ? findPasskey(to) ?? null : null
}
