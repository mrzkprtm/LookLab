package com.looklab.camera.gl

import android.content.res.AssetManager
import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.opengl.EGLSurface
import android.opengl.GLES11Ext
import android.opengl.GLES30.*
import android.opengl.GLUtils
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import android.util.Size
import android.view.Surface
import androidx.camera.core.SurfaceRequest
import com.looklab.camera.stab.MotionTracker
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Owns the GL thread. Camera frames arrive on a SurfaceTexture (OES), get
 * rotated upright into an RGBA texture (+ optional temporal NR + mipmaps), then
 * the LookLab shader draws them to the viewfinder and, while recording, to the
 * video encoder's input surface.
 */
class CameraRenderer(private val assets: AssetManager) : SurfaceTexture.OnFrameAvailableListener {
    private val thread = HandlerThread("LookLabGL").apply { start() }
    private val handler = Handler(thread.looper)
    private val glExecutor = Executor { handler.post(it) }
    private val main = Handler(Looper.getMainLooper())

    private lateinit var egl: EglCore
    private lateinit var tri: FullScreenTriangle
    private lateinit var oes: OesProgram
    private lateinit var look: LookProgram
    private lateinit var temporal: TemporalProgram
    private var oesTex = 0
    private var surfaceTexture: SurfaceTexture? = null
    private var cameraSurface: Surface? = null
    private val texMatrix = FloatArray(16)

    // camera stream
    @Volatile private var rotation = 90
    private var bufW = 0
    private var bufH = 0
    private var frame: RenderTexture? = null
    private var raw: RenderTexture? = null
    private var ping: Array<RenderTexture>? = null
    private var pingIdx = 0
    private var historyValid = false
    private var frameCount = 0
    private var fpsT0 = 0L
    private var workNs = 0L
    private val recStage = LongArray(3)

    // display
    private var display: EGLSurface? = null
    private var dispW = 0
    private var dispH = 0

    // recording
    private var encoder: EGLSurface? = null
    private var encW = 0
    private var encH = 0
    private var onEncoderFrame: ((Long) -> Unit)? = null
    private var tracker: MotionTracker? = null
    private var analysis: RenderTexture? = null
    private var analysisBuf: ByteBuffer? = null
    private var pbo: IntArray? = null
    private var pboIdx = 0
    private val pboTs = LongArray(2) { -1L }
    private lateinit var copyProg: CopyProgram
    private lateinit var live: LiveProgram
    private var bakedFor: Map<String, Float>? = null

    /** Effective look parameters (preset × strength + sliders). */
    @Volatile var params: Map<String, Float> = emptyMap()

    /** Mirror the viewfinder (front camera). Recordings/photos are not mirrored. */
    @Volatile var mirrorPreview = false

    /** Called on the main thread when the upright frame size changes. */
    var onFrameSize: ((Size) -> Unit)? = null

    /** Called on the main thread once the first correctly-oriented frame of a new camera stream is shown. */
    var onStreamReady: (() -> Unit)? = null
    @Volatile private var transformKnown = false
    private var awaitingFirst = false
    private var framesSinceRequest = 0
    private var lastMatrixSig = ""
    /** frames from the camera already arrive mirrored (selfie view) */
    @Volatile private var producerMirror = false

    @Volatile private var released = false

