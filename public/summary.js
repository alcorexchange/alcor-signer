// What gets signed, in plain words.
//
// Each action is read by its contract's decoder. A transfer's decoder is chosen by
// WHO receives the money, not by the memo: `swapexactin#…` to a foreign contract is
// a transfer to a stranger posing as a swap.
//
// Input is the actions decoded from the built transaction, not the app's JSON.
// Anything unreadable must say so, never drop out silently.

import { groupDigits } from './format.js'
import { BRIDGE, isCpuPayerNoop } from './chain.js'
import { Bytes, Checksum256 } from './vendor/wharfkit.js'

/**
 * @typedef {{ units: bigint, precision: number, symbol: string, contract: string }} Amount
 * @typedef {{ kind: 'danger' | 'warn', text: string, unknownAction?: true }} Risk
 * @typedef {{
 *   title: string,
 *   key?: string,
 *   out?: { amount: Amount, to: string, note?: string },
 *   receive?: Amount,
 *   exactOut?: boolean,
 *   deposit?: { amount: Amount, from: string },
 *   liquidity?: { owner: string, desired: Amount[], sub: string },
 *   rows?: { dir: 'out' | 'in', label: string, amount: string | string[], to?: string, sub: string }[],
 *   side?: boolean,
 *   risks: Risk[],
 * }} Leg
 *
 * `unknownAction`: no decoder reads the action. A site's Auto sign may pass it (`siteAutoRefusal`).
 * `key`: equal for the legs of one swap, which merge into one row.
 * `side`: a step of another action (a farm's fee or reward); it names the transaction only alone.
 * `deposit`, `liquidity`: a deposit `addliquid` spends folds into its row.
 * `receive`: the minimum to receive; zero means any price.
 * `exactOut`: `receive` is exact, and `out` is the most it may take; the rest comes back.
 */

// Risks are collected per leg BEFORE merging: one leg without a minimum is invisible
// in the summed amounts, and it swaps its share at any price.
//
// `markets`: order-book markets two nodes agreed on (`readBookMarkets` in sign.js), by id.
// A missing one shows the order in contract units, with a warning.
export function summarize(chain, actions, markets = new Map()) {
  const legs = actions
    .filter((action) => !isCpuPayerNoop(chain, action))
    .map((action) => decode(chain, action, markets))
  const folded = foldDeposits(chain, legs)
  const groups = merge(folded)
  const named = folded.some((leg) => !leg.side) ? groups.filter((group) => !group.side) : groups
  const titles = [...new Set(named.map((group) => group.title))]

  let title = `${legs.length} actions`
  if (titles.length === 1) title = named.length > 1 ? `${titles[0]} ×${named.length}` : titles[0]
  else if (titles.length === 2) title = titles.join(' + ')

  return {
    title,
    // The account a lone title names, so the screen can set it apart from the words.
    heading: titles.length === 1 && named.length === 1 ? named[0].heading ?? null : null,
    flows: groups.flatMap((group) => flowsOf(chain, group)),
    risks: unique(legs.flatMap((leg) => leg.risks)),
  }
}

// A transfer to the pool contract with this memo is credited to the sender's balance
// there, for `addliquid` to use.
const DEPOSIT = 'deposit'

// Pool and farm actions on the user's own positions. Not here: `createpool`, `newincentive`
// and its fee and reward transfers (the money goes to stakers for good), `lockpos`,
// `transferpos`, `getfees` and the admin actions — they go through the window.
const AUTO_POOL_ACTIONS = new Set([
  'addliquid',
  'subliquid',
  'collect',
  'withdraw',
  'getreward',
  'stake',
  'stakelastpos',
  'unstake',
  'unstakepos',
])

// Liquid staking takes the network token in and gives it back, both to the sender.
const LIQUID_MEMOS = new Set(['stake', 'withdraw'])

/**
 * An Alcor trade is what Auto sign may sign without a window: an allow-list by contract
 * and action, and for transfers by memo grammar. Staking and claims for oneself count too. Anything else — another contract,
 * another action, a memo Alcor can't read — opens the window. The summary's risks are
 * checked on top of this (`autoRefusal` in app.js).
 */
export function isAlcorTrade(chain, actions) {
  const bookPays = actions.some((action) => isOwnBookSwap(chain, action) || isOwnBookWithdraw(chain, action))
  return actions.every(
    (action) => isCpuPayerNoop(chain, action) || autoAllows(chain, action) || (bookPays && isOwnOpen(action))
  )
}

// A swap through the order book whose proceeds come back to the sender: with no recipient
// in the memo the book pays the sender.
function isOwnBookSwap(chain, action) {
  const { from, to, memo } = action.data ?? {}
  if (!chain.alcor.book || String(action.name) !== 'transfer' || String(to) !== chain.alcor.book) return false

  const swap = parseBookSwap(String(memo ?? ''))
  return Boolean(swap) && (swap.recipient ?? String(from)) === String(from)
}

// Any memo but `swap#…` credits the sender's balance in the book.
function isBookDeposit(chain, action) {
  const { to, memo } = action.data ?? {}
  if (!chain.alcor.book || String(action.name) !== 'transfer' || String(to) !== chain.alcor.book) return false
  return !String(memo ?? '').startsWith(BOOK_SWAP)
}

function isOwnBookWithdraw(chain, action) {
  if (!chain.alcor.book || String(action.account) !== chain.alcor.book || String(action.name) !== 'withdraw') return false
  const { owner, to } = action.data ?? {}
  return Boolean(owner) && String(to) === String(owner)
}

// Orders and cancels on the signer's own book balance: the contract takes them from the
// owner alone. Not here: `newmarket` (a listing fee) and anything the summary cannot read.
const AUTO_BOOK_ACTIONS = new Set(['placeorder', 'buyquote', 'cancel', 'canceltrig', 'reduceorder', 'cancelall'])

// The signer's own balance row, on the signer's own RAM.
function isOwnOpen(action) {
  if (!isTokenOpen(action)) return false
  const signers = (action.authorization ?? []).map((level) => String(level.actor))
  return signers.length === 1 && [action.data.owner, action.data.ram_payer].every((name) => String(name) === signers[0])
}

/**
 * Auto sign takes an `open` only for a token the book pays out in the same transaction,
 * bought by a swap or withdrawn: any other contract's `open` is code nobody asked to run.
 * Needs the confirmed markets, so it is checked on the built transaction.
 */
export function opensOnlyReceived(chain, actions, markets) {
  const bought = actions
    .filter((action) => isOwnBookSwap(chain, action))
    .map((action) => boughtOn(markets.get(parseBookSwap(String(action.data.memo)).market), parseAmount(action.data.quantity, String(action.account))))
  const withdrawn = actions
    .filter((action) => isOwnBookWithdraw(chain, action))
    .map((action) => parseAmount(action.data.quantity, String(action.data.contract)))
  const received = [...bought, ...withdrawn].filter(Boolean)

  return actions
    .filter(isTokenOpen)
    .every((action) =>
      received.some((token) => token.contract === String(action.account) && `${token.precision},${token.symbol}` === String(action.data.symbol))
    )
}

