import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { CHAINS } from '../public/chain.js'
import { isAlcorTrade, opensOnlyReceived, summarize } from '../public/summary.js'

const transfer = (contract, data) => ({
  account: contract,
  name: 'transfer',
  authorization: [{ actor: data.from, permission: 'active' }],
  data,
})

const ADDRESS = '0xba00320aE596A7aB753621D95eFA3aaAeE8f8E93'
const WAX_DOMAIN = CHAINS.wax.bridge.domain

const hop = (quantity, destination) =>
  summarize(CHAINS.wax, [
    transfer('wrap.alcor', {
      from: 'alcordexfund',
      to: 'bridge.alcor',
      quantity,
      memo: `hop.alcor:${destination}|${WAX_DOMAIN}:alcordexfund`,
    }),
  ])

test('a hop shows the address alone and the courier fee as its own row', () => {
  const summary = hop('200.000000 USDC', `56:${ADDRESS}:776050`)
  const arrives = summary.flows.find((flow) => flow.label === 'Arrives at')
  const fee = summary.flows.find((flow) => flow.label === 'Delivery fee')

  assert.equal(arrives.amount, ADDRESS)
  assert.match(arrives.sub, /on BNB Chain · 199\.22395 USDC/)
  assert.equal(fee.amount, '0.77605 USDC')
  assert.deepEqual(summary.risks, [])
})

test('a hop without a fee has no fee row', () => {
  const summary = hop('200.000000 USDC', `56:${ADDRESS}`)
  assert.equal(summary.flows.find((flow) => flow.label === 'Arrives at').amount, ADDRESS)
  assert.ok(!summary.flows.some((flow) => flow.label === 'Delivery fee'))
})

test('a fee over a tenth of the amount warns', () => {
  const summary = hop('5.000000 USDC', `56:${ADDRESS}:600000`)
  assert.equal(summary.risks.length, 1)
  assert.match(summary.risks[0].text, /0\.6 USDC goes to whoever delivers it on BNB Chain/)
})

test('a fee the ledger refuses falls back to the raw memo, with a warning', () => {
  for (const destination of [`56:${ADDRESS}:5000000`, `56:${ADDRESS}:1e3`, `56:${ADDRESS}:5:`]) {
    const summary = hop('5.000000 USDC', destination)
    assert.ok(!summary.flows.some((flow) => flow.label === 'Arrives at'), destination)
    assert.match(summary.flows[0].sub, /memo/, destination)
    assert.match(summary.risks[0].text, /does not recognise this bridge memo/, destination)
  }
})

test('a hop carries the far side memo after its fee', () => {
  const summary = hop('5.000000 USDC', `56:${ADDRESS}:5:extra`)
  assert.match(summary.flows.find((flow) => flow.label === 'Arrives at').sub, /memo “extra”/)
})

test('a withdrawal from Telos shows its fee in token units', () => {
  const summary = summarize(CHAINS.telos, [
    transfer('wrap.alcor', {
      from: 'alcordexfund',
      to: 'bridge.alcor',
      quantity: '200.000000 USDC',
      memo: `56:${ADDRESS}:776050`,
    }),
  ])
  assert.equal(summary.flows.find((flow) => flow.label === 'Delivery fee').amount, '0.77605 USDC')
  assert.ok(!summary.flows[0].sub.includes('fee 776050'))
})

const TON = '1703391080095596199'
const TON_ADDRESS = '0x8bf0515e9c1c6bf95ade98fd59ba9ff8423fcf05f633b30486801a152b54bb87'
const NEAR = '14338890689662875897'
const NEAR_HASH = `0x${createHash('sha256').update('poritu.near').digest('hex')}`

const deposit = (memo, quantity = '5.000000 USDC') =>
  summarize(CHAINS.wax, [transfer('wrap.alcor', { from: 'alcordexfund', to: 'bridge.alcor', quantity, memo })])

test('a swap to TON shows what arrives net of the delivery fee in the token bought', () => {
  const summary = deposit(
    `route.alcor:${TON}:${TON_ADDRESS}:50000000|4.104000000 GRAM@wrap.alcor|1794574808|${WAX_DOMAIN}:alcordexfund`
  )
  const arrives = summary.flows.find((flow) => flow.label === 'Arrives as at least')
  const fee = summary.flows.find((flow) => flow.label === 'Delivery fee')

  assert.equal(summary.title, 'Bridge USDC → GRAM on TON')
  assert.equal(arrives.amount, '4.054 GRAM')
  assert.equal(arrives.to, TON_ADDRESS)
  assert.match(arrives.sub, /on TON · .* back to you on WAX/)
  assert.equal(fee.amount, '0.05 GRAM')
  assert.deepEqual(summary.risks, [])
})

