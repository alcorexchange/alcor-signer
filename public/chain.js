// The network registry is hardcoded. The app may only NAME a network: a swappable
// endpoint would mean swappable TAPOS and chain_id, i.e. a signature over anything.
//
// `family` is how signing works. Within `antelope` one passkey serves every network:
// the rpId is checked against the origin, not the chain.

/** @typedef {{ id: string, family: string, signup?: boolean, name: string, chainId: string, rpcs: string[], explorer: string, logo: string, permission: string, systemToken: { symbol: string, contract: string }, alcor: { swap: string, spot?: string, liquid?: string, book?: string }, bridge?: { contract?: string, lightClients?: Record<string, string>, gateways?: Record<string, string>, vault?: string, domain?: string }, games?: { leyfall?: string }, slip44: number }} Chain */

/** @type {Record<string, Chain>} */
export const CHAINS = {
  telos: {
    id: 'telos',
    family: 'antelope',
    name: 'Telos',
    chainId: '4667b205c6838ef70ff7988f6e8257e8be0e1284a2f59699054a018f743b1d11',
    // Several nodes, so one that is down or blocked never means "cannot sign in".
    rpcs: ['https://telos.greymass.com', 'https://telos.eosusa.io', 'https://mainnet.telos.net'],
    explorer: 'https://explorer.telos.net',
    logo: './chains/telos.png',
    permission: 'active',
    systemToken: { symbol: 'TLOS', contract: 'eosio.token' },
    // Decides which decoder reads an action (summary.js); a swap sent elsewhere isn't a swap.
    // No `spot`: eostokensdex is retired here, its code and ABI are gone. `book`: the
    // order book (contracts/orderbook); Vaulta has none.
    alcor: { swap: 'swap.alcor', book: 'book.alcor' },
    // Alcor pays CPU, as on WAX — see there.
    cpuPayer: { contract: 'cpu.alcor', action: 'noop', actor: 'cpu.alcor', permission: 'bw' },
    // The bridge hub (summary.js). Proof contracts are listed by exact name, not by the
    // `.alcor` suffix: one redeployed under a new name reads as unknown until added here.
    bridge: {
      contract: 'bridge.alcor',
      lightClients: {
        'eth.lc.alcor': 'Ethereum',
        'bsc.lc.alcor': 'BNB Chain',
        'pol.lc.alcor': 'Polygon',
        'wax.lc.alcor': 'WAX',
        'xpr.lc.alcor': 'XPR Network',
        'vlt.lc.alcor': 'Vaulta',
        'sui.lc.alcor': 'Sui',
      },
      gateways: {
        'eth.g.alcor': 'Ethereum',
        'bsc.g.alcor': 'BNB Chain',
        'pol.g.alcor': 'Polygon',
        'wax.g.alcor': 'WAX',
        'xpr.g.alcor': 'XPR Network',
        'vlt.g.alcor': 'Vaulta',
        'sui.g.alcor': 'Sui',
        'ton.g.alcor': 'TON',
        'near.g.alcor': 'NEAR',
      },
    },
    // Alcor's app opens accounts here (account factory, perps_ui VENUE_PRODUCTS `signup`).
    signup: true,
    // Network index in the key path from the 24 words (ADR-0010 §3). NEVER change it:
    // another index means other keys, and the words stop finding accounts.
    slip44: 977,
  },

  wax: {
    id: 'wax',
    family: 'antelope',
    name: 'WAX',
    chainId: '1064487b3cd1a897ce03ae5b6a865651747e2e152090f99c1d19d44e01aea5a4',
    // All answer get_accounts_by_authorizers, which a passkey needs to find its accounts.
    rpcs: ['https://wax.greymass.com', 'https://wax.eosusa.io', 'https://api.wax.alohaeos.com'],
    explorer: 'https://waxblock.io',
    logo: './chains/wax.png',
    permission: 'active',
    systemToken: { symbol: 'WAX', contract: 'eosio.token' },
    // `liquid`: liquid staking, which Auto sign may use (`isAlcorTrade`). OTC is not here on
    // purpose: its price is whatever the offer says, and the app picks the offer.
    alcor: { swap: 'swap.alcor', spot: 'alcordexmain', liquid: 'liquid.alcor', book: 'book.alcor' },
    // Alcor pays CPU: the app puts the payer's `noop` first and adds its signature after ours.
    cpuPayer: { contract: 'liquid.alcor', action: 'noop', actor: 'liquid.alcor', permission: 'bw' },
    // The bridge's vault here: a deposit to Telos is a transfer in (summary.js). `domain`
    // is this network in the bridge's memos.
    bridge: { vault: 'bridge.alcor', domain: '1181148696416462999' },
    signup: true,
    games: { leyfall: 'leyfallgame1' },
    // NEVER change it — see Telos.
    slip44: 14,
  },

  xpr: {
    id: 'xpr',
    family: 'antelope',
    name: 'XPR Network',
    chainId: '384da888112027f0321850a169f737c33e53b388aad48b5adace4bab97f437e0',
    // Node hosts still say `proton`. Blockers sometimes cut such domains by Proton
    // Mail/VPN filters, so fallbacks are a must.
    rpcs: [
      'https://proton.greymass.com',
      'https://proton.eosusa.io',
      'https://proton.cryptolions.io',
    ],
    explorer: 'https://explorer.xprnetwork.org',
    logo: './chains/xpr.png',
    permission: 'active',
    systemToken: { symbol: 'XPR', contract: 'eosio.token' },
    alcor: { swap: 'swap.alcor', spot: 'alcor', book: 'book.alcor' },
    bridge: { vault: 'bridge.alcor', domain: '4057084141687023600' },
    // Decides which game contract summary.js reads, as `alcor` does for trades.
    games: { leyfall: 'leyfallgame' },
    // XPR has no SLIP-44 index; 194 (EOS) is the fallback, and it stays even if one appears.
    slip44: 194,
  },

  vaulta: {
    id: 'vaulta',
    family: 'antelope',
    name: 'Vaulta',
    chainId: 'aca376f206b8fc25a6ed44dbdc66547c36c6c33e3a119ffbeaef943642f0e906',
    rpcs: ['https://eos.greymass.com', 'https://eos.eosusa.io', 'https://eos.api.eosnation.io'],
    explorer: 'https://bloks.io',
    logo: './chains/vaulta.svg',
    permission: 'active',
    // RAM and staking still take EOS; `A` (core.vaulta) is a token like any other.
    systemToken: { symbol: 'EOS', contract: 'eosio.token' },
    alcor: { swap: 'swap.alcor', spot: 'eostokensdex' },
    bridge: { vault: 'bridge.alcor', domain: '12439917377594391589' },
    // EOS's own SLIP-44 index, shared with XPR. NEVER change it — see Telos.
    slip44: 194,
  },
}