function autoAllows(chain, action) {
  const contract = String(action.account)
  const name = String(action.name)
  const data = action.data ?? {}

  if (name !== 'transfer') {
    if (contract === 'eosio') return autoSystemAllows(name, data)
    if (contract === chain.alcor.swap) {
      // Fees to someone else are a gift, not a trade.
      return AUTO_POOL_ACTIONS.has(name) && (name !== 'collect' || String(data.recipient) === String(data.owner))
    }
    if (chain.alcor.book && contract === chain.alcor.book) return AUTO_BOOK_ACTIONS.has(name) || isOwnBookWithdraw(chain, action)
    return Boolean(chain.alcor.spot) && contract === chain.alcor.spot && SPOT_CANCELS.has(name)
  }

  const to = String(data.to ?? '')
  const memo = String(data.memo ?? '')

  if (to === chain.alcor.swap) return memo === DEPOSIT || isOwnSwap(memo, String(data.from ?? ''))
  if (chain.alcor.spot && to === chain.alcor.spot) return Boolean(parseOrder(memo))
  if (isOwnBookSwap(chain, action) || isBookDeposit(chain, action)) return true
  if (chain.alcor.liquid && to === chain.alcor.liquid) return LIQUID_MEMOS.has(memo)
  return false
}

// Staking for oneself and claims: the tokens never leave the account. Not here: `buyram`
// spends at the market price, `sellram` sells at it, a stake with `transfer` gives the
// tokens away — they go through the window.
function autoSystemAllows(name, data) {
  const self = String(data.from) === String(data.receiver)

  if (name === 'delegatebw') return self && data.transfer === false
  if (['undelegatebw', 'stakexpr', 'unstakexpr'].includes(name)) return self
  return name === 'refund' || name === 'voterclaim'
}

// A swap whose proceeds come back to the sender. No recipient is no trade either:
// there is nothing to check the proceeds against.
function isOwnSwap(memo, from) {
  const [tag, , recipient] = memo.split('#')
  return SWAP_TAGS.has(tag) && recipient === from
}

/**
 * The raw action for the details view.
 *
 * @returns {{ contract: string, name: string, by: string, data: [string, string][] }}
 */
export function describe(action) {
  return {
    contract: String(action.account),
    name: String(action.name),
    by: (action.authorization ?? []).map((a) => `${a.actor}@${a.permission}`).join(', '),
    data: Object.entries(action.data ?? {}).map(([field, value]) => [
      field,
      typeof value === 'object' ? JSON.stringify(value) : String(value),
    ]),
  }
}

// ── decoders ──────────────────────────────────────────────────────────────

const SPOT_CANCELS = new Set(['cancelbuy', 'cancelsell'])

// First match wins. Alcor contracts come from the registry, not the request:
// otherwise the app could call a swap a swap.
const DECODERS = [
  { match: (chain, a) => a.account === 'eosio' && a.name === 'updateauth', decode: permissionChange },
  { match: (chain, a) => a.account === 'eosio' && Object.hasOwn(SYSTEM_ACTIONS, a.name), decode: systemAction },
  { match: (chain, a) => Boolean(chain.alcor.spot) && a.account === chain.alcor.spot && SPOT_CANCELS.has(a.name), decode: spotCancel },
  { match: (chain, a) => a.account === chain.alcor.swap && Object.hasOwn(POOL_ACTIONS, a.name), decode: poolAction },
  { match: (chain, a) => Boolean(chain.alcor.book) && a.account === chain.alcor.book && Object.hasOwn(BOOK_ACTIONS, a.name), decode: bookAction },
  { match: (chain, a) => LIGHT_CLIENT_PROOFS.has(a.name) && Object.hasOwn(chain.bridge?.lightClients ?? {}, a.account), decode: bridgeProof },
  { match: (chain, a) => a.name === 'credit' && Object.hasOwn(chain.bridge?.gateways ?? {}, a.account), decode: bridgeCredit },
  { match: (chain, a) => a.account === chain.bridge?.contract && a.name === 'claim', decode: bridgeClaim },
  { match: (chain, a) => Boolean(chain.bridge) && a.account === BRIDGE.route && a.name === 'cancel', decode: routeCancel },
  { match: (chain, a) => a.name === 'transfer', decode: transfer },
  { match: (chain, a) => isTokenOpen(a), decode: tokenOpen },
]

function decode(chain, action, markets) {
  const decoder = DECODERS.find((entry) => entry.match(chain, action))
  return decoder ? decoder.decode(chain, action, markets) : unknown(action)
}

function receiverDecoder(chain, to) {
  if (to === chain.alcor.swap) return swap
  if (chain.alcor.spot && to === chain.alcor.spot) return spotOrder
  if (chain.alcor.book && to === chain.alcor.book) return bookTransfer
  if (to === chain.bridge?.contract) return bridgeWithdraw
  if (to === chain.bridge?.vault) return bridgeDeposit
  return plainTransfer
}

function permissionChange(chain, action) {
  return {
    title: 'Permission change',
    risks: [
      {
        kind: 'danger',
        text: `The keys on permission “${action.data?.permission}” are being replaced. Whoever holds them owns the account.`,
      },
    ],
  }
}

function spotCancel(chain, action) {
  const side = action.name === 'cancelbuy' ? 'buy' : 'sell'
  return { title: `Cancel ${side} order`, risks: [] }
}

// ── swap.alcor pools: liquidity, fees, farms ─────────────────────────────
//
// Amounts here are `asset` without a contract: the pool knows the token, so it is named by id.

// Native token amounts go unmarked; the rest name their contract, as `flowsOf` does.
function issuedBy(chain, amounts) {
  const foreign = amounts.filter((amount) => amount.contract !== chain.systemToken.contract)
  const contracts = [...new Set(foreign.map((amount) => amount.contract))]
  if (!foreign.length) return null
  if (foreign.length === amounts.length && contracts.length === 1) {
    return `${contracts[0]} token${amounts.length > 1 ? 's' : ''}`
  }
  return foreign.map((amount) => `${amount.symbol} by ${amount.contract}`).join(' · ')
}

const assetRow = (dir, label, text, sub) => {
  const amount = parseAmount(text, null)
  return amount ? { dir, label, amount: formatAmount(amount), sub } : null
}

const pool = (data) => `pool #${data.poolId}`

const DAY = 24 * 60 * 60

// sqrtPriceX64 is √(B per A) in raw units, Q64.64. Shown, never summed, so a float will do.
function startPrice({ tokenA, tokenB, sqrtPriceX64 }) {
  const a = parseAmount(tokenA?.quantity, tokenA?.contract)
  const b = parseAmount(tokenB?.quantity, tokenB?.contract)
  const sqrt = String(sqrtPriceX64 ?? '')
  if (!a || !b || !/^\d+$/.test(sqrt)) return null

  const price = (Number(sqrt) / 2 ** 64) ** 2 * 10 ** (a.precision - b.precision)
  return { a, b, price: price.toLocaleString('en-US', { maximumSignificantDigits: 6 }) }
}

