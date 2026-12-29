import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const brandDirectory = join(repoRoot, 'resources', 'brand')
const pngSignature = '89504e470d0a1a0a'
const brandBlue = [36, 88, 204]

function brandFile(name) {
  return readFileSync(join(brandDirectory, name))
}

function pngSize(buffer, label) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), pngSignature, `${label} must be a PNG`)
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

function decodeRgbaPng(buffer, label) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), pngSignature, `${label} must be a PNG`)
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  assert.equal(buffer[24], 8, `${label} must use 8-bit channels`)
  assert.equal(buffer[25], 6, `${label} must be RGBA`)
  assert.equal(buffer[28], 0, `${label} must not be interlaced`)
  const idat = []
  for (let offset = 8; offset < buffer.length;) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    if (type === 'IDAT') idat.push(buffer.subarray(offset + 8, offset + 8 + length))
    offset += length + 12
  }
  const compressed = inflateSync(Buffer.concat(idat))
  const bpp = 4
  const stride = width * bpp
  const pixels = Buffer.alloc(stride * height)
  let source = 0
  const paeth = (left, up, upLeft) => {
    const prediction = left + up - upLeft
    const leftDistance = Math.abs(prediction - left)
    const upDistance = Math.abs(prediction - up)
    const upLeftDistance = Math.abs(prediction - upLeft)
    if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left
    return upDistance <= upLeftDistance ? up : upLeft
  }
  for (let y = 0; y < height; y++) {
    const filter = compressed[source++]
    const rowOffset = y * stride
    const previousOffset = rowOffset - stride
    for (let x = 0; x < stride; x++) {
      const raw = compressed[source++]
      const left = x >= bpp ? pixels[rowOffset + x - bpp] : 0
      const up = y > 0 ? pixels[previousOffset + x] : 0
      const upLeft = y > 0 && x >= bpp ? pixels[previousOffset + x - bpp] : 0
      let value
      if (filter === 0) value = raw
      else if (filter === 1) value = raw + left
      else if (filter === 2) value = raw + up
      else if (filter === 3) value = raw + Math.floor((left + up) / 2)
      else if (filter === 4) value = raw + paeth(left, up, upLeft)
      else assert.fail(`${label} uses unsupported PNG filter ${filter}`)
      pixels[rowOffset + x] = value & 0xff
    }
  }
  return {
    width,
    height,
    pixel(x, y) {
      const offset = (y * width + x) * 4
      return Array.from(pixels.subarray(offset, offset + 4))
    },
  }
}

test('Delta brand kit exposes the supplied vector masters and canonical icon sizes', () => {
  const required = [
    'delta-logo-master-rounded.svg',
    'delta-logo-master-square.svg',
    'delta-logo-master-transparent.svg',
    'delta-32.png',
    'delta-48.png',
    'delta-256.png',
    'delta-512.png',
    'delta-avatar-240.png',
    'delta-transparent-256.png',
    'delta-logo-256x256.png',
    'delta-logo-512x512.png',
    'delta.ico',
    'tray-template.png',
  ]
  for (const name of required) assert.equal(existsSync(join(brandDirectory, name)), true, `missing brand asset ${name}`)

  assert.deepEqual(brandFile('delta-logo-256x256.png'), brandFile('delta-256.png'))
  assert.deepEqual(brandFile('delta-logo-512x512.png'), brandFile('delta-512.png'))
  for (const [name, size] of [
    ['delta-32.png', 32],
    ['delta-48.png', 48],
    ['delta-256.png', 256],
    ['delta-logo-256x256.png', 256],
    ['delta-transparent-256.png', 256],
    ['delta-512.png', 512],
    ['delta-logo-512x512.png', 512],
    ['delta-avatar-240.png', 240],
    ['tray-template.png', 256],
  ]) {
    assert.deepEqual(pngSize(brandFile(name), name), { width: size, height: size }, name)
  }
  for (const name of [
    'delta-logo-master-rounded.svg',
    'delta-logo-master-square.svg',
    'delta-logo-master-transparent.svg',
  ]) {
    const svg = brandFile(name).toString('utf8')
    assert.match(svg, /Delta (logo|symbol)/)
    assert.equal(svg.includes('#2458CC'), true, `${name} must use Delta brand blue`)
    assert.equal(svg.includes('#005A9C'), false, `${name} still uses the previous brand blue`)
  }
  assert.match(brandFile('delta-logo-master-rounded.svg').toString('utf8'), /rx="102"/)
})

