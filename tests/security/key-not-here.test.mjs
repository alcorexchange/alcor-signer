// A request naming a key this browser does not know: the person may find that very passkey,
// after which the request's own screen starts over. Nothing else may take its place.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appFunctions, plain } from './harness.mjs'

const ASKED = 'PUB_WA_Asked'

// `screen` is the real one: it counts the screens, which tells a prompt answered too late.
function open({ publicKey = ASKED, found = null } = {}) {
  const log = { replies: [], shown: [], retries: 0, prompts: 0 }
  const blank = () => null
  const app = appFunctions(['keyNotHere', 'refuseRequest', 'screen'], {
    KEY_NOT_HERE: 'Unknown key',
    cancelLink: (reply, text, result) => [text, () => reply({ ok: false, ...result })],
    ICONS: {},
    screens: 0,
    goBack: null,
    goHome: blank,
    window: { close: blank },
    appRoot: { replaceChildren: blank },
    chrome: blank,
    el: blank,
    actionBar: (actions, links) => Object.assign(log, { actions, links }),
    state: blank,
    button: (text, onclick) => ({ text, onclick }),
    stack: () => ({ replaceChildren: (...nodes) => log.shown.push(...nodes) }),
    banner: (kind, text) => ({ kind, text }),
    findKeyFlow(out, then) {
      log.prompts++
      log.finish = () => then({ publicKey: found })
    },
    appName: () => 'alcor.exchange',
    ...Object.fromEntries(['pageTitle', 'siteNote', 'note', 'card', 'field', 'mono', 'shortKey'].map((name) => [name, blank])),
  })
  log.goElsewhere = () => app.screen({ body: [] })
  app.keyNotHere(
    { request: { publicKey, appOrigin: 'https://alcor.exchange' }, reply: (result) => log.replies.push(plain(result)) },
    () => log.retries++
  )
  return log
}

const find = (log) => log.actions.at(-1).onclick()

test('the very passkey asked for: the request starts over, and nothing was answered or prompted before the click', () => {
  const log = open({ found: ASKED })
  assert.equal(log.prompts, 0)
  assert.deepEqual(log.replies, [])
  find(log)
  log.finish()
  assert.equal(log.retries, 1)
  assert.deepEqual(log.replies, [])
})

test('another passkey never signs in its place', () => {
  const log = open({ found: 'PUB_WA_Another' })
  find(log)
  log.finish()
  assert.equal(log.retries, 0)
  assert.match(log.shown[0].text, /another passkey/)
})

test('found after the person left for home: the request does not come back', () => {
  const log = open({ found: ASKED })
  find(log)
  log.goElsewhere()
  log.finish()
  assert.equal(log.retries, 0)
})

test('closing says the key is unknown, so the app drops the login', () => {
  const log = open()
  log.links[0][1]()
  assert.deepEqual(log.replies, [{ ok: false, error: 'Unknown key' }])
})

for (const publicKey of [undefined, '', 'PUB_R1_browserKey', 'PUB_WA_<img src=x>', { a: 1 }]) {
  test(`nothing to find for ${JSON.stringify(publicKey)}: refused at once`, () => {
    const log = open({ publicKey: publicKey === undefined ? null : publicKey })
    assert.deepEqual(log.replies, [{ ok: false, error: 'Unknown key' }])
    assert.equal(log.actions[0].text, 'Close')
  })
}