const POOL_ACTIONS = {
  // Tokens are told apart by contract: a fake USDC has the same symbol.
  createpool: (data, chain) => {
    const start = startPrice(data)
    if (!start) {
      return {
        title: 'Create pool',
        rows: [],
        risks: [{ kind: 'warn', text: 'Alcor cannot read the pair or the start price of this pool.' }],
      }
    }

    const { a, b, price } = start
    return {
      title: `Create pool ${a.symbol}/${b.symbol}`,
      rows: [
        {
          dir: 'in',
          label: 'New pool',
          amount: `${a.symbol} / ${b.symbol}`,
          sub: [issuedBy(chain, [a, b]), `${Number(data.fee) / 10000}% fee`].filter(Boolean).join(' · '),
        },
        { dir: 'in', label: 'Start price', amount: `${price} ${b.symbol}`, sub: `per 1 ${a.symbol}` },
      ],
      risks: [],
    }
  },
  // A zero side is an out-of-range position: one token only.
  addliquid: (data) => {
    const parsed = [data.tokenADesired, data.tokenBDesired].map((text) => parseAmount(text, null))
    if (parsed.some((amount) => !amount)) {
      return {
        title: 'Add liquidity',
        rows: [],
        risks: [{ kind: 'warn', text: `Alcor cannot read the amounts added to ${pool(data)}. Read every field below.` }],
      }
    }

    const desired = parsed.filter((amount) => amount.units > 0n)
    return {
      title: 'Add liquidity',
      liquidity: { owner: String(data.owner), desired, sub: pool(data) },
      rows: desired.length ? [{ dir: 'out', label: 'You add up to', amount: desired.map(formatAmount), sub: pool(data) }] : [],
      risks: [],
    }
  },
  // Zero liquidity takes nothing out: it only updates the fees a `collect` then takes.
  // Zero minimums are what the app always sends; "at least 0" reads as receiving nothing.
  subliquid: (data) => {
    if (/^0+$/.test(String(data.liquidity))) return { title: 'Update fees', side: true, rows: [], risks: [] }

    const minimums = [data.tokenAMin, data.tokenBMin].map((text) => parseAmount(text, null))
    if (minimums.some((amount) => !amount)) {
      return {
        title: 'Remove liquidity',
        rows: [],
        risks: [{ kind: 'warn', text: `Alcor cannot read the amounts taken from ${pool(data)}. Read every field below.` }],
      }
    }

    const row = minimums.some((amount) => amount.units > 0n)
      ? { dir: 'in', label: 'You receive at least', amount: minimums.map(formatAmount), sub: pool(data) }
      : { dir: 'in', label: 'You withdraw', amount: minimums.map((amount) => amount.symbol).join(' / '), sub: pool(data) }
    return { title: 'Remove liquidity', rows: [row], risks: [] }
  },
  // collect maximums mean "take everything" and are huge, so no amounts.
  collect: (data) => ({
    title: 'Collect fees',
    rows: [{ dir: 'in', label: 'Earned fees', amount: 'all', sub: pool(data) }],
    risks:
      String(data.recipient) === String(data.owner)
        ? []
        : [{ kind: 'danger', text: `The fees go to ${data.recipient}, not to ${data.owner}.` }],
  }),
  withdraw: (data) => ({
    title: 'Withdraw from Alcor',
    rows: [assetRow('in', 'You receive', data.assetInput?.quantity, `from ${data.assetInput?.contract} token`)],
    risks: [],
  }),
  getreward: (data) => ({
    title: 'Claim farm reward',
    rows: [{ dir: 'in', label: 'Farm reward', amount: 'all earned', sub: `position #${data.posId}` }],
    risks: [],
  }),
  stake: (data) => ({
    title: 'Stake in farm',
    rows: [{ dir: 'out', label: 'Position', amount: `#${data.posId}`, sub: 'into the farm' }],
    risks: [],
  }),
  unstake: (data) => ({
    title: 'Unstake from farm',
    rows: [{ dir: 'in', label: 'Position', amount: `#${data.posId}`, sub: 'out of the farm' }],
    risks: [],
  }),
  stakelastpos: () => ({
    title: 'Stake in farm',
    rows: [{ dir: 'out', label: 'Position', amount: 'the new one', sub: 'into the farm' }],
    risks: [],
  }),
  unstakepos: (data) => ({
    title: 'Unstake from farm',
    rows: [{ dir: 'in', label: 'Position', amount: `#${data.posId}`, sub: 'out of the farm' }],
    risks: [],
  }),
  transferpos: (data) => ({
    title: 'Transfer position',
    rows: [],
    risks: [{ kind: 'danger', text: `The position in ${pool(data)} goes to ${data.to}. Whoever holds it owns the liquidity.` }],
  }),
  // The farm pays out what `incentreward#<id>` transfers bring; `rewardToken` is zero, it names the token.
  newincentive: (data, chain) => {
    const reward = parseAmount(data.rewardToken?.quantity, String(data.rewardToken?.contract ?? ''))
    const days = Number(data.duration) / DAY
    if (!reward || !Number.isInteger(days) || days < 1) {
      return {
        title: 'Create farm',
        rows: [],
        risks: [{ kind: 'warn', text: `Alcor cannot read the farm created for ${pool(data)}. Read every field below.` }],
      }
    }

    const sub = [`rewards in ${reward.symbol}`, issuedBy(chain, [reward]), `over ${days} day${days === 1 ? '' : 's'}`]
    return {
      title: 'Create farm',
      rows: [{ dir: 'in', label: 'New farm', amount: pool(data), sub: sub.filter(Boolean).join(' · ') }],
      risks: [],
    }
  },
  lockpos: (data) => ({
    title: 'Lock position',
    rows: [],
    risks: [
      {
        kind: 'warn',
        text: `The liquidity in ${pool(data)} stays locked until ${new Date(Number(data.unlockTime) * 1000).toUTCString()}.`,
      },
    ],
  }),
}

function poolAction(chain, action) {
  const leg = POOL_ACTIONS[action.name](action.data ?? {}, chain)
  return { ...leg, rows: leg.rows.filter(Boolean) }
}

// ── eosio: staking, RAM, refunds ──────────────────────────────────────────
//
// What the app's resources panel sends. Proton stakes XPR with its own pair of actions.

// A zero side of delegatebw is left out: the row would say "0 WAX".
const stakeRow = (dir, label, text, sub) => {
  const row = assetRow(dir, label, text, sub)
  return row && /[1-9]/.test(row.amount) ? row : null
}

const forOther = (who, whom, text) => (String(who) === String(whom) ? [] : [{ kind: 'warn', text }])

const SYSTEM_ACTIONS = {
  delegatebw: (data) => ({
    title: 'Stake',
    rows: [
      stakeRow('out', 'You stake for CPU', data.stake_cpu_quantity, `for ${data.receiver}`),
      stakeRow('out', 'You stake for NET', data.stake_net_quantity, `for ${data.receiver}`),
    ],
    risks: data.transfer
      ? [{ kind: 'danger', text: `The staked tokens become ${data.receiver}'s. You cannot unstake them back.` }]
      : forOther(data.from, data.receiver, `The resources go to ${data.receiver}. You can unstake them back.`),
  }),
  undelegatebw: (data) => ({
    title: 'Unstake',
    rows: [
      stakeRow('in', 'You unstake from CPU', data.unstake_cpu_quantity, 'claimable after 3 days'),
      stakeRow('in', 'You unstake from NET', data.unstake_net_quantity, 'claimable after 3 days'),
    ],
    risks: [],
  }),
  stakexpr: (data) => ({
    title: 'Stake',
    rows: [stakeRow('out', 'You stake', data.stake_xpr_quantity, `for ${data.receiver}`)],
    risks: forOther(data.from, data.receiver, `The resources go to ${data.receiver}. You can unstake them back.`),
  }),
  unstakexpr: (data) => ({
    title: 'Unstake',
    rows: [stakeRow('in', 'You unstake', data.unstake_xpr_quantity, 'claimable after the unstake period')],
    risks: [],
  }),
  buyram: (data) => ({
    title: 'Buy RAM',
    rows: [assetRow('out', 'You pay', data.quant, `RAM for ${data.receiver}`)],
    risks: forOther(data.payer, data.receiver, `The RAM goes to ${data.receiver}, not to ${data.payer}.`),
  }),
  sellram: (data) => ({
    title: 'Sell RAM',
    rows: [{ dir: 'out', label: 'You sell', amount: `${groupDigits(String(data.bytes))} bytes`, sub: 'of RAM, at the market price' }],
    risks: [],
  }),
  refund: (data) => ({
    title: 'Claim unstaked tokens',
    rows: [{ dir: 'in', label: 'Unstaked tokens', amount: 'all due', sub: `to ${data.owner}` }],
    risks: [],
  }),
  voterclaim: (data) => ({
    title: 'Claim vote reward',
    rows: [{ dir: 'in', label: 'Vote reward', amount: 'all earned', sub: `to ${data.owner}` }],
    risks: [],
  }),
}