// The bridge as its memos name it (summary.js). Domains are strings: too large for a
// JS number. `hop` forwards through Telos to a third network; `route` swaps what arrives,
// under the same name on every network. `near`: there a recipient is the sha256 of the
// account id, and the memo for the far side is the id in the clear.
export const BRIDGE = {
  networks: {
    1: 'Ethereum',
    56: 'BNB Chain',
    137: 'Polygon',
    '1181148696416462999': 'WAX',
    '4057084141687023600': 'XPR Network',
    '12439917377594391589': 'Vaulta',
    '3856007665771390095': 'Sui',
    '1703391080095596199': 'TON',
    '14338890689662875897': 'NEAR',
  },
  near: '14338890689662875897',
  hop: 'hop.alcor',
  route: 'route.alcor',
}

// The "Alcor pays CPU" action: exactly the registry's `noop`, no data, signed by the
// payer alone. Not a signer and not a summary row; anything different is an unknown action.
export function isCpuPayerNoop(chain, action) {
  const payer = chain.cpuPayer
  if (!payer) return false

  const auth = action.authorization ?? []
  return (
    String(action.account) === payer.contract &&
    String(action.name) === payer.action &&
    auth.length === 1 &&
    String(auth[0].actor) === payer.actor &&
    String(auth[0].permission) === payer.permission &&
    Object.keys(action.data ?? {}).length === 0
  )
}

