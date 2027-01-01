package com.looklab.camera.gl

import android.content.res.AssetManager
import android.opengl.GLES11Ext
import android.opengl.GLES30.*
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

/* ------------------------------------------------------------------ */
/* Shader helpers                                                       */
/* ------------------------------------------------------------------ */

fun compileProgram(vs: String, fs: String): Int {
    fun shader(type: Int, src: String): Int {
        val s = glCreateShader(type)
        glShaderSource(s, src)
        glCompileShader(s)
        val ok = IntArray(1)
        glGetShaderiv(s, GL_COMPILE_STATUS, ok, 0)
        check(ok[0] != 0) { "shader compile failed: " + glGetShaderInfoLog(s) }
        return s
    }
    val p = glCreateProgram()
    glAttachShader(p, shader(GL_VERTEX_SHADER, vs))
    glAttachShader(p, shader(GL_FRAGMENT_SHADER, fs))
    glBindAttribLocation(p, 0, "aPos")
    glLinkProgram(p)
    val ok = IntArray(1)
    glGetProgramiv(p, GL_LINK_STATUS, ok, 0)
    check(ok[0] != 0) { "program link failed: " + glGetProgramInfoLog(p) }
    return p
}

fun AssetManager.text(path: String) = open(path).bufferedReader().use { it.readText() }

/** Full-screen triangle bound to attribute 0. */
class FullScreenTriangle {
    private val vao = IntArray(1)

    init {
        val buf = IntArray(1)
        glGenVertexArrays(1, vao, 0)
        glBindVertexArray(vao[0])
        glGenBuffers(1, buf, 0)
        glBindBuffer(GL_ARRAY_BUFFER, buf[0])
        val data = floatBuffer(floatArrayOf(-1f, -1f, 3f, -1f, -1f, 3f))
        glBufferData(GL_ARRAY_BUFFER, 6 * 4, data, GL_STATIC_DRAW)
        glEnableVertexAttribArray(0)
        glVertexAttribPointer(0, 2, GL_FLOAT, false, 0, 0)
        glBindVertexArray(0)
    }

    fun draw() {
        glBindVertexArray(vao[0])
        glDrawArrays(GL_TRIANGLES, 0, 3)
        glBindVertexArray(0)
    }
}

fun floatBuffer(a: FloatArray): FloatBuffer =
    ByteBuffer.allocateDirect(a.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply { put(a); position(0) }

/* ------------------------------------------------------------------ */
/* Textures                                                             */
/* ------------------------------------------------------------------ */

/** RGBA8 render target with a full mip chain (the look shader samples mip levels). */
class RenderTexture(val width: Int, val height: Int, mipmaps: Boolean = true) {
    val tex: Int
    val fbo: Int

    init {
        val t = IntArray(1)
        glGenTextures(1, t, 0)
        tex = t[0]
        glBindTexture(GL_TEXTURE_2D, tex)
        val levels = if (mipmaps) 1 + floor(ln(max(width, height).toDouble()) / ln(2.0)).toInt() else 1
        glTexStorage2D(GL_TEXTURE_2D, levels, GL_RGBA8, width, height)
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, if (mipmaps) GL_LINEAR_MIPMAP_LINEAR else GL_LINEAR)
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR)
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE)
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE)
        val f = IntArray(1)
        glGenFramebuffers(1, f, 0)
        fbo = f[0]
        glBindFramebuffer(GL_FRAMEBUFFER, fbo)
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0)
        check(glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE) { "incomplete framebuffer ${width}x$height" }
        glBindFramebuffer(GL_FRAMEBUFFER, 0)
    }

    fun bindTarget() {
        glBindFramebuffer(GL_FRAMEBUFFER, fbo)
        glViewport(0, 0, width, height)
    }

    fun generateMipmaps() {
        glBindTexture(GL_TEXTURE_2D, tex)
        glGenerateMipmap(GL_TEXTURE_2D)
    }

    fun release() {
        glDeleteFramebuffers(1, intArrayOf(fbo), 0)
        glDeleteTextures(1, intArrayOf(tex), 0)
    }
}

/* ------------------------------------------------------------------ */
/* 2D affine transforms (row-major 3x3, pixel coords, y down) — same as */
/* src/engine/mat3.ts                                                   */
/* ------------------------------------------------------------------ */

