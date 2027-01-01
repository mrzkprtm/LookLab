/**
 * 2D affine transforms as row-major 3x3: [a, b, c, d, e, f, 0, 0, 1]
 *   x' = a*x + b*y + c,  y' = d*x + e*y + f
 * All in pixel coordinates with y pointing down.
 */
export type Mat3 = [number, number, number, number, number, number, number, number, number]

export const identity = (): Mat3 => [1, 0, 0, 0, 1, 0, 0, 0, 1]
export const translate = (x: number, y: number): Mat3 => [1, 0, x, 0, 1, y, 0, 0, 1]
export const scale = (sx: number, sy = sx): Mat3 => [sx, 0, 0, 0, sy, 0, 0, 0, 1]
export const rotate = (a: number): Mat3 => {
  const c = Math.cos(a)
  const s = Math.sin(a)
  return [c, -s, 0, s, c, 0, 0, 0, 1]
}

export function mul(A: Mat3, B: Mat3): Mat3 {
  const r = new Array(9).fill(0) as Mat3
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) r[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j]
  return r
}

/** Compose left-to-right as written in math: chain(A, B, C) = A·B·C */
export const chain = (...ms: Mat3[]): Mat3 => ms.reduce((a, b) => mul(a, b), identity())

export function apply(m: Mat3, x: number, y: number): [number, number] {
  return [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]]
}

/** Column-major Float32Array for gl.uniformMatrix3fv(loc, false, ...) */
export function toGl(m: Mat3): Float32Array {
  return new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]])
}

/** Average linear scale factor of the 2x2 part. */
export const scaleOf = (m: Mat3) => Math.sqrt(Math.abs(m[0] * m[4] - m[1] * m[3]))
