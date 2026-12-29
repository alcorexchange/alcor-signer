import assert from 'node:assert/strict'
import { test } from 'node:test'

import { contentSecurityPolicy } from '../../headers.mjs'
import { CHAINS, ENVIRONMENTS } from '../../public/chain.js'
import { SITE_PROTOCOL, siteOriginFrom, siteRefusal } from '../../public/protocol.js'
import { summarize } from '../../public/summary.js'

// sites.js keeps its records in localStorage: a plain one, as the browser's.
const store = new Map()
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
}
const { AUTO_CONTRACTS_MAX, autoContractsRefusal, forgetSite, grantAuto, listSites, markSeen, revokeAuto, siteAutoRefusal, siteGrant, siteSeen } =
  await import('../../public/sites.js')

const version = SITE_PROTOCOL

test('site: only sign-in, keys for an account it opens, signatures, proofs and Auto sign, in the protocol it names', () => {
  assert.equal(siteRefusal({ version, kind: 'login', chain: 'wax' }), null)
  assert.equal(siteRefusal({ version, kind: 'login', chain: 'wax', create: true }), null)
  assert.equal(siteRefusal({ version, kind: 'sign', chain: 'wax', actions: [] }), null)
  assert.equal(siteRefusal({ version, kind: 'prove', chain: 'wax' }), null)
  assert.equal(siteRefusal({ version, kind: 'auto', chain: 'wax' }), null)

  for (const kind of ['login', 'sign', 'prove', 'auto']) {
    assert.match(siteRefusal({ kind }), /version/, kind)
    assert.match(siteRefusal({ version: 1, kind }), /version/, kind)
    assert.match(siteRefusal({ version: String(version), kind }), /version/, kind)
  }

  for (const kind of ['finish', 'backup', 'enroll', 'create', 'settings', 'import', 'renameSign', 'constructor', undefined]) {
    assert.match(siteRefusal({ version, kind }), /only sign in/, String(kind))
  }
})

test('site: the opener names a bare https origin in the address, or nothing is taken', () => {
  const from = (value) => siteOriginFrom(`#from=${encodeURIComponent(value)}`)

  assert.equal(from('https://game.com'), 'https://game.com')
  assert.equal(from('https://game.com:4001'), 'https://game.com:4001')
  assert.equal(from('https://localhost:4000'), 'https://localhost:4000')
  assert.equal(from('https://xn--lcor-5qa.exchange'), 'https://xn--lcor-5qa.exchange')

  for (const value of [
    'http://game.com',
    'https://game.com/',
    'https://game.com/path',
    'https://game.com?x=1',
    'https://game.com:443',
    'https://user@game.com',
    'https://GAME.com',
    'null',
    'javascript:alert(1)',
    'data:text/html,x',
    'file:///etc/passwd',
    '*',
    '',
  ]) {
    assert.equal(from(value), null, value)
  }
  assert.equal(siteOriginFrom(''), null)
  assert.equal(siteOriginFrom(undefined), null)
  assert.equal(siteOriginFrom('#other=https://game.com'), null)
})

test('site: never allowed to frame the Signer', () => {
  for (const env of Object.keys(ENVIRONMENTS)) {
    const ancestors = contentSecurityPolicy(env).match(/frame-ancestors ([^;]*)/)[1].split(' ')
    assert.deepEqual(ancestors, ENVIRONMENTS[env].apps, env)
  }
})

test('site: seen once something went through, forgotten on request', () => {
  store.clear()
  assert.equal(siteSeen('https://game.com'), false)
  markSeen('https://game.com')
  assert.equal(siteSeen('https://game.com'), true)
  assert.equal(siteSeen('constructor'), false)
  forgetSite('https://game.com')
  assert.equal(siteSeen('https://game.com'), false)
})

test('site auto: only names that can be contracts, not system ones, not the account itself', () => {
  assert.equal(autoContractsRefusal(['game.contract'], 'player.al'), null)
  assert.equal(autoContractsRefusal(Array.from({ length: AUTO_CONTRACTS_MAX }, (_, i) => `game${'abcdefghij'[i]}`), 'player.al'), null)

  assert.match(autoContractsRefusal([], 'player.al'), /no contracts/)
  assert.match(autoContractsRefusal('game.contract', 'player.al'), /no contracts/)
  assert.match(autoContractsRefusal(Array.from({ length: AUTO_CONTRACTS_MAX + 1 }, (_, i) => `game${'abcdefghijk'[i]}`), 'player.al'), /at most/)
  assert.match(autoContractsRefusal(['game', 'game'], 'player.al'), /twice/)
  for (const name of ['Game', 'game.contract.toolong', '', 7, null, 'game!']) {
    assert.match(autoContractsRefusal([name], 'player.al'), /cannot exist/, String(name))
  }
  for (const name of ['eosio', 'eosio.token', 'eosio.msig', 'core.vaulta']) {
    assert.match(autoContractsRefusal([name], 'player.al'), /system contract/, name)
  }
  for (const name of ['atomicassets', 'atomicmarket', 'simpleassets', 'swap.alcor', 'book.alcor', 'alcordexmain', 'alcor', 'liquid.alcor', 'lending.loan', 'dapp.fusion', 'lend.defi']) {
    assert.match(autoContractsRefusal([name], 'player.al'), /many people/, name)
  }
  assert.equal(autoContractsRefusal(['alcorgame', 'game.contract'], 'player.al'), null)
  assert.match(
    siteAutoRefusal({
      grant: { chainId: 'c', account: 'player.al', permission: 'active', contracts: ['atomicassets'], since: 0, until: null },
      now: 1,
      signers: [{ actor: 'player.al', permission: 'active' }],
      actions: [{ account: 'atomicassets', name: 'acceptoffer' }],
      warnings: [],
      risks: [],
    }),
    /not a contract Auto sign covers/,
    'a grant stored before the rule still does not sign'
  )
})