function systemAction(chain, action) {
  const leg = SYSTEM_ACTIONS[action.name](action.data ?? {})
  return { ...leg, rows: leg.rows.filter(Boolean) }
}

// ── bridge.alcor: Telos ↔ Ethereum, BNB Chain, Polygon, WAX, XPR, Vaulta, Sui, TON, NEAR ──
//
// A deposit lands on Telos in two steps: a proof anyone may push (the light client learns
// a block, the gateway `credit`s the deposit out of it), then the owner's `claim`. A proof
// moves none of the signer's money, it only bills its rows to `payer`. Leaving is a
// transfer into the bridge that names where the tokens arrive in the memo.

const LIGHT_CLIENT_PROOFS = new Set(['proveroot', 'prove'])

function bridgeProof(chain, action) {
  return { title: `Prove ${chain.bridge.lightClients[action.account]} block`, risks: [] }
}

function bridgeCredit(chain, action) {
  return { title: `Credit ${chain.bridge.gateways[action.account]} deposit`, risks: [] }
}

function bridgeClaim(chain, action) {
  const { owner, sym_code: symbol } = action.data ?? {}
  return {
    title: `Claim bridged ${symbol}`,
    rows: [{ dir: 'in', label: 'You collect', amount: `all credited ${symbol}`, sub: `to ${owner}` }],
    risks: [],
  }
}

// Only the order's `back` may sign it, and it takes the order as it arrived, unswapped.
function routeCancel(chain, action) {
  return {
    title: 'Take bridged tokens unswapped',
    rows: [{ dir: 'in', label: 'You take as it arrived', amount: `swap #${action.data?.id}`, sub: `from ${BRIDGE.route} · not swapped` }],
    risks: [],
  }
}

const networkName = (domain) => (Object.hasOwn(BRIDGE.networks, domain) ? BRIDGE.networks[domain] : `network #${domain}`)

// A leg, as the ledger reads a withdrawal: `<domain>:<recipient>[:<fee>[:<memo>]]`. The fee is
// in canonical units of what the leg carries; the memo, everything after the third colon, is
// what the far side pays out with. `null` for one the ledger refuses.
function parseLeg(text) {
  const [domain, recipient, feeText, ...rest] = text.split(':')
  const memo = rest.join(':')
  if (!/^[1-9]\d{0,19}$/.test(domain) || !recipient) return null
  if (feeText !== undefined && !/^\d{1,19}$/.test(feeText)) return null
  if (rest.length && !memo) return null

  return { domain, network: networkName(domain), recipient, feeText, memo }
}

// Who the far side pays. To NEAR the recipient is the sha256 of the account id and the memo
// is the id in the clear; the ledger pays the hash whatever the memo says, so the name is
// shown only when it matches.
function farSide({ domain, network, recipient, memo }) {
  if (domain !== BRIDGE.near || !memo) return { network, recipient, memo, risks: [] }

  const hash = `0x${Checksum256.hash(Bytes.from(memo, 'utf8')).hexString}`
  if (hash === recipient.toLowerCase()) return { network, recipient: memo, memo: '', risks: [] }

  const text = `The memo names ${memo} on NEAR, but the tokens go to another account: ${recipient}.`
  return { network, recipient, memo, risks: [{ kind: 'danger', text }] }
}

// Telos out: a leg, the recipient an address or an account of the leg's network.
function bridgeWithdraw(chain, { from, to, amount, memo }) {
  const leg = parseLeg(memo)
  const fee = leg ? courierFee(amount, leg.feeText) : undefined
  if (fee === undefined) return unreadBridgeMemo(chain, { to, amount, memo })

  return bridged(chain, { from, amount, to, fee, ...farSide(leg) })
}

// Into Telos from a vault network: `<telos account>[:<memo>]`, or a hop further on.
function bridgeDeposit(chain, { from, to, amount, memo }) {
  if (memo.startsWith(`${BRIDGE.hop}:`)) return bridgeHop(chain, { from, to, amount, memo })

  const at = memo.indexOf(':')
  const [recipient, rest] = at < 0 ? [memo, ''] : [memo.slice(0, at), memo.slice(at + 1)]
  if (!recipient) return unreadBridgeMemo(chain, { to, amount, memo })

  return bridged(chain, { from, amount, to, network: 'Telos', legs: true, recipient, memo: rest })
}

// Through Telos to a third network: `hop.alcor:<leg>|<domain>:<refund>[|<memo>]`. The refund is
// where a refused crossing comes back, with no fee. The far side's memo follows the leg's fee
// or comes third, never both.
function bridgeHop(chain, { from, to, amount, memo }) {
  const [destination, refund = '', ...rest] = memo.slice(BRIDGE.hop.length + 1).split('|')
  const leg = parseLeg(destination)
  const back = parseLeg(refund)
  const fee = leg ? courierFee(amount, leg.feeText) : undefined
  if (fee === undefined || !back || back.feeText !== undefined || (leg.memo && rest.length)) {
    return unreadBridgeMemo(chain, { to, amount, memo })
  }

  const far = farSide({ ...leg, memo: leg.memo || rest.join('|') })
  const out = bridged(chain, { from, amount, to, note: 'through Telos', fee, ...far })
  if (back.domain === chain.bridge.domain && back.recipient === from) return out

  const text = `If the bridge refuses it, it comes back to ${back.recipient} on ${back.network}, not to ${from} on ${chain.name}.`
  return { ...out, risks: [...out.risks, { kind: 'warn', text }] }
}

// The bridge parks what it cannot read and sends it home later, or refuses it.
function unreadBridgeMemo(chain, transfer) {
  const leg = plainTransfer(chain, transfer)
  const text = 'Alcor does not recognise this bridge memo — there is no way to check where it arrives.'
  return { ...leg, risks: [...leg.risks, { kind: 'warn', text }] }
}

// The recipient lives in the memo, so it is shown whole. `legs`: whether `route.alcor` on
// `network` may deliver to another network — only on Telos, where the bridge keeps routes.
function bridged(chain, { from, amount, to, note, fee = null, network, legs = false, recipient, memo, risks = [] }) {
  const leg = { title: `Bridge ${amount.symbol} to ${network}`, out: { amount, to, note }, risks }
  if (recipient === BRIDGE.route) {
    const swap = routeSwap(chain, { from, amount, network, legs, memo, leg })
    return withCourierFee(swap, amount, fee, network, 'what you send')
  }

  const received = fee ? formatAmount({ ...amount, units: amount.units - fee.units }) : null
  const sub = [`on ${network}`, received, memo ? `memo “${memo}”` : null].filter(Boolean).join(' · ')
  return withCourierFee({ ...leg, rows: [{ dir: 'in', label: 'Arrives at', amount: recipient, sub }] }, amount, fee, network, 'what you send')
}