    init {
        runOnGl {
            egl = EglCore()
            tri = FullScreenTriangle()
            val vert = assets.text("looklab/look.vert")
            oes = OesProgram(vert)
            look = LookProgram(vert, assets.text("looklab/look.frag"))
            temporal = TemporalProgram(vert, assets.text("looklab/temporal.frag"))
            copyProg = CopyProgram(vert)
            live = LiveProgram(vert)
            val t = IntArray(1)
            glGenTextures(1, t, 0)
            oesTex = t[0]
            glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oesTex)
            glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MIN_FILTER, GL_LINEAR)
            glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MAG_FILTER, GL_LINEAR)
            glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE)
            glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE)
        }
    }

    /* ---------------------------------------------------------------- */
    /* CameraX                                                           */
    /* ---------------------------------------------------------------- */

    /** Use as Preview.SurfaceProvider. */
    fun onSurfaceRequested(request: SurfaceRequest) {
        handler.post {
            if (released) {
                request.willNotProvideSurface()
                return@post
            }
            val res = request.resolution
            val st = surfaceTexture ?: SurfaceTexture(oesTex).also {
                it.setOnFrameAvailableListener(this, handler)
                surfaceTexture = it
            }
            st.setDefaultBufferSize(res.width, res.height)
            bufW = res.width
            bufH = res.height
            historyValid = false
            transformKnown = false
            awaitingFirst = true
            framesSinceRequest = 0
            val surface = Surface(st)
            cameraSurface = surface
            request.setTransformationInfoListener(glExecutor) { info ->
                rotation = ((info.rotationDegrees % 360) + 360) % 360
                transformKnown = true
                publishFrameSize()
            }
            request.provideSurface(surface, glExecutor) { surface.release() }
            publishFrameSize()
        }
    }

    private fun uprightSize(): Size =
        if (rotation == 90 || rotation == 270) Size(bufH, bufW) else Size(bufW, bufH)

    private fun publishFrameSize() {
        val s = uprightSize()
        if (s.width > 0) main.post { onFrameSize?.invoke(s) }
    }

    /* ---------------------------------------------------------------- */
    /* Viewfinder surface                                                */
    /* ---------------------------------------------------------------- */

    fun setDisplaySurface(surface: Surface?, width: Int, height: Int) = runOnGl {
        display?.let {
            egl.makeOffscreenCurrent()
            egl.releaseSurface(it)
        }
        display = surface?.let { egl.createWindowSurface(it) }
        dispW = width
        dispH = height
        Log.d(TAG, "display surface ${if (surface == null) "released" else "${width}x$height valid=${surface.isValid}"}")
    }

    /* ---------------------------------------------------------------- */
    /* Per-frame work                                                    */
    /* ---------------------------------------------------------------- */

    override fun onFrameAvailable(st: SurfaceTexture) {
        if (released) return
        try {
            val t0 = System.nanoTime()
            drawFrame(st)
            workNs += System.nanoTime() - t0
        } catch (e: Throwable) {
            Log.e(TAG, "drawFrame failed", e)
        }
    }

    private fun drawFrame(st: SurfaceTexture) {
        egl.makeOffscreenCurrent()
        st.updateTexImage()
        st.getTransformMatrix(texMatrix)
        // Some producers (e.g. Xiaomi/Qualcomm) already put the display rotation into the
        // SurfaceTexture matrix. Measure it (matrix = flipY · R) and only apply what's left.
        // det < 0: matrix = flipY · R (normal).  det > 0: the producer also mirrored the
        // image (front camera on some phones), so the rotation is read from the matrix as-is.
        val det = texMatrix[0] * texMatrix[5] - texMatrix[4] * texMatrix[1]
        producerMirror = det > 0f
        val ang = if (producerMirror) kotlin.math.atan2(texMatrix[1].toDouble(), texMatrix[0].toDouble())
        else kotlin.math.atan2(-texMatrix[1].toDouble(), texMatrix[0].toDouble())
        val included = ((Math.round(Math.toDegrees(ang) / 90.0) * 90 % 360 + 360) % 360).toInt()
        val extraRotation = ((rotation - included) % 360 + 360) % 360
        val sig = "%.1f,%.1f,%.1f,%.1f r%d".format(texMatrix[0], texMatrix[1], texMatrix[4], texMatrix[5], rotation)
        if (sig != lastMatrixSig) {
            lastMatrixSig = sig
            Log.d(TAG, "transform m=[$sig] included=$included extra=$extraRotation mirrored=$producerMirror buf=${bufW}x$bufH")
        }
        val size = uprightSize()
        val fw = size.width
        val fh = size.height
        if (fw <= 0 || fh <= 0) return
        ensureTargets(fw, fh)

        val p = params
        val t = p["temporalDenoise"] ?: 0f
        val src: RenderTexture
        if (t > 0f) {
            val r = raw!!
            r.bindTarget()
            oes.draw(oesTex, texMatrix, extraRotation, tri)
            val pp = ping!!
            val prev = pp[pingIdx]
            val out = pp[1 - pingIdx]
            out.bindTarget()
            temporal.draw(r.tex, if (historyValid) prev.tex else r.tex, if (historyValid) t else 0f, tri)
            out.generateMipmaps()
            pingIdx = 1 - pingIdx
            historyValid = true
            src = out
        } else {
            val f = frame!!
            f.bindTarget()
            oes.draw(oesTex, texMatrix, extraRotation, tri)
            f.generateMipmaps()
            historyValid = false
            src = f
        }
        frameCount++
        val seed = (frameCount % 1000).toFloat()
        if (frameCount % 60 == 0) {
            val now = System.nanoTime()
            if (fpsT0 > 0) Log.d(TAG, "fps=%.1f work=%.1fms/frame %dx%d".format(60e9 / (now - fpsT0), workNs / 60 / 1e6, fw, fh))
            workNs = 0
            if (encoder != null) Log.d(TAG, "rec render=%.1f swap=%.1f motion=%.1f ms".format(recStage[0]/60/1e6, recStage[1]/60/1e6, recStage[2]/60/1e6))
            recStage.fill(0)
            fpsT0 = now
        }

        // colour/tone of the current look as a LUT (re-baked only when params change)
        if (bakedFor !== p) {
            live.setLut(look.bakeLut(p, tri, 33), 33)
            bakedFor = p
        }

        display?.let { d ->
            egl.makeCurrent(d)
            glBindFramebuffer(GL_FRAMEBUFFER, 0)
            glViewport(0, 0, dispW, dispH)
            live.render(p, src.tex, fw, fh, dispW, dispH, Mat3.cover(fw, fh, dispW, dispH, mirrorX = mirrorPreview != producerMirror), seed, tri)
            if (!egl.swap(d) && frameCount % 30 == 0) Log.w(TAG, "display swap failed: 0x" + Integer.toHexString(android.opengl.EGL14.eglGetError()))
            // ready once oriented (or after a few frames if no new transform info comes)
            if (awaitingFirst) framesSinceRequest++
            if (awaitingFirst && (transformKnown || framesSinceRequest > 8)) {
                awaitingFirst = false
                Log.d(TAG, "stream ready after $framesSinceRequest frames (transformKnown=$transformKnown)")
                main.post { onStreamReady?.invoke() }
            }
        }

        encoder?.let { e ->
            val r0 = System.nanoTime()
            egl.makeCurrent(e)
            glBindFramebuffer(GL_FRAMEBUFFER, 0)
            glViewport(0, 0, encW, encH)
            live.render(p, src.tex, fw, fh, encW, encH, Mat3.cover(fw, fh, encW, encH, mirrorX = producerMirror), seed, tri)
            val ts = System.nanoTime()
            egl.setPresentationTime(e, ts)
            val r1 = System.nanoTime()
            egl.swap(e)
            val r2 = System.nanoTime()
            onEncoderFrame?.invoke(ts)
            recStage[0] += r1 - r0; recStage[1] += r2 - r1

            // motion analysis for post-recording stabilization: tiny copy of the frame
            tracker?.let { tr ->
                egl.makeOffscreenCurrent()
                val a = analysis ?: RenderTexture(tr.analysisW, tr.analysisH, mipmaps = false).also { analysis = it }
                val buf = analysisBuf ?: ByteBuffer.allocateDirect(tr.analysisW * tr.analysisH * 4).order(ByteOrder.nativeOrder()).also { analysisBuf = it }
                a.bindTarget()
                copyProg.draw(src.tex, tri)
                // async readback: this frame goes into one PBO, the previous frame is
                // mapped from the other, so the CPU never waits for the GPU
                val size = tr.analysisW * tr.analysisH * 4
                val pb = pbo ?: IntArray(2).also { ids ->
                    glGenBuffers(2, ids, 0)
                    for (id in ids) {
                        glBindBuffer(GL_PIXEL_PACK_BUFFER, id)
                        glBufferData(GL_PIXEL_PACK_BUFFER, size, null, GL_STREAM_READ)
                    }
                    pbo = ids
                    pboTs[0] = -1L
                    pboTs[1] = -1L
                }
                glBindBuffer(GL_PIXEL_PACK_BUFFER, pb[pboIdx])
                glReadPixels(0, 0, tr.analysisW, tr.analysisH, GL_RGBA, GL_UNSIGNED_BYTE, 0)
                pboTs[pboIdx] = ts
                val other = 1 - pboIdx
                if (pboTs[other] >= 0) {
                    glBindBuffer(GL_PIXEL_PACK_BUFFER, pb[other])
                    val mapped = glMapBufferRange(GL_PIXEL_PACK_BUFFER, 0, size, GL_MAP_READ_BIT) as? ByteBuffer
                    if (mapped != null) {
                        mapped.order(ByteOrder.nativeOrder())
                        tr.push(pboTs[other], mapped, mirrored = producerMirror)
                        glUnmapBuffer(GL_PIXEL_PACK_BUFFER)
                    }
                }
                glBindBuffer(GL_PIXEL_PACK_BUFFER, 0)
                pboIdx = other
                glBindFramebuffer(GL_FRAMEBUFFER, 0)
                buf.rewind()
                recStage[2] += System.nanoTime() - r2
            }
        }
    }

    private fun ensureTargets(w: Int, h: Int) {
        if (frame?.width == w && frame?.height == h) return
        frame?.release()
        raw?.release()
        ping?.forEach { it.release() }
        frame = RenderTexture(w, h, mipmaps = true)
        raw = RenderTexture(w, h, mipmaps = false)
        ping = arrayOf(RenderTexture(w, h, mipmaps = true), RenderTexture(w, h, mipmaps = true))
        historyValid = false
    }

    /* ---------------------------------------------------------------- */
    /* Recording                                                         */
    /* ---------------------------------------------------------------- */

    /** Current upright frame size, for sizing the encoder. */
    fun currentFrameSize(): Size {
        var s = Size(0, 0)
        runOnGl { s = uprightSize() }
        return s
    }

    fun attachEncoder(surface: Surface, width: Int, height: Int, motion: MotionTracker?, onFrame: (Long) -> Unit) = runOnGl {
        encoder = egl.createWindowSurface(surface)
        encW = width
        encH = height
        onEncoderFrame = onFrame
        tracker = motion
        analysis?.release()
        analysis = null
        analysisBuf = null
        pbo?.let { glDeleteBuffers(2, it, 0) }
        pbo = null
        pboIdx = 0
    }

    fun detachEncoder() = runOnGl {
        encoder?.let {
            egl.makeOffscreenCurrent()
            egl.releaseSurface(it)
        }
        encoder = null
        onEncoderFrame = null
        tracker = null
    }

    /* ---------------------------------------------------------------- */
    /* Stills                                                            */
    /* ---------------------------------------------------------------- */

    /** Apply the look to a full-resolution upright bitmap. Blocking; call off the main thread. */
    fun renderStill(input: Bitmap, p: Map<String, Float>): Bitmap {
        var result: Bitmap? = null
        runOnGl {
            egl.makeOffscreenCurrent()
            val maxTex = IntArray(1).also { glGetIntegerv(GL_MAX_TEXTURE_SIZE, it, 0) }[0]
            val s = minOf(1f, maxTex.toFloat() / max(input.width, input.height))
            val w = (input.width * s).roundToInt()
            val h = (input.height * s).roundToInt()

            // GL textures are bottom-up: upload the bitmap flipped vertically.
            val m = Matrix().apply {
                postScale(s, -s)
                postTranslate(0f, h.toFloat())
            }
            val flipped = Bitmap.createBitmap(input, 0, 0, input.width, input.height, m, true)

            val t = IntArray(1)
            glGenTextures(1, t, 0)
            glBindTexture(GL_TEXTURE_2D, t[0])
            val levels = 1 + floor(ln(max(w, h).toDouble()) / ln(2.0)).toInt()
            glTexStorage2D(GL_TEXTURE_2D, levels, GL_RGBA8, w, h)
            GLUtils.texSubImage2D(GL_TEXTURE_2D, 0, 0, 0, flipped)
            flipped.recycle()
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_LINEAR)
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR)
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE)
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE)
            glGenerateMipmap(GL_TEXTURE_2D)

            val out = RenderTexture(w, h, mipmaps = false)
            out.bindTarget()
            // flipY: framebuffer row 0 = image top, so glReadPixels gives Bitmap order
            look.render(p, t[0], w, h, w, h, Mat3.cover(w, h, w, h, flipY = true), false, 7f, tri)
            val buf = ByteBuffer.allocateDirect(w * h * 4).order(ByteOrder.nativeOrder())
            glReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, buf)
            glBindFramebuffer(GL_FRAMEBUFFER, 0)
            out.release()
            glDeleteTextures(1, t, 0)
            buf.rewind()
            result = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply { copyPixelsFromBuffer(buf) }
        }
        return result!!
    }

    /* ---------------------------------------------------------------- */

    fun release() {
        runOnGl {
            released = true
            surfaceTexture?.release()
            cameraSurface?.release()
            display?.let { egl.releaseSurface(it) }
            encoder?.let { egl.releaseSurface(it) }
            frame?.release()
            raw?.release()
            ping?.forEach { it.release() }
            egl.release()
        }
        thread.quitSafely()
    }

    private fun runOnGl(block: () -> Unit) {
        if (Looper.myLooper() == thread.looper) {
            block()
            return
        }
        val latch = CountDownLatch(1)
        var error: Throwable? = null
        handler.post {
            try {
                block()
            } catch (e: Throwable) {
                error = e
            } finally {
                latch.countDown()
            }
        }
        latch.await()
        error?.let { throw RuntimeException(it) }
    }

    companion object {
        private const val TAG = "LookLabGL"
    }
}