/**
 * Authorization levels the user signs with: all but the CPU payer's `noop`, deduplicated.
 *
 * @returns {{ actor: string, permission: string }[]}
 */
export function userAuthorizations(chain, actions) {
  const levels = new Map()
  for (const action of actions) {
    if (isCpuPayerNoop(chain, action)) continue
    for (const level of action.authorization ?? []) levels.set(`${level.actor}@${level.permission}`, level)
  }
  return [...levels.values()]
}

// An account or contract name as Antelope spells it.
export const ANTELOPE_NAME = /^[a-z1-5.]{1,13}$/

// The app keeps the old names (XPR is `proton`, Vaulta is `eos`); renaming them there
// would touch identity and sessions app-wide.
const ALIASES = { proton: 'xpr', eos: 'vaulta' }

export const DEFAULT_CHAIN = CHAINS.telos

// An unknown network is a refusal: falling back would sign on a network the user didn't see.
export function chainById(id) {
  // Own keys only: `constructor` and `toString` exist on every object.
  const name = Object.hasOwn(ALIASES, id) ? ALIASES[id] : id
  if (!Object.hasOwn(CHAINS, name)) throw new Error(`Unknown network: ${id}`)
  return CHAINS[name]
}

// Environments: the vault's host → the app origins it talks to. An unknown host
// (preview deploy, mirror) talks to no one. In dev, localhost, [::1] and 127.0.0.1
// are different origins for the browser. The first one is the canonical app URL.
export const ENVIRONMENTS = {
  prod: {
    host: 'sign.alcor.exchange',
    // The legacy UI lives on one subdomain per network it can sign on here;
    // `app.` is the new one.
    // Where Alcor opens accounts (`alcorSignupUrl`).
    signupApp: 'https://app.alcor.exchange',
    apps: [
      'https://alcor.exchange',
      'https://app.alcor.exchange',
      'https://wax.alcor.exchange',
      'https://proton.alcor.exchange',
      'https://telos.alcor.exchange',
      'https://eos.alcor.exchange',
    ],
  },
  dev: {
    host: 'sign.localhost:8443',
    signupApp: 'https://localhost:3000',
    apps: ['https://[::1]:3000', 'https://localhost:3000', 'https://127.0.0.1:3000'],
  },
}

// null outside a browser (`headers.mjs`) and on an unknown host.
export const ENV =
  typeof location === 'undefined'
    ? null
    : (Object.keys(ENVIRONMENTS).find((name) => ENVIRONMENTS[name].host === location.host) ?? null)

export const ALLOWED_APP_ORIGINS = ENV ? ENVIRONMENTS[ENV].apps : []
// Any other https site talks to the window through the WharfKit plugin (`siteRefusal`):
// never framed, so never the iframe and never Alcor's Auto sign.
export const isOtherSite = (origin) => !ALLOWED_APP_ORIGINS.includes(origin)

// Sites the window refuses outright: phishing reported to Alcor. Exact origins.
export const BLOCKED_SITES = []
export const isBlockedSite = (origin) => BLOCKED_SITES.includes(origin)

// Links out (the app, Alcor's sign-up) fall back to production on an unknown host.
const LINKS = ENV ? ENVIRONMENTS[ENV] : ENVIRONMENTS.prod

export const APP_URL = LINKS.apps[0]

// Alcor's sign-up page for this network, or null where Alcor opens no accounts. A passkey
// made here is picked up there: one confirmation, no new passkey.
export const alcorSignupUrl = (chain) =>
  chain.signup ? `${LINKS.signupApp}/v/${chain.id}/signup` : null
