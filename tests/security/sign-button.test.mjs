// The sign button drops a click that comes too early, and says so.
import assert from 'node:assert/strict'
import test from 'node:test'

let now = 0
let focused = true
let touchOnly = false
const listeners = {}
const listen = (type, fn) => (listeners[type] = fn)

class FakeNode {
  dataset = {}
  classList = { toggle() {}, add() {}, remove() {} }
  hints = []
  append() {}
  replaceChildren() {}
  setAttribute() {}
  before(hint) {
    this.hints = [hint]
    hint.remove = () => (this.hints = [])
  }
  remove() {}
}

Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true })
globalThis.addEventListener = listen
globalThis.matchMedia = () => ({ matches: touchOnly })
globalThis.document = {
  hidden: false,
  hasFocus: () => focused,
  addEventListener: listen,
  createElement: () => new FakeNode(),
  createElementNS: () => new FakeNode(),
}

const { signButton } = await import('../../public/ui.js')

function setup({ touch, focus }) {
  now += 10_000
  touchOnly = touch
  focused = focus
  document.hidden = false
  listeners.visibilitychange()
  let signed = 0
  const node = signButton('Confirm', () => signed++)
  const press = (pointerType) => {
    node.onpointerdown({ pointerType })
    // The press itself brings focus, as in a fresh mobile tab.
    if (!focused) {
      focused = true
      listeners.focus()
    }
    node.onclick({})
  }
  return { node, press, signed: () => signed }
}

test('mobile: the first tap signs in a tab that had no focus', () => {
  const { node, press, signed } = setup({ touch: true, focus: false })
  now += 400
  press('touch')
  assert.equal(signed(), 1)
  assert.equal(node.hints.length, 0)
})

test('mobile: a tap right after the tab appears does not sign, and says so', () => {
  const { node, press, signed } = setup({ touch: true, focus: false })
  now += 399
  press('touch')
  assert.equal(signed(), 0)
  assert.equal(node.hints.length, 1)
  now += 400
  press('touch')
  assert.equal(signed(), 1)
  assert.equal(node.hints.length, 0)
})

test('mobile: the 400 ms restart when the tab comes back', () => {
  const { press, signed } = setup({ touch: true, focus: false })
  now += 5000
  listeners.visibilitychange()
  now += 100
  press('touch')
  assert.equal(signed(), 0)
})

test('desktop: a click or a touch that brings focus does not sign', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const { node, press, signed } = setup({ touch: false, focus: false })
    now += 5000
    press(pointerType)
    assert.equal(signed(), 0)
    assert.equal(node.hints.length, 1)
  }
})

test('mobile: a click without a finger still needs focus', () => {
  const { node, signed } = setup({ touch: true, focus: false })
  now += 5000
  node.onclick({})
  assert.equal(signed(), 0)
})
