import { FRAG, TEMPORAL_FRAG, VERT } from './shaders'
import type { LookParams } from './params'
import type { Lut } from './presets'
import { chain, scale, scaleOf, toGl, type Mat3 } from './mat3'

const UNIFORM_MAP: [string, keyof LookParams][] = [
  ['uExposure', 'exposure'],
  ['uContrast', 'contrast'],
  ['uHighlights', 'highlights'],
  ['uShadows', 'shadows'],
  ['uWhites', 'whites'],
  ['uBlacks', 'blacks'],
  ['uTemp', 'temperature'],
  ['uTint', 'tint'],
  ['uSat', 'saturation'],
  ['uVib', 'vibrance'],
  ['uFade', 'fade'],
  ['uSharpen', 'sharpen'],
  ['uClarity', 'clarity'],
  ['uDenoise', 'denoise'],
  ['uChromaNR', 'chromaDenoise'],
  ['uDehaze', 'dehaze'],
  ['uDeblock', 'deblock'],
  ['uGrain', 'grain'],
  ['uVignette', 'vignette'],
  ['uSplitShadowHue', 'splitShadowHue'],
  ['uSplitHighHue', 'splitHighlightHue'],
  ['uSplitAmount', 'splitAmount'],
  ['uSplitBalance', 'splitBalance'],
  ['uLutStrength', 'lutStrength'],
]

export interface RenderOptions {
  split?: number
  globalTone?: boolean
  seed?: number
  /** output px -> frame px (zoom/pan). Default: fit whole frame. */
  view?: Mat3
  /** frame px -> source px (stabilization). Default: identity. */
  stab?: Mat3
}