test('a swap to NEAR names the account when the memo matches its hash', () => {
  const summary = deposit(`route.alcor:${NEAR}:${NEAR_HASH}:0:poritu.near|4.9 USDT@wrap.alcor|1794574808`)
  assert.equal(summary.flows.find((flow) => flow.label === 'Arrives as at least').to, 'poritu.near')
  assert.deepEqual(summary.risks, [])
})

test('a NEAR name that is not the recipient is a danger', () => {
  const summary = summarize(CHAINS.telos, [
    transfer('wrap.alcor', { from: 'alcordexfund', to: 'bridge.alcor', quantity: '5.000000 USDC', memo: `${NEAR}:${NEAR_HASH}:0:evil.near` }),
  ])
  assert.equal(summary.flows.find((flow) => flow.label === 'Arrives at').amount, NEAR_HASH)
  assert.equal(summary.risks[0].kind, 'danger')
})

test('a market order says nobody signed its price', () => {
  const summary = deposit(`route.alcor:56:${ADDRESS}|0.00000000 BNB@wrap.alcor|market|${WAX_DOMAIN}:alcordexfund`)
  assert.equal(summary.flows.find((flow) => flow.label === 'Arrives as').amount, 'BNB at market')
  assert.equal(summary.risks[0].kind, 'danger')
})

test('a market order with a fee on its leg is not recognised', () => {
  const summary = deposit(`route.alcor:56:${ADDRESS}:5|0.00000000 BNB@wrap.alcor|market`)
  assert.match(summary.risks[0].text, /does not recognise this swap memo/)
})

test('route.alcor cancel takes the order as it arrived', () => {
  const summary = summarize(CHAINS.telos, [
    { account: 'route.alcor', name: 'cancel', authorization: [{ actor: 'alcordexfund', permission: 'active' }], data: { id: '42' } },
  ])
  assert.equal(summary.title, 'Take bridged tokens unswapped')
  assert.deepEqual(summary.risks, [])
})

// ── book.alcor ────────────────────────────────────────────────────────────

const XPR_USDC = {
  id: '1',
  base: { contract: 'eosio.token', symbol: 'XPR', precision: 4 },
  quote: { contract: 'xtokens', symbol: 'XUSDC', precision: 6 },
  lot: 1000000n,
  feeBps: 0,
}
const MARKETS = new Map([['1', XPR_USDC]])
const ME = [{ actor: 'alice', permission: 'active' }]
const book = (name, data) => ({ account: 'book.alcor', name, authorization: ME, data })
const order = (data) => book('placeorder', { owner: 'alice', market_id: '1', flags: 0, expires_at: 0, ...data })

test('a limit buy reads in tokens, and its funding steps do not name the transaction', () => {
  const summary = summarize(
    CHAINS.xpr,
    [
      transfer('xtokens', { from: 'alice', to: 'book.alcor', quantity: '29.562700 XUSDC', memo: '' }),
      book('withdraw', { owner: 'alice', to: 'alice', contract: 'eosio.token', quantity: '1.0000 XPR', memo: '' }),
      order({ side: 0, price: '188356', qty: '157' }),
    ],
    MARKETS
  )

  assert.equal(summary.title, 'Buy XPR')
  assert.deepEqual(summary.risks, [])
  const pay = summary.flows.find((flow) => flow.label === 'You pay at most')
  assert.equal(pay.amount, '29.571892 XUSDC')
  assert.match(pay.sub, /^at 0\.00188356 XUSDC per XPR/)
  assert.equal(summary.flows.find((flow) => flow.label === 'You buy').amount, '15,700 XPR')
})

test('a sell with an expiry names the minimum, the fee and the end', () => {
  const summary = summarize(
    CHAINS.xpr,
    [order({ side: 1, price: '188356', qty: '1', flags: 1, expires_at: 1794574808 })],
    new Map([['1', { ...XPR_USDC, feeBps: 10 }]])
  )

  assert.equal(summary.title, 'Sell XPR')
  assert.match(summary.flows[0].sub, /^post-only: .* · expires /)
  assert.equal(summary.flows[1].amount, '0.188356 XUSDC')
  assert.match(summary.flows[1].sub, /before a fee of up to 0\.1%/)
})

test('a price the lot does not divide is marked approximate', () => {
  const summary = summarize(CHAINS.xpr, [order({ side: 0, price: '1', qty: '1' })], new Map([['1', { ...XPR_USDC, lot: 3n }]]))
  assert.match(summary.flows[0].sub, /^at ≈ /)
})

