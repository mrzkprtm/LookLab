package com.looklab.camera.stab

import android.content.Context
import android.graphics.SurfaceTexture
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.opengl.GLES11Ext
import android.opengl.GLES30.*
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.view.Surface
import com.looklab.camera.capture.MediaSaver
import com.looklab.camera.capture.VideoRecorder
import com.looklab.camera.gl.EglCore
import com.looklab.camera.gl.FullScreenTriangle
import com.looklab.camera.gl.Mat3
import com.looklab.camera.gl.compileProgram
import java.nio.ByteBuffer

/**
 * Post-recording stabilization: decode the recorded video, warp every frame by
 * the planned correction on the GPU (same matrix as the web preview), re-encode
 * with the same codec, copy the audio track untouched, and replace the file in
 * the gallery. Blocking; run on a background thread.
 */
class StabilizeJob(
    private val context: Context,
    private val source: Uri,
    private val plan: StabPlan,
    private val onProgress: (Float) -> Unit,
) {
    private val frameLock = Object()
    private var frameReady = false

    fun run(): Uri {
        val resolver = context.contentResolver
        val inPfd = resolver.openFileDescriptor(source, "r") ?: error("cannot open source")
        val videoEx = MediaExtractor().apply { setDataSource(inPfd.fileDescriptor) }
        val audioEx = MediaExtractor().apply { setDataSource(inPfd.fileDescriptor) }
        val vTrack = (0 until videoEx.trackCount).first { videoEx.getTrackFormat(it).getString(MediaFormat.KEY_MIME)!!.startsWith("video/") }
        val aTrack = (0 until audioEx.trackCount).firstOrNull { audioEx.getTrackFormat(it).getString(MediaFormat.KEY_MIME)!!.startsWith("audio/") }
        videoEx.selectTrack(vTrack)
        aTrack?.let { audioEx.selectTrack(it) }
        val inFormat = videoEx.getTrackFormat(vTrack)
        val w = inFormat.getInteger(MediaFormat.KEY_WIDTH)
        val h = inFormat.getInteger(MediaFormat.KEY_HEIGHT)
        val durationUs = if (inFormat.containsKey(MediaFormat.KEY_DURATION)) inFormat.getLong(MediaFormat.KEY_DURATION) else 0L

        // encoder: same codec family as the recording
        val (mime, codecName) = VideoRecorder.pickVideoCodec(w, h)
        val encoder = MediaCodec.createByCodecName(codecName)
        encoder.configure(
            MediaFormat.createVideoFormat(mime, w, h).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, (VideoRecorder.bitrateFor(w, h, mime) * 1.15).toInt())
                setInteger(MediaFormat.KEY_FRAME_RATE, 30)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            },
            null, null, MediaCodec.CONFIGURE_FLAG_ENCODE,
        )
        val encSurface = encoder.createInputSurface()
        encoder.start()

        // GL on this thread; decoder frames arrive on a SurfaceTexture
        val egl = EglCore()
        val eglSurface = egl.createWindowSurface(encSurface)
        egl.makeCurrent(eglSurface)
        val tri = FullScreenTriangle()
        val prog = compileProgram(VERT, FRAG)
        val oes = IntArray(1).also { glGenTextures(1, it, 0) }[0]
        glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oes)
        glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MIN_FILTER, GL_LINEAR)
        glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MAG_FILTER, GL_LINEAR)
        val cbThread = HandlerThread("LookLabStabFrames").apply { start() }
        val st = SurfaceTexture(oes).apply {
            setOnFrameAvailableListener({
                synchronized(frameLock) {
                    frameReady = true
                    frameLock.notifyAll()
                }
            }, Handler(cbThread.looper))
        }
        val decSurface = Surface(st)
        val decoder = MediaCodec.createDecoderByType(inFormat.getString(MediaFormat.KEY_MIME)!!)
        decoder.configure(inFormat, decSurface, null, 0)
        decoder.start()

        val (outUri, outPfd) = MediaSaver.createVideo(context)
        val muxer = MediaMuxer(outPfd.fileDescriptor, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        var muxVideo = -1
        var muxAudio = -1
        var muxStarted = false

        val texM = FloatArray(16)
        val info = MediaCodec.BufferInfo()
        val encInfo = MediaCodec.BufferInfo()
        var inputDone = false
        var decodeDone = false
        var encodeDone = false
        var firstPts = -1L
        val t0 = plan.t.firstOrNull() ?: 0.0
        var ok = false

        fun drainEncoder(endOfStream: Boolean) {
            while (true) {
                val idx = encoder.dequeueOutputBuffer(encInfo, if (endOfStream) 10_000 else 0)
                when {
                    idx == MediaCodec.INFO_TRY_AGAIN_LATER -> if (!endOfStream) return
                    idx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                        muxVideo = muxer.addTrack(encoder.outputFormat)
                        aTrack?.let { muxAudio = muxer.addTrack(audioEx.getTrackFormat(it)) }
                        muxer.start()
                        muxStarted = true
                    }
                    idx >= 0 -> {
                        val buf = encoder.getOutputBuffer(idx)!!
                        if (encInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0 && encInfo.size > 0 && muxStarted) {
                            muxer.writeSampleData(muxVideo, buf, encInfo)
                        }
                        encoder.releaseOutputBuffer(idx, false)
                        if (encInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
                            encodeDone = true
                            return
                        }
                    }
                }
            }
        }

        try {
            while (!encodeDone) {
                if (!inputDone) {
                    val i = decoder.dequeueInputBuffer(10_000)
                    if (i >= 0) {
                        val n = videoEx.readSampleData(decoder.getInputBuffer(i)!!, 0)
                        if (n < 0) {
                            decoder.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            decoder.queueInputBuffer(i, 0, n, videoEx.sampleTime, 0)
                            videoEx.advance()
                        }
                    }
                }
                if (!decodeDone) {
                    val o = decoder.dequeueOutputBuffer(info, 10_000)
                    if (o >= 0) {
                        val render = info.size != 0
                        decoder.releaseOutputBuffer(o, render)
                        if (render) {
                            awaitFrame()
                            st.updateTexImage()
                            st.getTransformMatrix(texM)
                            if (firstPts < 0) firstPts = info.presentationTimeUs
                            // align by time since the first frame on both sides
                            val time = t0 + (info.presentationTimeUs - firstPts) / 1e6
                            val (dx, dy, da) = StabPlanner.correctionAt(plan, time)
                            val m = Mat3.chain(
                                Mat3.translate(w / 2f, h / 2f),
                                Mat3.rotate(-da),
                                Mat3.translate(-dx, -dy),
                                Mat3.scale((1.0 / plan.zoom).toFloat()),
                                Mat3.translate(-w / 2f, -h / 2f),
                            )
                            glViewport(0, 0, w, h)
                            glUseProgram(prog)
                            glActiveTexture(GL_TEXTURE0)
                            glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oes)
                            glUniform1i(glGetUniformLocation(prog, "uTex"), 0)
                            glUniformMatrix4fv(glGetUniformLocation(prog, "uTexMatrix"), 1, false, texM, 0)
                            glUniformMatrix3fv(glGetUniformLocation(prog, "uMap"), 1, false, Mat3.toGl(m), 0)
                            glUniform2f(glGetUniformLocation(prog, "uSize"), w.toFloat(), h.toFloat())
                            tri.draw()
                            egl.setPresentationTime(eglSurface, info.presentationTimeUs * 1000)
                            egl.swap(eglSurface)
                            if (durationUs > 0) onProgress((info.presentationTimeUs.toFloat() / durationUs).coerceIn(0f, 0.98f))
                        }
                        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
                            decodeDone = true
                            encoder.signalEndOfInputStream()
                        }
                    }
                }
                drainEncoder(decodeDone)
            }

            // audio: copied sample by sample
            if (aTrack != null && muxStarted && muxAudio >= 0) {
                val buf = ByteBuffer.allocateDirect(1 shl 20)
                val ai = MediaCodec.BufferInfo()
                while (true) {
                    val n = audioEx.readSampleData(buf, 0)
                    if (n < 0) break
                    ai.set(0, n, audioEx.sampleTime, if (audioEx.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
                    muxer.writeSampleData(muxAudio, buf, ai)
                    audioEx.advance()
                }
            }
            muxer.stop()
            ok = true
        } catch (e: Throwable) {
            Log.e("LookLabStab", "stabilize failed", e)
            throw e
        } finally {
            runCatching { muxer.release() }
            runCatching { decoder.stop(); decoder.release() }
            runCatching { encoder.stop(); encoder.release() }
            runCatching { decSurface.release(); st.release() }
            runCatching { egl.releaseSurface(eglSurface); egl.release() }
            runCatching { encSurface.release() }
            cbThread.quitSafely()
            videoEx.release()
            audioEx.release()
            inPfd.close()
            outPfd.close()
            MediaSaver.finishVideo(context, outUri, ok)
        }
        // replace the original
        runCatching { resolver.delete(source, null, null) }
        onProgress(1f)
        return outUri
    }

    private fun awaitFrame() {
        synchronized(frameLock) {
            val deadline = System.currentTimeMillis() + 2500
            while (!frameReady) {
                val left = deadline - System.currentTimeMillis()
                if (left <= 0) error("decoder frame timeout")
                frameLock.wait(left)
            }
            frameReady = false
        }
    }

    companion object {
        private const val VERT = """#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
"""

        /** output px (y-down) -> source px via uMap (identical to the web stabMatrix), then OES sample. */
        private const val FRAG = """#version 300 es
#extension GL_OES_EGL_image_external_essl3 : require
precision highp float;
uniform samplerExternalOES uTex;
uniform mat4 uTexMatrix;
uniform mat3 uMap;
uniform vec2 uSize;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec2 p = vec2(vUv.x * uSize.x, (1.0 - vUv.y) * uSize.y);
  vec2 s = (uMap * vec3(p, 1.0)).xy;
  vec2 uv = vec2(s.x / uSize.x, 1.0 - s.y / uSize.y);
  outColor = vec4(texture(uTex, (uTexMatrix * vec4(uv, 0.0, 1.0)).xy).rgb, 1.0);
}
"""
    }
}
