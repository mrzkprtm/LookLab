package com.looklab.camera.gl

import android.opengl.GLES30.*
import kotlin.math.ln
import kotlin.math.max

/**
 * Lightweight live renderer for the viewfinder and video recording.
 *
 * All colour/tone work comes from a 3D LUT baked from the full LookLab shader
 * ([LookProgram.bakeLut]), so colours match the full shader exactly. Spatial
 * effects use a handful of taps: edge-aware denoise + gated sharpen from a
 * 4-tap cross, chroma NR from one mip-blurred tap, clarity from one coarse
 * tap, plus vignette and grain. ~8 texture reads per pixel, cheap enough for
 * 1080p30 on entry-level GPUs (Adreno 610).
 */
class LiveProgram(vertexSrc: String) {
    private val prog = compileProgram(vertexSrc, FRAG)
    private val locs = HashMap<String, Int>()
    private fun loc(n: String) = locs.getOrPut(n) { glGetUniformLocation(prog, n) }
    private val lutTex: Int
    private var lutSize = 2

    init {
        val t = IntArray(1)
        glGenTextures(1, t, 0)
        lutTex = t[0]
        val id = FloatArray(24)
        var o = 0
        for (b in 0..1) for (g in 0..1) for (r in 0..1) {
            id[o++] = r.toFloat(); id[o++] = g.toFloat(); id[o++] = b.toFloat()
        }
        setLut(id, 2)
    }

