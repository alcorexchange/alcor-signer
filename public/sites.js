// Sites other than Alcor this browser has used the Signer with, and the Auto sign the
// person gave each: public data only (origins, account and contract names, dates), never
// a key. The key Auto sign signs with is the account's fast sign key (session.js).

import { ANTELOPE_NAME, CHAINS } from './chain.js'

const KEY = 'alcor.sites'

const DAY = 24 * 60 * 60 * 1000

// How long a site's Auto sign lasts; the person picks. `null` — until turned off.
export const AUTO_TERMS = [
  { value: 'day', name: 'For 1 day', ms: DAY },
  { value: 'week', name: 'For 7 days', ms: 7 * DAY },
  { value: 'open', name: 'Until I turn it off', ms: null },
]

export const AUTO_CONTRACTS_MAX = 10

// System contracts move resources, votes and permissions: never a site's to sign without a window.
// `core.vaulta` takes the same actions as `eosio` on Vaulta.
export const isSystemContract = (name) => name === 'eosio' || name.startsWith('eosio.') || name === 'core.vaulta'

// Contracts that hold many people's assets, where actions other than `transfer` move them
// (an NFT offer accepted, a loan taken, a stake withdrawn): no site's Auto sign covers them,
// because a site can name a contract that is not its own. Alcor's own sign only from Alcor.
const SHARED_CONTRACTS = new Set([
  'atomicassets',
  'atomicmarket',
  'atomicpacksx',
  'atomicdropsx',
  'atomictoolsx',
  'simpleassets',
  'neftyblocksd',
  'neftyblocksp',
  'blend.nefty',
  'nft.hive',
  // Lending, staking and exchanges: WAX
  'dapp.fusion',
  'waxdaofarmer',
  's.rplanet',
  'swap.taco',
  'swap.box',
  'swap.nefty',
  // XPR
  'lending.loan',
  'proton.swaps',
  'swaps',
  'dex',
  // Vaulta
  'lend.defi',
  'swap.defi',
  'stake.defi',
  'lptoken.defi',
  'defisswapcnt',
  'lend.pizza',
  'alcor',
  ...Object.values(CHAINS).flatMap((chain) => Object.values(chain.alcor)),
])
export const isSharedContract = (name) => SHARED_CONTRACTS.has(name) || name.endsWith('.alcor')

const neverAuto = (name) => isSystemContract(name) || isSharedContract(name)

/** @typedef {{ chainId: string, account: string, permission: string }} Scope */
/** @typedef {Scope & { contracts: string[], until: number | null, since: number }} Grant */
/** @typedef {{ seen: number, auto: Record<string, Grant> }} Site */

const scopeId = (scope) => `${scope.chainId}:${scope.account}@${scope.permission}`

/** @returns {Record<string, Site>} */
function read() {
  try {
    const all = JSON.parse(localStorage.getItem(KEY))
    return all && typeof all === 'object' ? all : {}
  } catch {
    return {}
  }
}

// Throws where storage is closed (some in-app browsers): a grant or its removal that did not
// stick must say so. Only the "seen" mark is allowed to fail quietly (`markSeen`).
const write = (all) => localStorage.setItem(KEY, JSON.stringify(all))

function change(origin, edit) {
  const all = read()
  const site = all[origin] ?? { seen: Date.now(), auto: {} }
  edit(site)
  all[origin] = site
  write(all)
}

export const siteSeen = (origin) => Object.hasOwn(read(), origin)

export function markSeen(origin) {
  try {
    change(origin, () => {})
  } catch {
    // Storage closed: the next time reads as a first time again, nothing more.
  }
}

export function forgetSite(origin) {
  const all = read()
  delete all[origin]
  write(all)
}

const live = (grant, now) => grant.until === null || now < grant.until

/** Every site, newest first, with its Auto sign grants that have not ended. */
export function listSites(now = Date.now()) {
  return Object.entries(read())
    .map(([origin, site]) => ({ origin, seen: site.seen, auto: Object.values(site.auto ?? {}).filter((grant) => live(grant, now)) }))
    .sort((a, b) => b.seen - a.seen)
}

/** The site's Auto sign for this account, or null when there is none or it has ended. */
export function siteGrant(origin, scope, now = Date.now()) {
  const grant = read()[origin]?.auto?.[scopeId(scope)]
  return grant && live(grant, now) ? grant : null
}

/**
 * @param {Scope} scope
 * @param {string[]} contracts — checked by `autoContractsRefusal`
 * @param {string} term — one of AUTO_TERMS
 * @returns {Grant}
 */
export function grantAuto(origin, scope, contracts, term, now = Date.now()) {
  const { ms } = AUTO_TERMS.find((option) => option.value === term) ?? AUTO_TERMS[0]
  const grant = { ...scope, contracts: [...contracts], since: now, until: ms === null ? null : now + ms }
  change(origin, (site) => {
    site.auto = { ...site.auto, [scopeId(scope)]: grant }
  })
  return grant
}

export function revokeAuto(origin, scope) {
  change(origin, (site) => {
    delete site.auto?.[scopeId(scope)]
  })
}

/**
 * Why a site may not ask for Auto sign on these contracts for `account`, or null.
 * The list is the site's: it comes in the request, so every name is checked.
 */
export function autoContractsRefusal(contracts, account) {
  if (!Array.isArray(contracts) || !contracts.length) return 'The site named no contracts.'
  if (contracts.length > AUTO_CONTRACTS_MAX) return `A site can name at most ${AUTO_CONTRACTS_MAX} contracts.`
  if (new Set(contracts).size !== contracts.length) return 'The site named a contract twice.'
  for (const name of contracts) {
    if (typeof name !== 'string' || !ANTELOPE_NAME.test(name)) return 'The site named a contract that cannot exist.'
    if (isSystemContract(name)) return `${name} is a system contract: it always asks.`
    if (isSharedContract(name)) return `${name} holds the assets of many people, not only this site's: it always asks.`
    if (name === account) return 'The site named your own account as its contract.'
  }
  return null
}

/**
 * Why this transaction from a site must open the window instead of signing at once, or
 * null. Only from the built transaction: every action on a contract of the grant, signed by
 * the granted account alone, no transfer, nothing the screen would warn about. An action the
 * Signer has no decoder for passes: the grant covers whatever the contract does.
 *
 * @param {{ grant: Grant | null, now: number, signers: { actor: string, permission: string }[],
 *   actions: { account: unknown, name: unknown }[], warnings: { text: string }[], risks: { text: string, unknownAction?: true }[] }} input
 */
export function siteAutoRefusal({ grant, now, signers, actions, warnings, risks }) {
  if (!grant) return 'Auto sign is off for this site'
  if (!live(grant, now)) return 'Auto sign for this site has ended'
  if (signers.length !== 1 || signers[0].actor !== grant.account || signers[0].permission !== grant.permission) {
    return 'Auto sign signs for one account, the one it was turned on for'
  }
  if (!actions.length) return 'Nothing to sign'
  for (const action of actions) {
    const contract = String(action.account)
    if (!grant.contracts.includes(contract) || neverAuto(contract)) return `${contract} is not a contract Auto sign covers`
    if (String(action.name) === 'transfer') return 'Transfers always ask'
  }
  if (warnings.length) return warnings[0].text
  const risk = risks.find((entry) => !entry.unknownAction)
  if (risk) return risk.text
  return null
}