/** WebGL2 look renderer: source texture (+ optional temporal NR), optional 3D LUT, one shader. */
export class LookEngine {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas
  readonly gl: WebGL2RenderingContext
  private prog: WebGLProgram
  private tprog: WebGLProgram
  private u = new Map<string, WebGLUniformLocation | null>()
  private srcTex: WebGLTexture
  private rawTex: WebGLTexture
  private lutTex: WebGLTexture
  private ping: [WebGLTexture, WebGLTexture] | null = null
  private pingSize = [0, 0]
  private pingIdx = 0
  private historyValid = false
  private fb: WebGLFramebuffer
  private current: WebGLTexture
  private lutSize = 2
  private hasLut = false
  srcW = 0
  srcH = 0

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas, preserve = false) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl2', {
      preserveDrawingBuffer: preserve,
      premultipliedAlpha: false,
      antialias: false,
    }) as WebGL2RenderingContext | null
    if (!gl) throw new Error('WebGL2 is not available in this browser')
    this.gl = gl

    this.prog = this.link(VERT, FRAG)
    this.tprog = this.link(VERT, TEMPORAL_FRAG)

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

    this.srcTex = gl.createTexture()!
    this.rawTex = gl.createTexture()!
    this.lutTex = gl.createTexture()!
    this.fb = gl.createFramebuffer()!
    this.current = this.srcTex
    this.setLut(null)

    gl.useProgram(this.tprog)
    gl.uniform1i(gl.getUniformLocation(this.tprog, 'uCur'), 2)
    gl.uniform1i(gl.getUniformLocation(this.tprog, 'uPrev'), 3)
    gl.useProgram(this.prog)
    gl.uniform1i(this.loc('uImage'), 0)
    gl.uniform1i(this.loc('uLut'), 1)
  }

  get maxTextureSize(): number {
    return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number
  }

  private link(vsSrc: string, fsSrc: string) {
    const gl = this.gl
    const prog = gl.createProgram()!
    gl.attachShader(prog, this.compile(gl.VERTEX_SHADER, vsSrc))
    gl.attachShader(prog, this.compile(gl.FRAGMENT_SHADER, fsSrc))
    gl.bindAttribLocation(prog, 0, 'aPos')
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link failed')
    return prog
  }

  private compile(type: number, src: string) {
    const gl = this.gl
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'compile failed')
    return s
  }

  private loc(name: string) {
    if (!this.u.has(name)) this.u.set(name, this.gl.getUniformLocation(this.prog, name))
    return this.u.get(name)!
  }

  private flipCanvas: HTMLCanvasElement | OffscreenCanvas | null = null

  private upload(tex: WebGLTexture, source: TexImageSource, mipmaps: boolean) {
    const gl = this.gl
    // WebGL ignores UNPACK_FLIP_Y_WEBGL for ImageBitmap sources, which would
    // upload photos upside down. Route them through a 2D canvas instead.
    if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
      const c = (this.flipCanvas ??=
        typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas'))
      c.width = source.width
      c.height = source.height
      const ctx = c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
      ctx.drawImage(source, 0, 0)
      source = c as TexImageSource
    }
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mipmaps ? gl.LINEAR : gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    if (mipmaps) gl.generateMipmap(gl.TEXTURE_2D)
  }

  /** Upload a still image / single frame as the source texture (with mipmaps). */
  setSource(source: TexImageSource, w: number, h: number) {
    this.upload(this.srcTex, source, true)
    this.srcW = w
    this.srcH = h
    this.current = this.srcTex
    this.historyValid = false
  }

  /** Forget the previous frame (call after seeking). */
  resetTemporal() {
    this.historyValid = false
  }

  /**
   * Upload a video frame. With `temporal` > 0 it is first blended with the
   * previous cleaned frame (recursive temporal noise reduction).
   */
  setVideoFrame(source: TexImageSource, w: number, h: number, temporal: number) {
    if (temporal <= 0) {
      this.setSource(source, w, h)
      return
    }
    const gl = this.gl
    this.srcW = w
    this.srcH = h
    this.upload(this.rawTex, source, false)

    if (!this.ping || this.pingSize[0] !== w || this.pingSize[1] !== h) {
      this.ping?.forEach((t) => gl.deleteTexture(t))
      this.ping = [gl.createTexture()!, gl.createTexture()!]
      for (const t of this.ping) {
        gl.bindTexture(gl.TEXTURE_2D, t)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      }
      this.pingSize = [w, h]
      this.historyValid = false
    }

    const prev = this.ping[this.pingIdx]
    const out = this.ping[1 - this.pingIdx]
    gl.useProgram(this.tprog)
    gl.uniform1f(gl.getUniformLocation(this.tprog, 'uStrength'), this.historyValid ? temporal : 0)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, this.rawTex)
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, this.historyValid ? prev : this.rawTex)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0)
    gl.viewport(0, 0, w, h)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, out)
    gl.generateMipmap(gl.TEXTURE_2D)

    this.pingIdx = 1 - this.pingIdx
    this.historyValid = true
    this.current = out
  }

  setLut(lut: Lut | null) {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    const size = lut ? lut.size : 2
    const data = lut ? lut.data : identityLutData(2)
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, size, size, size, 0, gl.RGB, gl.FLOAT, data)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE)
    this.lutSize = size
    this.hasLut = !!lut
    gl.activeTexture(gl.TEXTURE0)
  }

  /** Default view: fit the whole frame into the output. */
  fitView(outW: number, outH: number): Mat3 {
    return scale(this.srcW / outW, this.srcH / outH)
  }

  private setUniforms(p: LookParams, outW: number, outH: number, mode: number, opts: RenderOptions) {
    const gl = this.gl
    gl.useProgram(this.prog)
    for (const [u, k] of UNIFORM_MAP) gl.uniform1f(this.loc(u), p[k])
    gl.uniform1f(this.loc('uLutSize'), this.lutSize)
    gl.uniform1f(this.loc('uHasLut'), this.hasLut ? 1 : 0)

    const view = opts.view ?? this.fitView(outW, outH)
    const map = opts.stab ? chain(opts.stab, view) : view
    const pxScale = Math.max(1, scaleOf(view)) // source px per output px
    gl.uniformMatrix3fv(this.loc('uMap'), false, toGl(map))
    gl.uniformMatrix3fv(this.loc('uView'), false, toGl(view))
    gl.uniform2f(this.loc('uOutSize'), outW, outH)
    gl.uniform2f(this.loc('uSrcSize'), Math.max(1, this.srcW), Math.max(1, this.srcH))
    gl.uniform2f(this.loc('uTexel'), pxScale / Math.max(1, this.srcW), pxScale / Math.max(1, this.srcH))
    gl.uniform1f(this.loc('uBaseLod'), Math.log2(pxScale))
    gl.uniform1f(this.loc('uLocalLod'), Math.max(1, Math.log2(Math.max(this.srcW, this.srcH) / 40)))
    gl.uniform1i(this.loc('uMode'), mode)
    gl.uniform1i(this.loc('uGlobalTone'), opts.globalTone ? 1 : 0)
    gl.uniform1f(this.loc('uSplit'), opts.split ?? -1)
    gl.uniform1f(this.loc('uSeed'), opts.seed ?? 0)
    gl.uniform1f(this.loc('uAspect'), this.srcW / Math.max(1, this.srcH))
    gl.uniform2f(this.loc('uSrcTexel'), 1 / Math.max(1, this.srcW), 1 / Math.max(1, this.srcH))
  }

  /** Render the current source to the canvas at its current size. */
  render(p: LookParams, opts: RenderOptions = {}) {
    const gl = this.gl
    const w = this.canvas.width
    const h = this.canvas.height
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, w, h)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.current)
    this.setUniforms(p, w, h, 0, opts)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /**
   * Bake every color-only operation (incl. any loaded LUT) into an NxNxN cube.
   * Spatial effects (sharpen, clarity, grain, vignette...) are excluded; the
   * video exporter applies them with equivalent ffmpeg filters.
   */
  bakeLut(p: LookParams, n = 33): Lut {
    const gl = this.gl
    const W = n * n
    const H = n
    const ident = new Float32Array(W * H * 4)
    for (let b = 0; b < n; b++)
      for (let g = 0; g < n; g++)
        for (let r = 0; r < n; r++) {
          const i = (g * W + b * n + r) * 4
          ident[i] = r / (n - 1)
          ident[i + 1] = g / (n - 1)
          ident[i + 2] = b / (n - 1)
          ident[i + 3] = 1
        }

    const inTex = gl.createTexture()!
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, inTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, H, 0, gl.RGBA, gl.FLOAT, ident)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)

    const floatOk = !!gl.getExtension('EXT_color_buffer_float')
    const outTex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, outTex)
    if (floatOk) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, H, 0, gl.RGBA, gl.FLOAT, null)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    const fb = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0)

    gl.bindTexture(gl.TEXTURE_2D, inTex)
    gl.viewport(0, 0, W, H)
    const sw = this.srcW
    const sh = this.srcH
    this.srcW = W
    this.srcH = H
    this.setUniforms(p, W, H, 1, {})
    this.srcW = sw
    this.srcH = sh
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    const out = new Float32Array(n * n * n * 3)
    if (floatOk) {
      const px = new Float32Array(W * H * 4)
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px)
      copyCube(px, out, n, 1)
    } else {
      const px = new Uint8Array(W * H * 4)
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px)
      copyCube(px, out, n, 1 / 255)
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.deleteFramebuffer(fb)
    gl.deleteTexture(inTex)
    gl.deleteTexture(outTex)
    gl.bindTexture(gl.TEXTURE_2D, this.current)
    return { name: 'baked', size: n, data: out }
  }

  dispose() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

function copyCube(px: ArrayLike<number>, out: Float32Array, n: number, scale: number) {
  const W = n * n
  let o = 0
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const i = (g * W + b * n + r) * 4
        out[o++] = px[i] * scale
        out[o++] = px[i + 1] * scale
        out[o++] = px[i + 2] * scale
      }
}

export function identityLutData(n: number) {
  const d = new Float32Array(n * n * n * 3)
  let o = 0
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        d[o++] = r / (n - 1)
        d[o++] = g / (n - 1)
        d[o++] = b / (n - 1)
      }
  return d
}
