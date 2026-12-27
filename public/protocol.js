// The vault's half of the app ↔ vault protocol: postMessage with the window that
// opened it (or, for Alcor's Auto sign, the page that framed it). The origin is checked
// on both ends, targetOrigin is explicit, never '*'.

import { ALLOWED_APP_ORIGINS, ENV } from './chain.js'

// The plugin ships on npm apart from this site, so a site names the protocol it speaks.
// Alcor's app deploys with the Signer and sends none.
// v2: the site names its origin in the window's address (`#from=`).
export const SITE_PROTOCOL = 2

// Kinds another site may ask for; the rest (backup, finish, settings…) are Alcor's flows.
const SITE_KINDS = new Set(['login', 'sign', 'prove', 'auto'])

/**
 * Why another site's request is refused, or null. A site signs in, gets the public keys
 * for an account it opens itself (`login` + `create`), asks for signatures and proofs,
 * and asks the person to turn on Auto sign for its contracts (`auto`).
 */
export function siteRefusal(request) {
  if (request.version !== SITE_PROTOCOL) {
    return 'This site uses a version of the Alcor Signer plugin this window does not speak. The site needs to update it.'
  }
  if (SITE_KINDS.has(request.kind)) return null
  return 'Other sites can only sign in, open an account, ask for signatures and proofs, and ask for Auto sign.'
}

/**
 * The opener's origin as the site names it in the window's address (`#from=<origin>`), or
 * null. Only a bare https origin. It is no proof of anything: the browser delivers
 * `vault:ready` to it only if the opener really is that origin, and a request is taken
 * only with that `event.origin`.
 */
export function siteOriginFrom(hash) {
  const value = new URLSearchParams(String(hash ?? '').replace(/^#/, '')).get('from')
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value ? value : null
  } catch {
    return null
  }
}

// An unknown host (preview, mirror) talks to no one: nor to Alcor, nor to other sites.
export const SITE_ORIGIN = ENV && typeof location !== 'undefined' ? siteOriginFrom(location.hash) : null
export const WINDOW_ORIGINS = [...new Set([...ALLOWED_APP_ORIGINS, ...(SITE_ORIGIN ? [SITE_ORIGIN] : [])])]

/**
 * @returns {Promise<{request: object, reply: (result: object) => void, progress: (step: object) => void}> | null}
 *   null when the page was opened directly, not by the app.
 */
export function awaitRequest() {
  if (!window.opener) return null

  return new Promise((resolve) => {
    // Silence almost always means a mismatched origin, which looks exactly like a slow
    // app, so wait a bounded time and say what we waited for.
    console.info('[vault] opened by', document.referrer || 'unknown opener')
    // A variable, not a named function expression: the timer below needs to see it.
    const onMessage = (event) => {
      if (!WINDOW_ORIGINS.includes(event.origin)) {
        if (String(event.data?.type ?? '').startsWith('vault:')) {
          console.warn('[vault] IGNORED request from', event.origin, '— not the app or the site that opened this window')
        }
        return
      }
      if (event.data?.type !== 'vault:request') return
      // Only the window that opened us: any other window of an allowed origin holding a
      // reference to the popup could otherwise slip its own request in.
      if (event.source !== window.opener) return

      console.info('[vault] ← request', event.data.kind, event.data.reqId)

      window.removeEventListener('message', onMessage)
      clearTimeout(timer)

      const origin = event.origin
      resolve({
        // The verified event.origin, not the field in the data: the screen shows what the browser checked.
        request: { ...event.data, appOrigin: origin },
        reply: (result) => {
          console.info('[vault] replying', event.data.kind, result.ok ? 'ok' : `fail: ${result.error}`)
          window.opener.postMessage(
            { type: 'vault:result', reqId: event.data.reqId, ...result },
            origin
          )
        },
        // Where a sign-in or sign-up is, so the app can say why one stopped: a closed window sends
        // no result. Names from fixed lists only (`windowProgress` in app.js).
        progress: (step) => window.opener?.postMessage({ type: 'vault:progress', reqId: event.data.reqId, ...step }, origin),
      })
    }

    const timer = setTimeout(() => {
      console.warn('[vault] no request within 5s')
      window.removeEventListener('message', onMessage)
      resolve({ timedOut: true })
    }, 5000)

    window.addEventListener('message', onMessage)

    // The app waits for this so it doesn't post into a page that hasn't loaded.
    console.info('[vault] → ready, announcing to', WINDOW_ORIGINS)
    for (const origin of WINDOW_ORIGINS) {
      window.opener.postMessage({ type: 'vault:ready' }, origin)
    }
  })
}

export const isEmbedded = () => window.parent !== window

/**
 * Iframe mode: request and response, nothing on screen. Talks only to a parent from
 * ALLOWED_APP_ORIGINS, and only three kinds:
 *
 * - `vault:auto` — a signature the user allowed without a window. `sign` decides,
 *   not the app, and calls `accept()` before the network so the app knows to wait
 *   instead of opening the window (see popup.ts).
 * - `vault:level` — the account's mode for the app's chip. Read-only: a "change mode"
 *   command must not exist here, XSS could send it.
 * - `vault:holds` — which of the public keys the app names is a passkey of this browser, so
 *   it can switch an account to it without a window. Only a key it already named comes
 *   back, never the list; signing with it still goes through the window.
 *
 * @param {{ sign: (request: object, accept: () => void) => Promise<object>,
 *   level: (request: object) => Promise<string | null>,
 *   holds: (publicKeys: unknown) => string | null }} handlers
 */
export function serveEmbedded({ sign, level, holds }) {
  window.addEventListener('message', async (event) => {
    if (event.source !== window.parent || !ALLOWED_APP_ORIGINS.includes(event.origin)) return
    const { type, reqId } = event.data ?? {}
    const answer = (message) => window.parent.postMessage({ ...message, reqId }, event.origin)

    if (type === 'vault:level') {
      answer({ type: 'vault:level', level: await level(event.data).catch(() => null) })
      return
    }
    if (type === 'vault:holds') {
      answer({ type: 'vault:holds', publicKey: holds(event.data.publicKeys) })
      return
    }
    if (type !== 'vault:auto') return

    let result
    try {
      result = await sign(event.data, () => answer({ type: 'vault:accepted' }))
    } catch (error) {
      result = { ok: false, error: String(error?.message ?? error) }
    }

    console.info('[vault] auto', reqId, result.ok ? 'signed' : `declined: ${result.error}`)
    answer({ type: 'vault:result', ...result })
  })

  for (const origin of ALLOWED_APP_ORIGINS) window.parent.postMessage({ type: 'vault:ready' }, origin)
}