// The ledger's courier fee on a leg out: canonical units on Telos, taken out of the amount
// and paid to whoever delivers it over there. Fixed when signed: the far side pays exactly
// this, whatever the gas. Every vault lists its tokens at scale 1 (`yarn abis --check`), so a
// canonical unit is a unit of the token sent. `null` for none, `undefined` for one the
// ledger refuses.
function courierFee(amount, text = '0') {
  if (!/^\d{1,19}$/.test(text)) return undefined
  const units = BigInt(text)
  if (!units) return null
  return units < amount.units ? { ...amount, units } : undefined
}

// More than a tenth goes to the courier: a broken quote, or an app paying someone else.
function withCourierFee(leg, base, fee, network, source) {
  if (!fee) return leg

  const row = { dir: 'out', label: 'Delivery fee', amount: formatAmount(fee), sub: `out of ${source} · to whoever delivers it on ${network}` }
  const risks = fee.units * 10n > base.units
    ? [{ kind: 'warn', text: `The delivery fee is more than a tenth of ${source}: ${formatAmount(fee)} goes to whoever delivers it on ${network}, not to the recipient.` }]
    : []
  return { ...leg, rows: [...leg.rows, row], risks: [...leg.risks, ...risks] }
}

// `route.alcor` swaps on arrival: `<to>|<least out>@<contract>|<deadline>[|<back>]`. `to` gets
// at least that much; `back` (`to` without its fee and memo when left out) gets the token
// that arrived, as is, when no route gives the least by the deadline. Where `legs`, `to` is
// a leg with its fee in the token bought, and `back` one with its fee in the token that arrived.
//
// A market order signs no price: zero least and `market` for the deadline, the least set by
// Alcor's executor when it swaps, within 7 days; its leg carries no fee, which a zero least
// leaves no room for. `|<refund>|<domain>:<from>` after it sends what is not swapped to
// `refund` on that network.
const MARKET = 'market'

function routeSwap(chain, { from, amount, network, legs, memo, leg }) {
  const fields = memo.split('|')
  const [toText, least = '', deadline = ''] = fields
  const market = deadline === MARKET
  const refunds = market && fields.length === 5
  const minimum = parseAmountAt(least)
  const to = routeTarget(chain, toText, network, legs)
  const back = refunds ? routeRefund(fields[3], fields[4], legs)
    : fields.length === 4 ? routeTarget(chain, fields[3], network, legs)
    : to && { ...to, feeText: undefined, memo: '' }

  const shaped = (fields.length === 3 || fields.length === 4 || refunds) && minimum && to && back && !back.memo
  const toFee = shaped ? courierFee(minimum, to.feeText) : undefined
  const backFee = shaped ? courierFee(amount, back.feeText) : undefined
  const timed = market ? minimum?.units === 0n : /^\d{1,10}$/.test(deadline)
  if (toFee === undefined || backFee === undefined || !timed) {
    return {
      ...leg,
      rows: [{ dir: 'in', label: 'Arrives at', amount: BRIDGE.route, sub: `on ${network}` }],
      risks: [{ kind: 'warn', text: 'Alcor does not recognise this swap memo — there is no way to check who receives what.' }],
    }
  }

  const far = to.domain ? farSide(to) : { ...to, risks: [] }
  const unless = market ? 'if not swapped within 7 days' : `if not swapped by ${utcDate(deadline)}`
  const sub = [`on ${far.network}`, to.domain ? `bought on ${network} as ${minimum.contract} token` : `${minimum.contract} token`]
  if (far.memo) sub.push(`memo “${far.memo}”`)

  const risks = [...far.risks]
  // Market orders are priced by Alcor's executor. The contract before 2026-10-13 swapped a
  // zero least at any price; the current one refunds it.
  if (market) risks.push({ kind: 'danger', text: 'No minimum is signed — Alcor’s executor sets the price when it swaps.' })
  else if (minimum.units === 0n) risks.push({ kind: 'danger', text: 'No minimum was set — the swap on arrival may go through at any price.' })

  const less = backFee ? ` (less ${formatAmount(backFee)} for delivery)` : ''
  if (sameDestination(back, to)) {
    sub.push(`else ${amount.symbol}${less} ${unless}`)
  } else if (back.domain && back.domain === chain.bridge?.domain && back.recipient === from) {
    sub.push(`else ${amount.symbol} back to you on ${back.network}${less} ${unless}`)
  } else {
    risks.push({ kind: 'warn', text: `The ${amount.symbol} goes to ${back.recipient} on ${back.network}${less} ${unless}, not to ${far.recipient}.` })
  }

  const arrives = toFee ? { ...minimum, units: minimum.units - toFee.units } : minimum
  const swap = {
    ...leg,
    title: `Bridge ${amount.symbol} → ${minimum.symbol} on ${far.network}`,
    rows: [{ dir: 'in', label: market ? 'Arrives as' : 'Arrives as at least', amount: market ? `${minimum.symbol} at market` : formatAmount(arrives), to: far.recipient, sub: sub.join(' · ') }],
    risks,
  }
  return withCourierFee(swap, minimum, toFee, far.network, `the ${minimum.symbol} bought`)
}

// An account on the swap's network or, where `legs`, a leg. The contract refuses itself, the
// bridge and the hop as recipients.
function routeTarget(chain, text, network, legs) {
  if (!text.includes(':')) {
    const own = [BRIDGE.route, BRIDGE.hop, chain.bridge?.contract ?? chain.bridge?.vault]
    return /^[a-z1-5.]{1,12}$/.test(text) && !own.includes(text) ? { network, recipient: text, memo: '' } : null
  }
  return legs ? parseLeg(text) : null
}

// A market order's refund address, a recipient with no network, on the network of the leg
// the deposit came from.
function routeRefund(refund, cameFrom, legs) {
  const leg = legs ? parseLeg(cameFrom) : null
  if (!refund || refund.includes(':') || !leg || leg.feeText !== undefined || leg.memo) return null
  return { domain: leg.domain, network: leg.network, recipient: refund, memo: '' }
}

// EVM addresses are one address in any case.
const sameDestination = (a, b) => a.network === b.network && a.recipient.toLowerCase() === b.recipient.toLowerCase()

const utcDate = (seconds) =>
  `${new Date(Number(seconds) * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })} UTC`

// eosio.token's `open`: an empty balance row, so a contract that pays only into an existing
// row (book.alcor) can pay out. No tokens move; the RAM payer pays for the row.
const OPEN_FIELDS = ['owner', 'symbol', 'ram_payer']

function isTokenOpen(action) {
  const fields = Object.keys(action.data ?? {})
  return action.name === 'open' && fields.length === OPEN_FIELDS.length && OPEN_FIELDS.every((field) => fields.includes(field))
}

function tokenOpen(chain, action) {
  const { owner, symbol, ram_payer: payer } = action.data
  const name = String(symbol).split(',').pop()
  const issuer = action.account === chain.systemToken.contract ? null : `${action.account} token`
  const paid = String(payer) === String(owner) ? 'a few bytes of your RAM' : `RAM paid by ${payer}`
  return {
    title: `Open ${name} balance`,
    side: true,
    rows: [{ dir: 'in', label: `Balance for ${owner}`, amount: name, sub: [issuer, paid].filter(Boolean).join(' · ') }],
    risks: [],
  }
}

function unknown(action) {
  return {
    title: `${action.account} · ${action.name}`,
    risks: [{ kind: 'warn', text: `Alcor does not recognise ${action.account}::${action.name}. Read every field below.`, unknownAction: true }],
  }
}