test('a market no two nodes confirmed shows contract units and warns', () => {
  const summary = summarize(CHAINS.xpr, [order({ side: 0, price: '188356', qty: '157' })])
  assert.equal(summary.title, 'Buy order')
  assert.equal(summary.flows[0].amount, '157 lots')
  assert.match(summary.risks[0].text, /could not check market #1/)
})

test('an unknown order flag is not read as a plain order', () => {
  const summary = summarize(CHAINS.xpr, [order({ side: 0, price: '1', qty: '1', flags: 3 })], MARKETS)
  assert.match(summary.risks[0].text, /cannot read this order/)
})

test('a withdrawal to someone else is red and names the transaction', () => {
  const summary = summarize(CHAINS.xpr, [
    book('withdraw', { owner: 'alice', to: 'mallory', contract: 'eosio.token', quantity: '1.0000 XPR', memo: '' }),
    order({ side: 0, price: '1', qty: '1' }),
  ], MARKETS)
  assert.equal(summary.title, 'Withdraw from Alcor + Buy XPR')
  assert.equal(summary.risks[0].kind, 'danger')
  assert.match(summary.risks[0].text, /goes to mallory, not to alice/)
})

test('a book swap reads the least out in the token bought', () => {
  const summary = summarize(
    CHAINS.xpr,
    [transfer('xtokens', { from: 'alice', to: 'book.alcor', quantity: '5.000000 XUSDC', memo: 'swap#1#26000000' })],
    MARKETS
  )
  assert.equal(summary.title, 'Swap XUSDC → XPR')
  assert.equal(summary.flows.find((flow) => flow.label === 'You receive at least').amount, '2,600 XPR')
  assert.deepEqual(summary.risks, [])
})

test('a book swap to a stranger, at any price, is red twice', () => {
  const summary = summarize(
    CHAINS.xpr,
    [transfer('eosio.token', { from: 'alice', to: 'book.alcor', quantity: '10.0000 XPR', memo: 'swap#1#0#mallory' })],
    MARKETS
  )
  assert.deepEqual(
    summary.risks.map((risk) => risk.text),
    ['The proceeds go to mallory, not to alice.', 'No minimum was set — this swap goes through at any price.']
  )
})

test('a book swap of a token the market does not trade warns', () => {
  const summary = summarize(
    CHAINS.xpr,
    [transfer('fake.token', { from: 'alice', to: 'book.alcor', quantity: '5.000000 XUSDC', memo: 'swap#1#1' })],
    MARKETS
  )
  assert.match(summary.risks.at(-1).text, /trades XPR\/XUSDC, not this XUSDC/)
})

test('a book swap memo sent elsewhere is a fake swap', () => {
  const summary = summarize(CHAINS.xpr, [
    transfer('xtokens', { from: 'alice', to: 'mallory', quantity: '5.000000 XUSDC', memo: 'swap#1#1' }),
  ])
  assert.equal(summary.risks[0].kind, 'danger')
  assert.match(summary.risks[0].text, /swaps through swap\.alcor or book\.alcor/)
})

test('market ids come from orders and swap memos only, once each', async () => {
  const { bookMarketIds } = await import('../public/summary.js')
  const ids = bookMarketIds(CHAINS.xpr, [
    order({ side: 0, price: '1', qty: '1' }),
    book('buyquote', { owner: 'alice', market_id: '1', quote: '1', max_price: '1' }),
    book('cancelall', { owner: 'alice', market_id: '2', limit: 100 }),
    transfer('xtokens', { from: 'alice', to: 'book.alcor', quantity: '5.000000 XUSDC', memo: 'swap#3#1' }),
    transfer('xtokens', { from: 'alice', to: 'book.alcor', quantity: '5.000000 XUSDC', memo: '' }),
    { ...order({ side: 0, price: '1', qty: '1' }), account: 'fake.alcor', data: { market_id: '9' } },
  ])
  assert.deepEqual(ids, ['1', '2', '3'])
  assert.deepEqual(bookMarketIds(CHAINS.vaulta, [order({ side: 0, price: '1', qty: '1' })]), [])
})

test('a farm created and funded in one transaction reads as Create farm', () => {
  const auth = [{ actor: 'alcordexfund', permission: 'active' }]
  const summary = summarize(CHAINS.xpr, [
    transfer('eosio.token', { from: 'alcordexfund', to: 'swap.alcor', quantity: '7500.0000 XPR', memo: 'activeincent' }),
    {
      account: 'swap.alcor',
      name: 'newincentive',
      authorization: auth,
      data: { creator: 'alcordexfund', poolId: 11836, rewardToken: { quantity: '0.000000 XUSDC', contract: 'xtokens' }, duration: 2592000 },
    },
    transfer('xtokens', { from: 'alcordexfund', to: 'swap.alcor', quantity: '200.000000 XUSDC', memo: 'incentreward#18446744073709551615' }),
  ])
  assert.equal(summary.title, 'Create farm')
  assert.deepEqual(summary.risks, [])
  assert.match(summary.flows.at(-1).sub, /reward for the newest farm/)
})

// ── Auto sign on the book ─────────────────────────────────────────────────

const bookSwap = (memo, contract = 'xtokens') =>
  transfer(contract, { from: 'alice', to: 'book.alcor', quantity: '5.000000 XUSDC', memo })
const open = (account, data = {}) => ({
  account,
  name: 'open',
  authorization: ME,
  data: { owner: 'alice', symbol: '4,XPR', ram_payer: 'alice', ...data },
})
const withdraw = (data = {}) =>
  book('withdraw', { owner: 'alice', to: 'alice', contract: 'eosio.token', quantity: '1.0000 XPR', memo: '', ...data })
const auto = (...actions) => isAlcorTrade(CHAINS.xpr, actions)
const opens = (...actions) => opensOnlyReceived(CHAINS.xpr, actions, MARKETS)

test('Auto sign takes a book swap back to the sender, with the open it needs', () => {
  const amm = transfer('xtokens', { from: 'alice', to: 'swap.alcor', quantity: '1.000000 XUSDC', memo: 'swapexactin#1#alice#1.0000 XPR@eosio.token#0' })
  assert.ok(auto(bookSwap('swap#1#26000000')))
  assert.ok(auto(bookSwap('swap#1#26000000#alice')))
  assert.ok(auto(amm, open('eosio.token'), bookSwap('swap#1#26000000')))
  assert.ok(opens(amm, open('eosio.token'), bookSwap('swap#1#26000000')))
  assert.ok(opens(amm))
})

test('Auto sign leaves everything else on the book to the window', () => {
  assert.ok(!auto(bookSwap('swap#1#26000000#mallory')))
  assert.ok(!auto(bookSwap('swap#1')))
  assert.ok(!auto(bookSwap('swap#')))
  assert.ok(!auto(withdraw({ to: 'mallory' })))
  for (const name of ['newmarket', 'placetrigger', 'placeoco', 'constructor']) assert.ok(!auto(book(name, { owner: 'alice' })), name)
  assert.ok(!auto({ ...order({ side: 0, price: '1', qty: '1' }), account: 'fake.alcor' }))
  assert.ok(!isAlcorTrade(CHAINS.vaulta, [order({ side: 0, price: '1', qty: '1' })]))
  assert.ok(!isAlcorTrade(CHAINS.vaulta, [bookSwap('')]))
  // No book in the registry of this network
  assert.ok(!isAlcorTrade(CHAINS.vaulta, [bookSwap('swap#1#1')]))
})

test('Auto sign takes an open only for the signer and only with a book swap', () => {
  const swap = bookSwap('swap#1#26000000')
  assert.ok(!auto(open('eosio.token')))
  assert.ok(!auto(open('eosio.token', { owner: 'mallory' }), swap))
  assert.ok(!auto(open('eosio.token', { ram_payer: 'mallory' }), swap))
  assert.ok(!auto({ ...open('eosio.token'), data: { ...open('eosio.token').data, extra: 1 } }, swap))
})

test('Auto sign takes an open only for the token the book swap buys', () => {
  const swap = bookSwap('swap#1#26000000')
  assert.ok(!opens(open('fake.token'), swap))
  assert.ok(!opens(open('eosio.token', { symbol: '8,XPR' }), swap))
  assert.ok(!opens(open('xtokens', { symbol: '6,XUSDC' }), swap))
  assert.ok(!opensOnlyReceived(CHAINS.xpr, [open('eosio.token'), swap], new Map()))
})

test('Auto sign takes an order with the deposit and withdrawal that fund it', () => {
  const actions = [bookSwap(''), open('eosio.token'), withdraw(), order({ side: 0, price: '188356', qty: '157' })]
  assert.ok(auto(...actions))
  assert.ok(opens(...actions))
  assert.deepEqual(summarize(CHAINS.xpr, actions, MARKETS).risks, [])
  // The market was not confirmed: the summary's risk opens the window
  assert.equal(summarize(CHAINS.xpr, actions).risks.length, 1)
})

test('Auto sign takes cancels on the book', () => {
  assert.ok(auto(book('cancel', { order_id: '7' }), open('eosio.token'), withdraw()))
  assert.ok(auto(book('canceltrig', { trigger_id: '7' })))
  assert.ok(auto(book('reduceorder', { order_id: '7', qty_rem: '1' })))
  assert.ok(auto(book('cancelall', { owner: 'alice', market_id: '1', limit: 100 })))
})

test('Auto sign takes an open only for the token withdrawn', () => {
  assert.ok(opens(open('eosio.token'), withdraw()))
  assert.ok(!opens(open('fake.token'), withdraw()))
  assert.ok(!opens(open('eosio.token', { symbol: '8,XPR' }), withdraw()))
  assert.ok(!opens(open('eosio.token'), withdraw({ to: 'mallory' })))
  assert.ok(!auto(open('eosio.token'), order({ side: 0, price: '1', qty: '1' })))
})