const WAX = '1064487b3cd1a897ce03ae5b6a865651747e2e152090f99c1d19d44e01aea5a4'
const scope = { chainId: WAX, account: 'player.al', permission: 'active' }
const signers = [{ actor: 'player.al', permission: 'active' }]
const play = { account: 'game.contract', name: 'play' }

test('site auto: a grant is per site and account, and ends with its term', () => {
  store.clear()
  const now = Date.UTC(2026, 11, 17)
  const grant = grantAuto('https://game.com', scope, ['game.contract'], 'day', now)
  assert.equal(grant.until, now + 24 * 60 * 60 * 1000)

  assert.deepEqual(siteGrant('https://game.com', scope, now + 1000), grant)
  assert.equal(siteGrant('https://game.com', scope, grant.until), null)
  assert.equal(siteGrant('https://other.com', scope, now), null)
  assert.equal(siteGrant('https://game.com', { ...scope, account: 'someone.al' }, now), null)
  assert.equal(siteGrant('https://game.com', { ...scope, chainId: 'aa' }, now), null)

  assert.equal(grantAuto('https://game.com', scope, ['game.contract'], 'open', now).until, null)
  assert.equal(listSites(now + 365 * 24 * 60 * 60 * 1000)[0].auto.length, 1)

  // An unknown term is the shortest one, never "until turned off".
  assert.equal(grantAuto('https://game.com', scope, ['game.contract'], 'forever', now).until, now + 24 * 60 * 60 * 1000)

  revokeAuto('https://game.com', scope)
  assert.equal(siteGrant('https://game.com', scope, now), null)
  assert.equal(siteSeen('https://game.com'), true)
})

test('site auto: signs at once only the granted contracts, for the granted account, with nothing to warn about', () => {
  const now = Date.UTC(2026, 11, 17)
  const grant = { ...scope, contracts: ['game.contract', 'game.items'], since: now, until: now + 1000 }
  const refusal = (over) => siteAutoRefusal({ grant, now, signers, actions: [play], warnings: [], risks: [], ...over })

  assert.equal(refusal({}), null)
  assert.equal(refusal({ actions: [play, { account: 'game.items', name: 'craft' }] }), null)
  assert.equal(refusal({ grant: { ...grant, until: null } }), null)

  assert.match(refusal({ grant: null }), /off/)
  assert.match(refusal({ now: now + 1000 }), /ended/)
  assert.match(refusal({ actions: [] }), /Nothing/)
  assert.match(refusal({ actions: [play, { account: 'other.game', name: 'play' }] }), /not a contract/)
  assert.match(refusal({ actions: [{ account: 'game.contract', name: 'transfer' }] }), /Transfers/)
  assert.match(refusal({ actions: [{ account: 'eosio.token', name: 'transfer' }] }), /not a contract/)
  assert.match(refusal({ grant: { ...grant, contracts: ['eosio'] }, actions: [{ account: 'eosio', name: 'buyram' }] }), /not a contract/)
  assert.match(refusal({ signers: [] }), /one account/)
  assert.match(refusal({ signers: [...signers, { actor: 'game.contract', permission: 'cosign' }] }), /one account/)
  assert.match(refusal({ signers: [{ actor: 'player.al', permission: 'owner' }] }), /one account/)
  assert.match(refusal({ signers: [{ actor: 'someone.al', permission: 'active' }] }), /one account/)
  assert.equal(refusal({ warnings: [{ text: 'ABI changed' }] }), 'ABI changed')
  assert.equal(refusal({ risks: [{ text: 'No minimum' }] }), 'No minimum')
})

test('site auto: an action the summary cannot read signs on a granted contract, any other risk still asks', () => {
  const now = Date.UTC(2026, 11, 17)
  const grant = { ...scope, contracts: ['game.contract', 'lend.defi'], since: now, until: now + 1000 }
  const action = (account, name, data = {}) => ({ account, name, authorization: signers, data })
  const refusal = (actions, over) =>
    siteAutoRefusal({ grant, now, signers, actions, warnings: [], risks: summarize(CHAINS.wax, actions).risks, ...over })

  const login = action('game.contract', 'login', { account: 'player.al', nonce: '1' })
  const { risks } = summarize(CHAINS.wax, [login])
  assert.match(risks[0].text, /does not recognise/, 'the window still warns')

  assert.equal(refusal([login]), null)
  assert.equal(refusal([login], { risks: [...risks, { kind: 'danger', text: 'No minimum' }] }), 'No minimum')
  assert.equal(refusal([login], { warnings: [{ text: 'ABI changed' }] }), 'ABI changed')
  assert.match(refusal([login, action('other.game', 'login')]), /not a contract/)
  assert.match(refusal([login, action('game.contract', 'transfer')]), /Transfers/)
  assert.match(refusal([action('lend.defi', 'withdraw')]), /not a contract/, 'a stored grant on a shared contract')
})
