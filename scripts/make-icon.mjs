// Generates resources/icon.png (512x512, the size macOS needs): the same mark as <Logo> in the app.
// Pure Node (zlib + CRC32), no image libraries needed. Run: npm run icon
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'

const S = 512
const px = Buffer.alloc(S * S * 4)
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))

// Geometry in the logo's 48x48 units, with a small margin around the square.
const MARGIN = 1.5
const RADIUS = 11
const BACK = hex('#23262d')
const dots = [
  { x: 24, y: 15.5, c: hex('#d97757') },
  { x: 15, y: 31, c: hex('#9d7cd8') },
  { x: 33, y: 31, c: hex('#4fa3e0') }
]
const DOT_RADIUS = 6.5

function colorAt(x, y) {
  const lo = MARGIN + RADIUS
  const hi = 48 - MARGIN - RADIUS
  const cx = Math.min(Math.max(x, lo), hi)
  const cy = Math.min(Math.max(y, lo), hi)
  if (Math.hypot(x - cx, y - cy) > RADIUS) return null
  return dots.find((d) => Math.hypot(x - d.x, y - d.y) <= DOT_RADIUS)?.c ?? BACK
}

const SUB = 4 // supersampling for smooth edges
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const sum = [0, 0, 0]
    let n = 0
    for (let k = 0; k < SUB * SUB; k++) {
      const c = colorAt(((x + ((k % SUB) + 0.5) / SUB) * 48) / S, ((y + (Math.floor(k / SUB) + 0.5) / SUB) * 48) / S)
      if (!c) continue
      c.forEach((v, i) => (sum[i] += v))
      n++
    }
    if (!n) continue
    const i = (y * S + x) * 4
    sum.forEach((v, k) => (px[i + k] = Math.round(v / n)))
    px[i + 3] = Math.round((n / (SUB * SUB)) * 255)
  }
}

const raw = Buffer.alloc((S * 4 + 1) * S)
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0
  px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4)
}

const table = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
function crc32(buf) {
  let c = -1
  for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(S, 0)
ihdr.writeUInt32BE(S, 4)
ihdr[8] = 8
ihdr[9] = 6
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
mkdirSync('resources', { recursive: true })
writeFileSync('resources/icon.png', png)
console.log('resources/icon.png written')