object Mat3 {
    fun identity() = floatArrayOf(1f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f)
    fun translate(x: Float, y: Float) = floatArrayOf(1f, 0f, x, 0f, 1f, y, 0f, 0f, 1f)
    fun scale(sx: Float, sy: Float = sx) = floatArrayOf(sx, 0f, 0f, 0f, sy, 0f, 0f, 0f, 1f)
    fun rotate(a: Float) = floatArrayOf(cos(a), -sin(a), 0f, sin(a), cos(a), 0f, 0f, 0f, 1f)

    fun mul(a: FloatArray, b: FloatArray): FloatArray {
        val r = FloatArray(9)
        for (i in 0..2) for (j in 0..2) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]
        return r
    }

    fun chain(vararg m: FloatArray) = m.fold(identity()) { acc, x -> mul(acc, x) }

    fun toGl(m: FloatArray) = floatArrayOf(m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8])

    fun scaleOf(m: FloatArray) = sqrt(abs(m[0] * m[4] - m[1] * m[3]))

    /**
     * output px -> frame px so the frame *covers* the output (centre crop).
     * [mirrorX] flips horizontally (selfie preview), [flipY] makes row 0 the
     * top of the image (for glReadPixels into a Bitmap).
     */
    fun cover(srcW: Int, srcH: Int, outW: Int, outH: Int, mirrorX: Boolean = false, flipY: Boolean = false): FloatArray {
        val s = minOf(srcW.toFloat() / outW, srcH.toFloat() / outH)
        return chain(
            translate(srcW / 2f, srcH / 2f),
            scale(if (mirrorX) -s else s, if (flipY) -s else s),
            translate(-outW / 2f, -outH / 2f),
        )
    }
}

/* ------------------------------------------------------------------ */
/* Camera OES -> upright RGBA                                           */
/* ------------------------------------------------------------------ */

class OesProgram(vertexSrc: String) {
    private val prog = compileProgram(
        vertexSrc,
        """#version 300 es
        #extension GL_OES_EGL_image_external_essl3 : require
        precision highp float;
        uniform samplerExternalOES uTex;
        uniform mat4 uTexMatrix;
        uniform int uRot;
        in vec2 vUv;
        out vec4 outColor;
        void main() {
          vec2 p = vUv;
          vec2 s = p;
          if (uRot == 90) s = vec2(1.0 - p.y, p.x);
          else if (uRot == 180) s = vec2(1.0 - p.x, 1.0 - p.y);
          else if (uRot == 270) s = vec2(p.y, 1.0 - p.x);
          outColor = vec4(texture(uTex, (uTexMatrix * vec4(s, 0.0, 1.0)).xy).rgb, 1.0);
        }
        """.trimIndent(),
    )
    private val uTexMatrix = glGetUniformLocation(prog, "uTexMatrix")
    private val uRot = glGetUniformLocation(prog, "uRot")

    fun draw(oesTex: Int, texMatrix: FloatArray, rotation: Int, tri: FullScreenTriangle) {
        glUseProgram(prog)
        glActiveTexture(GL_TEXTURE0)
        glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oesTex)
        glUniform1i(glGetUniformLocation(prog, "uTex"), 0)
        glUniformMatrix4fv(uTexMatrix, 1, false, texMatrix, 0)
        glUniform1i(uRot, rotation)
        tri.draw()
    }
}

/* ------------------------------------------------------------------ */
/* Plain copy (mip-filtered downscale) for motion analysis              */
/* ------------------------------------------------------------------ */

class CopyProgram(vertexSrc: String) {
    private val prog = compileProgram(
        vertexSrc,
        """#version 300 es
        precision highp float;
        uniform sampler2D uTex;
        in vec2 vUv;
        out vec4 outColor;
        void main() { outColor = vec4(texture(uTex, vUv).rgb, 1.0); }
        """.trimIndent(),
    )

    fun draw(tex: Int, tri: FullScreenTriangle) {
        glUseProgram(prog)
        glActiveTexture(GL_TEXTURE0)
        glBindTexture(GL_TEXTURE_2D, tex)
        glUniform1i(glGetUniformLocation(prog, "uTex"), 0)
        tri.draw()
    }
}

/* ------------------------------------------------------------------ */
/* Temporal noise reduction (assets/looklab/temporal.frag)              */
/* ------------------------------------------------------------------ */

class TemporalProgram(vertexSrc: String, fragSrc: String) {
    private val prog = compileProgram(vertexSrc, fragSrc)
    private val uStrength = glGetUniformLocation(prog, "uStrength")

