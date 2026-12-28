import { strict as assert } from 'node:assert'

describe('Browser bugs', function () {
  it('removeItem and setAttribute test (Chromium 843901; now fixed)', function () {
    // See https://bugs.chromium.org/p/chromium/issues/detail?id=843901
    const elem = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    elem.setAttribute('transform', 'matrix(1,0,0,1,0,0)')
    // jsdom has no transform.baseVal. This one comes from setup-vitest.ts, so no browser is checked here.
    const list = elem.transform.baseVal
    assert.equal(list.numberOfItems, 1)
    list.removeItem(0)
    assert.equal(list.numberOfItems, 0)
    elem.removeAttribute('transform')
    assert.equal(elem.hasAttribute('transform'), false)
  })
})
