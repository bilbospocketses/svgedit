import { NS, getReverseNS, isConnector } from '../../packages/svgcanvas/core/namespaces.js'

describe('namespaces', function () {
  it('exposes common namespace constants', function () {
    assert.equal(NS.SVG, 'http://www.w3.org/2000/svg')
    assert.equal(NS.XLINK, 'http://www.w3.org/1999/xlink')
    assert.equal(NS.XML, 'http://www.w3.org/XML/1998/namespace')
    assert.equal(NS.XMLNS, 'http://www.w3.org/2000/xmlns/')
  })

  it('creates a reverse namespace lookup', function () {
    const reverse = getReverseNS()

    assert.equal(reverse[NS.SVG], 'svg')
    assert.equal(reverse[NS.XLINK], 'xlink')
    assert.equal(reverse[NS.SE], 'se')
    assert.equal(reverse[NS.XML], 'xml')
    assert.equal(reverse[NS.XMLNS], 'xmlns')
    assert.equal(reverse[NS.HTML], 'html')
  })

  it('knows a connector line by its mark and its id together', function () {
    const lineWith = (id: string, namespace: string | null): Element => {
      const line = document.createElementNS(NS.SVG, 'polyline')
      line.id = id
      if (namespace) { line.setAttributeNS(namespace, 'x:connector', 'a b') }
      return line
    }
    assert.equal(isConnector(lineWith('conn_1', NS.SE)), true)
    assert.equal(isConnector(lineWith('svg_1', NS.SE)), false, 'a copy')
    assert.equal(isConnector(lineWith('conn_1', null)), false, 'without the mark')
    assert.equal(isConnector(lineWith('conn_1', 'urn:example:other')), false, 'the mark of something else')
  })
})