    fun draw(cur: Int, prev: Int, strength: Float, tri: FullScreenTriangle) {
        glUseProgram(prog)
        glActiveTexture(GL_TEXTURE2)
        glBindTexture(GL_TEXTURE_2D, cur)
        glActiveTexture(GL_TEXTURE3)
        glBindTexture(GL_TEXTURE_2D, prev)
        glUniform1i(glGetUniformLocation(prog, "uCur"), 2)
        glUniform1i(glGetUniformLocation(prog, "uPrev"), 3)
        glUniform1f(uStrength, strength)
        tri.draw()
        glActiveTexture(GL_TEXTURE0)
    }
}

/* ------------------------------------------------------------------ */
/* The LookLab look shader (assets/looklab/look.frag)                   */
/* ------------------------------------------------------------------ */

class LookProgram(vertexSrc: String, fragSrc: String) {
    private val prog = compileProgram(vertexSrc, fragSrc)
    private val locs = HashMap<String, Int>()
    private val lutTex: Int

    private fun loc(name: String) = locs.getOrPut(name) { glGetUniformLocation(prog, name) }

    init {
        // identity 2x2x2 LUT (LUT presets come later)
        val t = IntArray(1)
        glGenTextures(1, t, 0)
        lutTex = t[0]
        glBindTexture(GL_TEXTURE_3D, lutTex)
        val id = FloatArray(24)
        var o = 0
        for (b in 0..1) for (g in 0..1) for (r in 0..1) {
            id[o++] = r.toFloat(); id[o++] = g.toFloat(); id[o++] = b.toFloat()
        }
        glTexImage3D(GL_TEXTURE_3D, 0, GL_RGB16F, 2, 2, 2, 0, GL_RGB, GL_FLOAT, floatBuffer(id))
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_MIN_FILTER, GL_LINEAR)
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_MAG_FILTER, GL_LINEAR)
    }

    /**
     * Render [srcTex] (srcW×srcH, rows bottom-up, with mipmaps) into the
     * currently bound target of size outW×outH. [view] maps output px -> frame px.
     */
    fun render(
        params: Map<String, Float>,
        srcTex: Int,
        srcW: Int,
        srcH: Int,
        outW: Int,
        outH: Int,
        view: FloatArray,
        globalTone: Boolean,
        seed: Float,
        tri: FullScreenTriangle,
        fast: Boolean = false,
    ) {
        setUniforms(params, srcTex, srcW, srcH, outW, outH, view, globalTone, seed, fast, mode = 0)
        tri.draw()
    }

    /**
     * Bake every colour/tone operation of the look into an n³ RGB cube (R fastest),
     * exactly like bakeLut() in src/engine/glEngine.ts. Spatial effects are excluded.
     */
    fun bakeLut(params: Map<String, Float>, tri: FullScreenTriangle, n: Int = 33): FloatArray {
        val w = n * n
        val h = n
        val ident = FloatArray(w * h * 4)
        for (b in 0 until n) for (g in 0 until n) for (r in 0 until n) {
            val i = (g * w + b * n + r) * 4
            ident[i] = r / (n - 1f); ident[i + 1] = g / (n - 1f); ident[i + 2] = b / (n - 1f); ident[i + 3] = 1f
        }
        val t = IntArray(2)
        glGenTextures(2, t, 0)
        glBindTexture(GL_TEXTURE_2D, t[0])
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA32F, w, h, 0, GL_RGBA, GL_FLOAT, floatBuffer(ident))
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST)
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST)

        val floatOk = glGetString(GL_EXTENSIONS)?.contains("GL_EXT_color_buffer_float") == true
        glBindTexture(GL_TEXTURE_2D, t[1])
        if (floatOk) glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA32F, w, h, 0, GL_RGBA, GL_FLOAT, null)
        else glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, null)
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST)
        val fb = IntArray(1).also { glGenFramebuffers(1, it, 0) }
        glBindFramebuffer(GL_FRAMEBUFFER, fb[0])
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, t[1], 0)
        glViewport(0, 0, w, h)
        setUniforms(params, t[0], w, h, w, h, Mat3.identity(), true, 0f, false, mode = 1)
        tri.draw()

        val out = FloatArray(n * n * n * 3)
        if (floatOk) {
            val px = ByteBuffer.allocateDirect(w * h * 16).order(ByteOrder.nativeOrder())
            glReadPixels(0, 0, w, h, GL_RGBA, GL_FLOAT, px)
            val f = px.asFloatBuffer()
            copyCube(n) { i -> f.get(i) }.copyInto(out)
        } else {
            val px = ByteBuffer.allocateDirect(w * h * 4).order(ByteOrder.nativeOrder())
            glReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, px)
            copyCube(n) { i -> (px.get(i).toInt() and 255) / 255f }.copyInto(out)
        }
        glBindFramebuffer(GL_FRAMEBUFFER, 0)
        glDeleteFramebuffers(1, fb, 0)
        glDeleteTextures(2, t, 0)
        return out
    }

    private fun copyCube(n: Int, read: (Int) -> Float): FloatArray {
        val w = n * n
        val out = FloatArray(n * n * n * 3)
        var o = 0
        for (b in 0 until n) for (g in 0 until n) for (r in 0 until n) {
            val i = (g * w + b * n + r) * 4
            out[o++] = read(i); out[o++] = read(i + 1); out[o++] = read(i + 2)
        }
        return out
    }

    private fun setUniforms(
        params: Map<String, Float>,
        srcTex: Int,
        srcW: Int,
        srcH: Int,
        outW: Int,
        outH: Int,
        view: FloatArray,
        globalTone: Boolean,
        seed: Float,
        fast: Boolean,
        mode: Int,
    ) {
        glUseProgram(prog)
        glActiveTexture(GL_TEXTURE0)
        glBindTexture(GL_TEXTURE_2D, srcTex)
        glUniform1i(loc("uImage"), 0)
        glActiveTexture(GL_TEXTURE1)
        glBindTexture(GL_TEXTURE_3D, lutTex)
        glUniform1i(loc("uLut"), 1)
        glActiveTexture(GL_TEXTURE0)

        for ((u, k) in UNIFORMS) glUniform1f(loc(u), params[k] ?: 0f)
        glUniform1f(loc("uLutSize"), 2f)
        glUniform1f(loc("uHasLut"), 0f)

        val pxScale = max(1f, Mat3.scaleOf(view))
        val gl = Mat3.toGl(view)
        glUniformMatrix3fv(loc("uMap"), 1, false, gl, 0)
        glUniformMatrix3fv(loc("uView"), 1, false, gl, 0)
        glUniform2f(loc("uOutSize"), outW.toFloat(), outH.toFloat())
        glUniform2f(loc("uSrcSize"), srcW.toFloat(), srcH.toFloat())
        glUniform2f(loc("uTexel"), pxScale / srcW, pxScale / srcH)
        glUniform1f(loc("uBaseLod"), (ln(pxScale.toDouble()) / ln(2.0)).toFloat())
        glUniform1f(loc("uLocalLod"), max(1f, (ln(max(srcW, srcH) / 40.0) / ln(2.0)).toFloat()))
        glUniform1i(loc("uMode"), mode)
        glUniform1i(loc("uGlobalTone"), if (globalTone) 1 else 0)
        glUniform1i(loc("uFast"), if (fast) 1 else 0)
        glUniform1f(loc("uSplit"), -1f)
        glUniform1f(loc("uSeed"), seed)
        glUniform1f(loc("uAspect"), srcW.toFloat() / srcH)
        glUniform2f(loc("uSrcTexel"), 1f / srcW, 1f / srcH)
    }

    companion object {
        /** Same table as UNIFORM_MAP in src/engine/glEngine.ts */
        val UNIFORMS = listOf(
            "uExposure" to "exposure", "uContrast" to "contrast", "uHighlights" to "highlights",
            "uShadows" to "shadows", "uWhites" to "whites", "uBlacks" to "blacks",
            "uTemp" to "temperature", "uTint" to "tint", "uSat" to "saturation", "uVib" to "vibrance",
            "uFade" to "fade", "uSharpen" to "sharpen", "uClarity" to "clarity", "uDenoise" to "denoise",
            "uChromaNR" to "chromaDenoise", "uDehaze" to "dehaze", "uDeblock" to "deblock",
            "uGrain" to "grain", "uVignette" to "vignette",
            "uSplitShadowHue" to "splitShadowHue", "uSplitHighHue" to "splitHighlightHue",
            "uSplitAmount" to "splitAmount", "uSplitBalance" to "splitBalance",
            "uLutStrength" to "lutStrength",
        )
    }
}