function transfer(chain, action, markets) {
  const data = action.data ?? {}
  const to = String(data.to ?? '')
  const amount = parseAmount(data.quantity, action.account)

  if (!amount) {
    return {
      title: `Transfer to ${to}`,
      heading: { lead: 'Transfer to', account: to },
      risks: [{ kind: 'warn', text: `Alcor cannot read the amount “${data.quantity}”. Read every field below.` }],
    }
  }

  const leg = receiverDecoder(chain, to)(chain, { from: String(data.from ?? ''), to, amount, memo: String(data.memo ?? '') }, markets)
  // Both ways: a fake sent is as wrong as a fake that comes back for real money.
  const fakes = [amount, leg.receive].map((token) => fakeNative(chain, token)).filter(Boolean)
  return { ...leg, risks: [...fakes, ...leg.risks] }
}

// Anyone can issue a "TLOS": only the contract tells the real network token apart.
function fakeNative(chain, token) {
  const native = chain.systemToken
  if (!token || token.symbol !== native.symbol || token.contract === native.contract) return null
  return {
    kind: 'danger',
    text: `This ${token.symbol} is not the real one: it is issued by ${token.contract}, not ${native.contract}.`,
  }
}

// AMM: `<tag>#<route>#<recipient>#<amount>@<contract>#<deadline>`. `swapexactin`: the
// amount is the minimum to receive. `swapexactout`: it is exactly what arrives, the transfer
// is the most it may take, and the change goes back to the sender. A split route is one
// transfer per route; legs merge only if everything but amounts and route matches.
const SWAP_TAGS = new Set(['swapexactin', 'swapexactout'])

// Farms: the fee is consumed by the sender's next `newincentive`; a reward goes to the farm
// with that id, and the contract refuses it unless the sender created that farm. The id
// 2^64 − 1 is the contract's "newest farm": how a farm is funded in the transaction that
// creates it, before its id is known (alcor_staker.cpp GetlastIncentiveId).
const FARM_FEE = 'activeincent'
const FARM_REWARD = /^incentreward#(\d{1,20})$/
const NEWEST_FARM = '18446744073709551615'

function swap(chain, { from, to, amount, memo }) {
  if (memo === DEPOSIT) return { title: 'Deposit to Alcor', out: { amount, to }, deposit: { amount, from }, risks: [] }
  if (memo === FARM_FEE) return { title: 'Farm creation fee', side: true, out: { amount, to, note: 'farm creation fee' }, risks: [] }

  const farm = memo.match(FARM_REWARD)?.[1]
  if (farm) {
    const which = farm === NEWEST_FARM ? 'the newest farm' : `farm #${farm}`
    const note = `reward for ${which} · paid out to stakers`
    return { title: 'Fund farm', side: true, out: { amount, to, note }, risks: [] }
  }

  const [tag, , recipient, amountOut] = memo.split('#')
  const exactOut = tag === 'swapexactout'
  const parsed = SWAP_TAGS.has(tag) ? parseAmountAt(amountOut ?? '') : null
  // The contract rejects an exact-out of zero; it must not read as "any price" here.
  const receive = exactOut && parsed?.units === 0n ? null : parsed
  const title = receive ? `Swap ${amount.symbol} → ${receive.symbol}` : `Swap via ${to}`

  // The recipient lives in the memo: change one word and `to` still looks right. It sits
  // in the third field whatever the tag, so it is checked before the memo is recognised.
  const risks =
    recipient && recipient !== from ? [{ kind: 'danger', text: `The proceeds go to ${recipient}, not to ${from}.` }] : []

  if (!receive || !recipient) {
    return {
      title,
      out: { amount, to },
      risks: [
        ...risks,
        { kind: 'warn', text: 'Alcor does not recognise this swap memo — there is no way to check what comes back.' },
      ],
    }
  }

  if (receive.units === 0n) {
    risks.push({ kind: 'danger', text: 'No minimum was set — this swap goes through at any price.' })
  }

  return {
    title,
    key: [tag, to, from, recipient, tokenKey(amount), tokenKey(receive)].join('|'),
    out: { amount, to },
    receive,
    exactOut,
    risks,
  }
}

// Spot: `450.0000 USDT@usdt.alcor` — the whole memo is the amount asked for. With `|min`
// it is a market order that reverts unless at least that amount arrives.
const MARKET_MIN = '|min'

function parseOrder(memo) {
  return parseAmountAt(memo.endsWith(MARKET_MIN) ? memo.slice(0, -MARKET_MIN.length) : memo)
}

function spotOrder(chain, { to, amount, memo }) {
  const title = 'Order on Alcor'
  const receive = parseOrder(memo)

  if (!receive) {
    return {
      title,
      out: { amount, to },
      risks: [{ kind: 'warn', text: 'Alcor does not recognise this order memo — there is no way to check what comes back.' }],
    }
  }

  // Zero on spot is a market order at any price, with `|min` or without.
  const risks =
    receive.units === 0n ? [{ kind: 'danger', text: 'No minimum was set — this order fills at any price.' }] : []

  return { title, out: { amount, to }, receive, risks }
}

// ── book.alcor: the order book ────────────────────────────────────────────
//
// Orders trade on balances inside the contract: a transfer in is a deposit credited to the
// sender, `withdraw` takes it out. Sizes are lots and prices are quote units per lot; only
// the market row (lot, base, quote) turns them into tokens. It comes from the chain,
// confirmed by a second node (`readBookMarkets` in sign.js); without it the order shows in
// contract units, with a warning.

const BOOK_SWAP = 'swap#'
// `swap#<market>#<least out, in units of the token bought>[#<recipient>]`, the sender by default.
const BOOK_SWAP_MEMO = /^swap#(\d{1,20})#(\d{1,20})(?:#([a-z1-5.]{1,12}))?$/

const BOOK_MARKET_ACTIONS = new Set(['placeorder', 'buyquote', 'cancelall'])

/** Ids of the markets this summary reads, for `readBookMarkets`. */
export function bookMarketIds(chain, actions) {
  const book = chain.alcor.book
  if (!book) return []

  const ids = actions.flatMap((action) => {
    const data = action.data ?? {}
    if (action.account === book && BOOK_MARKET_ACTIONS.has(action.name)) return [String(data.market_id)]
    if (action.name === 'transfer' && String(data.to) === book) {
      const swap = parseBookSwap(String(data.memo ?? ''))
      return swap ? [swap.market] : []
    }
    return []
  })
  return [...new Set(ids)].filter((id) => /^\d{1,20}$/.test(id))
}

function parseBookSwap(memo) {
  const match = memo.match(BOOK_SWAP_MEMO)
  return match ? { market: match[1], least: BigInt(match[2]), recipient: match[3] ?? null } : null
}

const BUY = 0
const SELL = 1

const ORDER_FLAGS = {
  0: 'stays in the book until filled or cancelled',
  1: 'post-only: rests in the book, never trades on arrival',
  2: 'what does not fill at once is cancelled',
  4: 'fills in full at once, or not at all',
  8: 'post-only: skipped if it would trade on arrival',
}

const uint = (value) => (/^\d{1,20}$/.test(String(value)) ? BigInt(value) : null)
const tokenAmount = (token, units) => ({ units, precision: token.precision, symbol: token.symbol, contract: token.contract })
const sameToken = (a, b) => a.contract === b.contract && a.symbol === b.symbol && a.precision === b.precision

/** What a market gives for `paid`, or null when it does not trade it. */
function boughtOn(market, paid) {
  if (!market || !paid) return null
  if (sameToken(market.base, paid)) return market.quote
  return sameToken(market.quote, paid) ? market.base : null
}