test('Windows icon bundles nine valid PNG frames at the canonical sizes', () => {
  const icon = brandFile('delta.ico')
  assert.equal(icon.readUInt16LE(0), 0)
  assert.equal(icon.readUInt16LE(2), 1)
  assert.equal(icon.readUInt16LE(4), 9)
  const sizes = [16, 20, 24, 32, 48, 64, 96, 128, 256]
  const frames = new Map()
  for (let index = 0; index < sizes.length; index++) {
    const entry = 6 + index * 16
    const size = sizes[index]
    assert.equal(icon[entry] || 256, size)
    assert.equal(icon[entry + 1] || 256, size)
    assert.equal(icon.readUInt16LE(entry + 4), 0)
    assert.equal(icon.readUInt16LE(entry + 6), 32)
    const length = icon.readUInt32LE(entry + 8)
    const offset = icon.readUInt32LE(entry + 12)
    assert.ok(offset >= 6 + 16 * sizes.length && offset + length <= icon.length)
    const frame = icon.subarray(offset, offset + length)
    assert.equal(frame.subarray(0, 8).toString('hex'), pngSignature)
    assert.deepEqual(pngSize(frame, `favicon frame ${size}`), { width: size, height: size })
    frames.set(size, true)
  }
  assert.deepEqual([...frames.keys()], sizes)
})

test('Delta raster assets keep brand blue, transparent corners and a white tray template', () => {
  const tile = decodeRgbaPng(brandFile('delta-256.png'), 'delta-256.png')
  assert.deepEqual(tile.pixel(0, 0), [0, 0, 0, 0])
  assert.deepEqual(tile.pixel(tile.width / 2, 2), [...brandBlue, 255])
  assert.deepEqual(tile.pixel(tile.width / 2, tile.height / 2), [...brandBlue, 255])

  const transparent = decodeRgbaPng(brandFile('delta-transparent-256.png'), 'delta-transparent-256.png')
  assert.equal(transparent.pixel(0, 0)[3], 0)
  assert.equal(transparent.pixel(transparent.width / 2, 2)[3], 0)
  let opaqueBrandPixels = 0
  for (let y = 0; y < transparent.height; y++) {
    for (let x = 0; x < transparent.width; x++) {
      const [red, green, blue, alpha] = transparent.pixel(x, y)
      if (alpha === 255) {
        assert.deepEqual([red, green, blue], brandBlue)
        opaqueBrandPixels += 1
      }
    }
  }
  assert.ok(opaqueBrandPixels > 0)

  const tray = decodeRgbaPng(brandFile('tray-template.png'), 'tray-template.png')
  let visibleTrayPixels = 0
  for (let y = 0; y < tray.height; y++) {
    for (let x = 0; x < tray.width; x++) {
      const [red, green, blue, alpha] = tray.pixel(x, y)
      if (alpha > 0) {
        assert.deepEqual([red, green, blue], [255, 255, 255])
        visibleTrayPixels += 1
      }
    }
  }
  assert.ok(visibleTrayPixels > 0)
})

test('desktop shell accent token uses the Delta brand palette', () => {
  const styles = readFileSync(join(repoRoot, 'apps', 'desktop', 'resources', 'app', 'workspace.css'), 'utf8')
  assert.match(styles, /--delta-accent:\s*light-dark\(#2458CC, #7DA6F5\);/)
})
