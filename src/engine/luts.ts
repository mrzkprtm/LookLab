/** Extra 3D LUT formats: Autodesk/Lustre .3dl and image LUTs (HaldCLUT / 8×8 tile strips). */
import type { Lut } from './presets.ts'

/** .3dl: optional mesh line (input points), then N³ lines "R G B" integers, blue varying fastest. */
export function parse3dl(text: string, name = '3DL'): Lut {
  const rows: number[][] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || /^[A-Za-z]/.test(line)) continue
    const nums = line.split(/\s+/).map(Number)
    if (nums.some((v) => !Number.isFinite(v))) continue
    rows.push(nums)
  }
  // first row with many numbers is the input mesh
  const data = rows[0] && rows[0].length > 3 ? rows.slice(1) : rows
  const triplets = data.filter((r) => r.length === 3)
  const n = Math.round(Math.cbrt(triplets.length))
  if (n < 2 || n * n * n !== triplets.length) throw new Error(`.3dl: ${triplets.length} entries do not form a cube`)
  let max = 0
  for (const t of triplets) max = Math.max(max, t[0], t[1], t[2])
  const scale = max <= 1 ? 1 : max <= 1023 ? 1023 : max <= 4095 ? 4095 : 65535
  const out = new Float32Array(n * n * n * 3)
  // file index = r*n*n + g*n + b  ->  cube index = r + g*n + b*n*n
  for (let r = 0; r < n; r++)
    for (let g = 0; g < n; g++)
      for (let b = 0; b < n; b++) {
        const t = triplets[r * n * n + g * n + b]
        const o = (r + g * n + b * n * n) * 3
        out[o] = t[0] / scale
        out[o + 1] = t[1] / scale
        out[o + 2] = t[2] / scale
      }
  return { name, size: n, data: out }
}

/**
 * Image LUTs.
 *  - HaldCLUT level L: L³×L³ px, cube size L², pixels in R-fastest order.
 *  - Tile strip (e.g. 512×512 = 8×8 tiles of 64×64): x = r + (b % cols)·S, y = g + ⌊b / cols⌋·S.
 * 512×512 fits both; we pick the layout whose vertical neighbours are smoother.
 */
export function lutFromImage(img: ImageData, name = 'Image LUT'): Lut {
  const { width: W, height: H, data } = img
  const px = (x: number, y: number) => {
    const i = (y * W + x) * 4
    return [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255]
  }

  const halds: number[] = []
  for (let L = 2; L <= 16; L++) if (L * L * L === W && W === H) halds.push(L)
  const tiles: { S: number; cols: number }[] = []
  for (const S of [16, 25, 32, 33, 64]) {
    if (W % S || H % S) continue
    const cols = W / S
    const rowsN = H / S
    if (cols * rowsN === S) tiles.push({ S, cols })
  }
  if (!halds.length && !tiles.length) throw new Error(`A ${W}×${H} image is not a LUT (HaldCLUT or tile strip)`)

  const fromHald = (L: number): Lut => {
    const S = L * L
    const out = new Float32Array(S * S * S * 3)
    for (let i = 0; i < S * S * S; i++) {
      const [r, g, b] = px(i % W, Math.floor(i / W))
      out[i * 3] = r
      out[i * 3 + 1] = g
      out[i * 3 + 2] = b
    }
    return { name, size: S, data: out }
  }
  const fromTiles = ({ S, cols }: { S: number; cols: number }): Lut => {
    const out = new Float32Array(S * S * S * 3)
    let o = 0
    for (let b = 0; b < S; b++)
      for (let g = 0; g < S; g++)
        for (let r = 0; r < S; r++) {
          const [R, G, B] = px(r + (b % cols) * S, g + Math.floor(b / cols) * S)
          out[o++] = R
          out[o++] = G
          out[o++] = B
        }
    return { name, size: S, data: out }
  }

  if (halds.length && tiles.length) {
    // vertical step = 1 green step for tiles, (W / S) green steps for Hald
    let vert = 0
    let horiz = 0
    for (let y = 0; y < Math.min(H - 1, 60); y++)
      for (let x = 0; x < Math.min(W - 1, 60); x++) {
        const a = px(x, y)
        vert += Math.abs(px(x, y + 1)[1] - a[1])
        horiz += Math.abs(px(x + 1, y)[0] - a[0])
      }
    return vert > horiz * 3 ? fromHald(halds[0]) : fromTiles(tiles[0])
  }
  return halds.length ? fromHald(halds[0]) : fromTiles(tiles[0])
}