const joined = (...parts) => parts.filter(Boolean).join(' · ')
const pair = (market) => `${market.base.symbol}/${market.quote.symbol}`

// Quote per one base token: exact where the lot divides it, marked `≈` where it does not.
const PRICE_DIGITS = 6

function unitPrice({ base, quote, lot }, perLot) {
  const scaled = perLot * 10n ** BigInt(base.precision + PRICE_DIGITS)
  const text = formatAmount({ units: scaled / lot, precision: quote.precision + PRICE_DIGITS, symbol: quote.symbol })
  return `${scaled % lot === 0n ? '' : '≈ '}${text} per ${base.symbol}`
}

const feeOf = (market) => (market.feeBps > 0 ? `${market.feeBps / 100}%` : null)

const uncheckedMarket = (chain, id) => ({
  kind: 'warn',
  text: `Alcor could not check market #${id} with two ${chain.name} nodes, so the amounts below are in the contract's units. Read every field below.`,
})

const unreadableOrder = (action) => ({
  kind: 'warn',
  text: `Alcor cannot read this ${action}. Read every field below.`,
})

function placeOrder(chain, data, markets) {
  const side = Number(data.side)
  const price = uint(data.price)
  const qty = uint(data.qty)
  const id = String(data.market_id)
  const market = markets.get(id)
  const verb = side === BUY ? 'Buy' : 'Sell'

  if ((side !== BUY && side !== SELL) || !price || !qty || !Object.hasOwn(ORDER_FLAGS, data.flags)) {
    return { title: 'Order on Alcor', rows: [], risks: [unreadableOrder('order')] }
  }

  const expires = Number(data.expires_at) > 0 ? `expires ${utcDate(data.expires_at)}` : null
  const lasts = joined(ORDER_FLAGS[data.flags], expires)

  if (!market) {
    return {
      title: `${verb} order`,
      rows: [
        {
          dir: side === BUY ? 'in' : 'out',
          label: side === BUY ? 'You buy' : 'You sell',
          amount: `${groupDigits(String(qty))} lots`,
          sub: joined(`market #${id}`, `${groupDigits(String(price))} units per lot`, lasts),
        },
      ],
      risks: [uncheckedMarket(chain, id)],
    }
  }

  const base = tokenAmount(market.base, qty * market.lot)
  const quote = tokenAmount(market.quote, qty * price)
  const fee = feeOf(market)
  const sized = { amount: formatAmount(base), sub: joined(issuerOf(chain, base), lasts) }
  const priced = (feeNote) => ({
    amount: formatAmount(quote),
    sub: joined(`at ${unitPrice(market, price)}`, fee && feeNote, issuerOf(chain, quote)),
  })
  const rows =
    side === BUY
      ? [
          { dir: 'out', label: 'You pay at most', ...priced(`plus up to ${fee} fee`) },
          { dir: 'in', label: 'You buy', ...sized },
        ]
      : [
          { dir: 'out', label: 'You sell', ...sized },
          { dir: 'in', label: 'You receive at least', ...priced(`before a fee of up to ${fee}`) },
        ]

  return { title: `${verb} ${market.base.symbol}`, rows, risks: [] }
}

// A market buy for an amount: spends up to `quote`, fees included, at no more than `max_price`.
function buyQuote(chain, data, markets) {
  const spend = uint(data.quote)
  const max = uint(data.max_price)
  const id = String(data.market_id)
  const market = markets.get(id)

  if (!spend || !max) return { title: 'Order on Alcor', rows: [], risks: [unreadableOrder('order')] }

  if (!market) {
    return {
      title: 'Buy order',
      rows: [
        {
          dir: 'out',
          label: 'You pay at most',
          amount: `${groupDigits(String(spend))} units`,
          sub: joined(`market #${id}`, `up to ${groupDigits(String(max))} units per lot`),
        },
      ],
      risks: [uncheckedMarket(chain, id)],
    }
  }

  const quote = tokenAmount(market.quote, spend)
  return {
    title: `Buy ${market.base.symbol}`,
    rows: [
      { dir: 'out', label: 'You pay at most', amount: formatAmount(quote), sub: joined(issuerOf(chain, quote), 'fees included') },
      {
        dir: 'in',
        label: 'You buy',
        amount: market.base.symbol,
        sub: joined(issuerOf(chain, market.base), `as much as it buys at up to ${unitPrice(market, max)}`, 'what is unspent stays on Alcor'),
      },
    ],
    risks: [],
  }
}

function bookWithdraw(chain, data) {
  const owner = String(data.owner)
  const to = String(data.to)
  const amount = parseAmount(data.quantity, String(data.contract))
  if (!amount) {
    return { title: 'Withdraw from Alcor', rows: [], risks: [{ kind: 'warn', text: `Alcor cannot read the amount “${data.quantity}”. Read every field below.` }] }
  }

  const own = to === owner
  return {
    title: 'Withdraw from Alcor',
    // A step of the order beside it: the transaction is named by the order.
    side: own,
    rows: [{ dir: 'in', label: own ? 'You receive' : `${to} receives`, amount: formatAmount(amount), sub: joined(issuerOf(chain, amount), 'from your Alcor balance') }],
    risks: own ? [] : [{ kind: 'danger', text: `The withdrawal goes to ${to}, not to ${owner}.` }],
  }
}

const RETURNS = 'what it holds returns to your Alcor balance'

const BOOK_ACTIONS = {
  placeorder: placeOrder,
  buyquote: buyQuote,
  withdraw: bookWithdraw,
  // Anyone may cancel an expired order; what it holds goes to its owner either way.
  cancel: (chain, data) => ({
    title: 'Cancel order',
    rows: [{ dir: 'in', label: 'Order', amount: `#${data.order_id}`, sub: RETURNS }],
    risks: [],
  }),
  // An OCO pair goes with it.
  canceltrig: (chain, data) => ({
    title: 'Cancel trigger order',
    rows: [{ dir: 'in', label: 'Trigger order', amount: `#${data.trigger_id}`, sub: RETURNS }],
    risks: [],
  }),
  reduceorder: (chain, data) => ({
    title: 'Reduce order',
    rows: [{ dir: 'in', label: 'Order', amount: `#${data.order_id}`, sub: `down to ${data.qty_rem} lots · the rest returns to your Alcor balance` }],
    risks: [],
  }),
  cancelall: (chain, data, markets) => {
    const id = String(data.market_id)
    const market = markets.get(id)
    return {
      title: 'Cancel orders',
      rows: [
        {
          dir: 'in',
          label: 'All orders',
          amount: market ? pair(market) : `market #${id}`,
          sub: joined(market && `market #${id}`, 'trigger orders too', 'what they hold returns to your Alcor balance'),
        },
      ],
      risks: [],
    }
  },
}

function bookAction(chain, action, markets) {
  return BOOK_ACTIONS[action.name](chain, action.data ?? {}, markets)
}