    fun setLut(data: FloatArray, n: Int) {
        glBindTexture(GL_TEXTURE_3D, lutTex)
        glTexImage3D(GL_TEXTURE_3D, 0, GL_RGB16F, n, n, n, 0, GL_RGB, GL_FLOAT, floatBuffer(data))
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_MIN_FILTER, GL_LINEAR)
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_MAG_FILTER, GL_LINEAR)
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE)
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE)
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_WRAP_R, GL_CLAMP_TO_EDGE)
        lutSize = n
    }

    fun render(
        params: Map<String, Float>,
        srcTex: Int,
        srcW: Int,
        srcH: Int,
        outW: Int,
        outH: Int,
        view: FloatArray,
        seed: Float,
        tri: FullScreenTriangle,
    ) {
        glUseProgram(prog)
        glActiveTexture(GL_TEXTURE0)
        glBindTexture(GL_TEXTURE_2D, srcTex)
        glUniform1i(loc("uImage"), 0)
        glActiveTexture(GL_TEXTURE1)
        glBindTexture(GL_TEXTURE_3D, lutTex)
        glUniform1i(loc("uLut"), 1)
        glActiveTexture(GL_TEXTURE0)
        glUniform1f(loc("uLutSize"), lutSize.toFloat())

        val pxScale = max(1f, Mat3.scaleOf(view))
        glUniformMatrix3fv(loc("uMap"), 1, false, Mat3.toGl(view), 0)
        glUniform2f(loc("uOutSize"), outW.toFloat(), outH.toFloat())
        glUniform2f(loc("uSrcSize"), srcW.toFloat(), srcH.toFloat())
        glUniform2f(loc("uTexel"), pxScale / srcW, pxScale / srcH)
        glUniform1f(loc("uBaseLod"), (ln(pxScale.toDouble()) / ln(2.0)).toFloat())
        glUniform1f(loc("uSeed"), seed)
        glUniform1f(loc("uAspect"), srcW.toFloat() / srcH)
        for (k in listOf("sharpen", "clarity", "denoise", "chromaDenoise", "vignette", "grain")) {
            glUniform1f(loc("u_$k"), params[k] ?: 0f)
        }
        tri.draw()
    }

    companion object {
        private const val FRAG = """#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uImage;
uniform sampler3D uLut;
uniform float uLutSize;
uniform mat3 uMap;
uniform vec2 uOutSize, uSrcSize, uTexel;
uniform float uBaseLod, uSeed, uAspect;
uniform float u_sharpen, u_clarity, u_denoise, u_chromaDenoise, u_vignette, u_grain;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 tap(vec2 uv, float lod) { return textureLod(uImage, uv, lod).rgb; }
float hash(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}

void main() {
  vec2 o = vec2(vUv.x * uOutSize.x, (1.0 - vUv.y) * uOutSize.y);
  vec2 fpx = (uMap * vec3(o, 1.0)).xy;              // frame px (y-down)
  vec2 uv = vec2(fpx.x / uSrcSize.x, 1.0 - fpx.y / uSrcSize.y);
  vec3 c = tap(uv, uBaseLod);

  if (u_denoise > 0.0 || u_sharpen > 0.0) {
    vec3 n = tap(uv + vec2(0.0, uTexel.y), uBaseLod);
    vec3 s = tap(uv - vec2(0.0, uTexel.y), uBaseLod);
    vec3 e = tap(uv + vec2(uTexel.x, 0.0), uBaseLod);
    vec3 w = tap(uv - vec2(uTexel.x, 0.0), uBaseLod);
    float L = luma(c);
    // edge-aware average: neighbours that differ a lot (edges) count less
    float k = 1.0 / (0.002 + u_denoise * 0.02);
    vec4 d = vec4(luma(n), luma(s), luma(e), luma(w)) - L;
    vec4 wt = 1.0 / (1.0 + d * d * k);
    vec3 avg = (n * wt.x + s * wt.y + e * wt.z + w * wt.w + c) / (wt.x + wt.y + wt.z + wt.w + 1.0);
    c = mix(c, avg, clamp(u_denoise * 1.6, 0.0, 1.0));
    // gated unsharp from the plain cross average: edges only, flat noise untouched
    float detail = L - luma(n + s + e + w) * 0.25;
    float gate = smoothstep(0.02, 0.05, abs(detail));
    c += clamp(detail, -0.12, 0.12) * gate * u_sharpen * 2.2;
  }

  // low-frequency luma blotches: flat areas pulled toward a ~10 px mean, edges kept
  if (u_denoise > 0.0) {
    float L = luma(c);
    float Lm = luma(tap(uv, uBaseLod + 2.5));
    float dd = (L - Lm) / (0.015 + u_denoise * 0.06);
    c += (Lm - L) * exp(-dd * dd) * clamp(u_denoise * 1.3, 0.0, 0.85);
  }

  if (u_chromaDenoise > 0.0) {
    // two scales: ~4 px (speckles) and ~30 px (ISP colour mottling)
    float L = luma(c);
    vec3 b = tap(uv, uBaseLod + 2.0);
    float w = exp(-(luma(b) - L) * (luma(b) - L) * 120.0);
    c = L + mix(c - L, b - luma(b), u_chromaDenoise * 0.85 * w);
    vec3 bb = tap(uv, uBaseLod + 4.5);
    float dl = (luma(bb) - L) / 0.12;
    c = L + mix(c - L, bb - luma(bb), clamp(u_chromaDenoise * 0.8, 0.0, 0.8) * exp(-dl * dl));
  }

  if (u_clarity != 0.0) {
    float lb = luma(tap(uv, uBaseLod + 3.0));
    float ls = luma(c);
    c += (ls - lb) * u_clarity * 1.4 * (1.0 - abs(ls * 2.0 - 1.0));
  }

  // all colour & tone: LUT baked from the full LookLab shader
  vec3 lc = clamp(c, 0.0, 1.0) * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize;
  vec3 g = texture(uLut, lc).rgb;

  vec2 fuv = fpx / uSrcSize;
  vec2 dv = (fuv - 0.5) * vec2(uAspect > 1.0 ? 1.0 : uAspect, uAspect > 1.0 ? 1.0 / uAspect : 1.0);
  float vmask = smoothstep(0.35, 1.05, length(dv) * 1.414);
  g = u_vignette >= 0.0 ? g * (1.0 - u_vignette * vmask * 0.75) : mix(g, vec3(1.0), -u_vignette * vmask * 0.5);
  if (u_grain > 0.0) {
    float nz = hash(gl_FragCoord.xy + uSeed * 37.0) + hash(gl_FragCoord.yx * 1.37 + uSeed) - 1.0;
    g += nz * u_grain * 0.11 * (1.0 - abs(luma(g) * 2.0 - 1.0) * 0.6);
  }
  outColor = vec4(clamp(g, 0.0, 1.0), 1.0);
}
"""
    }
}