// Any memo but `swap#…` is a deposit: the contract does not read it.
function bookTransfer(chain, { from, to, amount, memo }, markets) {
  if (!memo.startsWith(BOOK_SWAP)) {
    return { title: 'Deposit to Alcor', side: true, out: { amount, to, note: 'to your Alcor balance' }, risks: [] }
  }

  const swap = parseBookSwap(memo)
  const title = `Swap via ${to}`
  if (!swap) {
    return {
      title,
      out: { amount, to },
      risks: [{ kind: 'warn', text: 'Alcor does not recognise this swap memo — there is no way to check what comes back.' }],
    }
  }

  const recipient = swap.recipient ?? from
  const risks = recipient === from ? [] : [{ kind: 'danger', text: `The proceeds go to ${recipient}, not to ${from}.` }]

  const market = markets.get(swap.market)
  if (!market) return { title, out: { amount, to }, risks: [...risks, uncheckedMarket(chain, swap.market)] }

  const bought = boughtOn(market, amount)
  if (!bought) {
    return {
      title,
      out: { amount, to },
      risks: [...risks, { kind: 'warn', text: `Market #${swap.market} trades ${pair(market)}, not this ${amount.symbol} — there is no way to check what comes back.` }],
    }
  }

  const receive = tokenAmount(bought, swap.least)
  if (swap.least === 0n) risks.push({ kind: 'danger', text: 'No minimum was set — this swap goes through at any price.' })

  return {
    title: `Swap ${amount.symbol} → ${receive.symbol}`,
    key: [BOOK_SWAP, to, from, recipient, tokenKey(amount), tokenKey(receive)].join('|'),
    out: { amount, to },
    receive,
    risks,
  }
}

const swapContracts = (chain) => [chain.alcor.swap, chain.alcor.book].filter(Boolean).join(' or ')

// A transfer outside Alcor. An Alcor-grammar memo to a foreign address is a fake swap
// or order, and the money goes to whoever wrote it.
function plainTransfer(chain, { to, amount, memo }) {
  const risks = []

  if (memo.startsWith('swapexact') || memo.startsWith(BOOK_SWAP)) {
    risks.push({
      kind: 'danger',
      text: `The memo asks for a swap, but the money goes to ${to} — Alcor swaps through ${swapContracts(chain)}.`,
    })
  } else if (parseOrder(memo)) {
    risks.push({
      kind: 'danger',
      text: chain.alcor.spot
        ? `The memo looks like an Alcor order, but the money goes to ${to} — Alcor trades through ${chain.alcor.spot}.`
        : `The memo looks like an Alcor order, but the money goes to ${to} — Alcor has no order book on ${chain.name}.`,
    })
  }

  return {
    title: `Transfer to ${to}`,
    heading: { lead: 'Transfer to', account: to },
    out: { amount, to, note: memo ? `memo “${memo}”` : undefined },
    risks,
  }
}

// ── merging and output ────────────────────────────────────────────────────

/**
 * Alcor adds liquidity in two steps: a `deposit` per token, then `addliquid` takes up to
 * that much from the balance; what it leaves stays there, withdrawable. Deposits that
 * equal the desired amounts exactly, from the position's owner, read as one row.
 * Anything else stays apart: a deposit that does not match is money that moves on its own.
 */
function foldDeposits(chain, legs) {
  const used = new Set()

  const folded = legs.map((leg) => {
    if (!leg.liquidity?.desired.length) return leg

    const free = legs.filter((other) => other.deposit && !used.has(other))
    const matched = []
    for (const want of leg.liquidity.desired) {
      const deposit = free.find(
        (other) =>
          !matched.includes(other) &&
          other.deposit.from === leg.liquidity.owner &&
          sameUnits(other.deposit.amount, want)
      )
      if (!deposit) return leg
      matched.push(deposit)
    }

    for (const deposit of matched) used.add(deposit)
    const amounts = matched.map((deposit) => deposit.deposit.amount)
    const sub = [leg.liquidity.sub, issuedBy(chain, amounts), 'the rest stays on Alcor']
    return {
      ...leg,
      rows: [{ dir: 'out', label: 'You add up to', amount: amounts.map(formatAmount), sub: sub.filter(Boolean).join(' · ') }],
    }
  })

  return folded.filter((leg) => !used.has(leg))
}

// `addliquid` amounts carry no contract: the pool decides it.
const sameUnits = (a, b) => a.symbol === b.symbol && a.precision === b.precision && a.units === b.units

function merge(legs) {
  const groups = []
  const byKey = new Map()

  for (const leg of legs) {
    const group = leg.key ? byKey.get(leg.key) : undefined

    if (!group) {
      const fresh = { ...leg, count: 1 }
      groups.push(fresh)
      if (leg.key) byKey.set(leg.key, fresh)
      continue
    }

    // The key guarantees the same token and precision, so units add up.
    group.out = { ...group.out, amount: { ...group.out.amount, units: group.out.amount.units + leg.out.amount.units } }
    group.receive = { ...group.receive, units: group.receive.units + leg.receive.units }
    group.count += 1
  }

  return groups
}

/**
 * Send/receive rows. The token contract is always shown except for the native token:
 * a symbol is just a string, only the contract tells a fake apart.
 *
 * @returns {{ dir: 'out' | 'in', label: string, amount: string | string[], to?: string, sub: string }[]}
 */
function flowsOf(chain, group) {
  const flows = []
  const issuer = (amount) => issuerOf(chain, amount)

  if (group.out) {
    const { amount, to, note } = group.out
    const change = group.exactOut ? 'the rest comes back' : null
    const sub = [issuer(amount), group.count > 1 ? `${group.count} routes` : null, change, note]
    const label = group.exactOut ? 'You send at most' : 'You send'

    flows.push({ dir: 'out', label, amount: formatAmount(amount), to, sub: sub.filter(Boolean).join(' · ') })
  }

  if (group.receive) {
    const receive = group.receive
    const any = receive.units === 0n
    flows.push({
      dir: 'in',
      label: any || group.exactOut ? 'You receive' : 'You receive at least',
      amount: any ? `any ${receive.symbol}` : formatAmount(receive),
      sub: issuer(receive) ?? '',
    })
  }

  // After the send: a bridge withdrawal reads "you send, it arrives at".
  return [...flows, ...(group.rows ?? [])]
}

// Native token amounts go unmarked: only the contract tells a fake apart.
const issuerOf = (chain, amount) => (amount.contract === chain.systemToken.contract ? null : `${amount.contract} token`)

function unique(risks) {
  const seen = new Set()
  return risks.filter((risk) => !seen.has(risk.text) && seen.add(risk.text))
}

// ── amounts ───────────────────────────────────────────────────────────────
//
// BigInt units, no floats: 8.03 + 1.1 + 0.88 is 10.009999999999998 in float.

/** `8.0300 XPR` → { units: 80300n, precision: 4, symbol: 'XPR', contract } */
function parseAmount(text, contract) {
  const match = String(text ?? '').trim().match(/^(\d+)(?:\.(\d+))?\s+([A-Z]{1,7})$/)
  if (!match) return null

  const [, whole, fraction = '', symbol] = match
  return { units: BigInt(whole + fraction), precision: fraction.length, symbol, contract }
}

/** `0.019188 XMD@xmd.token`: amount and token contract, as Alcor memos write them. */
function parseAmountAt(text) {
  const match = String(text).trim().match(/^(.+)@([a-z1-5.]{1,13})$/)
  return match ? parseAmount(match[1], match[2]) : null
}

function tokenKey(amount) {
  return `${amount.contract}:${amount.symbol}:${amount.precision}`
}

// No rounding: the user confirms exactly this number. Trailing zeros are dropped.
function formatAmount({ units, precision, symbol }) {
  const digits = units.toString().padStart(precision + 1, '0')
  const whole = digits.slice(0, digits.length - precision)
  const tail = precision ? digits.slice(-precision).replace(/0+$/, '') : ''
  const fraction = tail ? '.' + tail : ''

  return `${groupDigits(whole)}${fraction} ${symbol}`
}
