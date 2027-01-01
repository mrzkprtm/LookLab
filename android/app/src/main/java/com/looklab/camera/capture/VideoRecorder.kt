package com.looklab.camera.capture

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaRecorder
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.util.Log
import android.view.Surface
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Records the graded frames: the GL renderer draws into [inputSurface]
 * (hardware HEVC encoder, falling back to H.264), audio comes from the mic as
 * AAC, both muxed into an MP4 in the gallery.
 */
class VideoRecorder(
    private val context: Context,
    val width: Int,
    val height: Int,
    fps: Int = 30,
    withAudio: Boolean,
) {
    val mime: String
    val inputSurface: Surface
    private val video: MediaCodec
    private val audio: MediaCodec?
    private val audioRecord: AudioRecord?
    private val muxer: MediaMuxer
    private val uri: Uri
    private val pfd: ParcelFileDescriptor

    private val lock = Object()
    private var videoTrack = -1
    private var audioTrack = -1
    private var muxerStarted = false
    private var startNs = -1L
    private val running = AtomicBoolean(true)
    private var videoThread: Thread? = null
    private var audioThread: Thread? = null
    @Volatile private var failed = false

    init {
        val (m, codecName) = pickVideoCodec(width, height)
        mime = m
        val fmt = MediaFormat.createVideoFormat(mime, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, bitrateFor(width, height, mime))
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
        }
        video = MediaCodec.createByCodecName(codecName)
        video.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        inputSurface = video.createInputSurface()

        audioRecord = if (withAudio) createAudioRecord() else null
        audio = audioRecord?.let {
            MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC).apply {
                val af = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, SAMPLE_RATE, 1).apply {
                    setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                    setInteger(MediaFormat.KEY_BIT_RATE, 128_000)
                    setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
                }
                configure(af, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            }
        }

        val (u, fd) = MediaSaver.createVideo(context)
        uri = u
        pfd = fd
        muxer = MediaMuxer(pfd.fileDescriptor, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
    }

    fun start() {
        video.start()
        videoThread = Thread({ drain(video, isVideo = true) }, "LookLabVideoEnc").apply { start() }
        if (audio != null && audioRecord != null) {
            audio.start()
            audioRecord.startRecording()
            audioThread = Thread({ audioLoop() }, "LookLabAudio").apply { start() }
        }
    }

    /** Stop and finalize. Call after the renderer has detached from [inputSurface]. Returns the saved uri or null. */
    fun stop(): Uri? {
        running.set(false)
        try {
            video.signalEndOfInputStream()
        } catch (e: Throwable) {
            Log.w(TAG, "signalEndOfInputStream", e)
        }
        audioThread?.join(3000)
        videoThread?.join(5000)
        var ok = !failed
        try {
            synchronized(lock) { if (muxerStarted) muxer.stop() else ok = false }
        } catch (e: Throwable) {
            Log.e(TAG, "muxer stop", e)
            ok = false
        }
        runCatching { muxer.release() }
        runCatching { video.stop(); video.release() }
        runCatching { audio?.stop(); audio?.release() }
        runCatching { audioRecord?.stop(); audioRecord?.release() }
        runCatching { inputSurface.release() }
        runCatching { pfd.close() }
        MediaSaver.finishVideo(context, uri, ok)
        return if (ok) uri else null
    }

    /** System.nanoTime() that maps to t = 0 in the file (first sample written). */
    val originNs: Long get() = synchronized(lock) { startNs }

    private fun relativeUs(ns: Long): Long {
        synchronized(lock) { if (startNs < 0) startNs = ns }
        return maxOf(0L, (ns - startNs) / 1000)
    }

    private fun drain(codec: MediaCodec, isVideo: Boolean) {
        val info = MediaCodec.BufferInfo()
        var lastPts = -1L
        try {
            while (true) {
                val idx = codec.dequeueOutputBuffer(info, 10_000)
                when {
                    idx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> synchronized(lock) {
                        val track = muxer.addTrack(codec.outputFormat)
                        if (isVideo) videoTrack = track else audioTrack = track
                        val needAudio = audio != null
                        if (videoTrack >= 0 && (!needAudio || audioTrack >= 0) && !muxerStarted) {
                            muxer.start()
                            muxerStarted = true
                            lock.notifyAll()
                        }
                    }
                    idx >= 0 -> {
                        val buf = codec.getOutputBuffer(idx)!!
                        val config = info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
                        if (!config && info.size > 0) {
                            // encoder timestamps come from System.nanoTime(); rebase to 0
                            info.presentationTimeUs = relativeUs(info.presentationTimeUs * 1000)
                            if (info.presentationTimeUs <= lastPts) info.presentationTimeUs = lastPts + 1
                            lastPts = info.presentationTimeUs
                            synchronized(lock) {
                                while (!muxerStarted && running.get()) lock.wait(100)
                                if (muxerStarted) {
                                    muxer.writeSampleData(if (isVideo) videoTrack else audioTrack, buf, info)
                                }
                            }
                        }
                        codec.releaseOutputBuffer(idx, false)
                        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
                    }
                }
                if (!isVideo && !running.get() && idx == MediaCodec.INFO_TRY_AGAIN_LATER) return
            }
        } catch (e: Throwable) {
            Log.e(TAG, "drain ${if (isVideo) "video" else "audio"}", e)
            failed = true
        }
    }

    private fun audioLoop() {
        val codec = audio ?: return
        val rec = audioRecord ?: return
        val drainThread = Thread({ drain(codec, isVideo = false) }, "LookLabAudioEnc").apply { start() }
        val chunk = ByteArray(4096)
        try {
            while (running.get()) {
                val n = rec.read(chunk, 0, chunk.size)
                if (n <= 0) continue
                val ts = System.nanoTime() - n / 2 * 1_000_000_000L / SAMPLE_RATE
                val idx = codec.dequeueInputBuffer(10_000)
                if (idx >= 0) {
                    codec.getInputBuffer(idx)!!.apply { clear(); put(chunk, 0, n) }
                    codec.queueInputBuffer(idx, 0, n, ts / 1000, 0)
                }
            }
            val idx = codec.dequeueInputBuffer(50_000)
            if (idx >= 0) codec.queueInputBuffer(idx, 0, 0, System.nanoTime() / 1000, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
        } catch (e: Throwable) {
            Log.e(TAG, "audio loop", e)
        }
        drainThread.join(3000)
    }

    @SuppressLint("MissingPermission") // checked by the caller (withAudio)
    private fun createAudioRecord(): AudioRecord? = try {
        val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        AudioRecord(MediaRecorder.AudioSource.CAMCORDER, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, 16384))
            .takeIf { it.state == AudioRecord.STATE_INITIALIZED }
    } catch (e: Throwable) {
        Log.w(TAG, "no audio", e)
        null
    }

    companion object {
        private const val TAG = "LookLabRec"
        private const val SAMPLE_RATE = 48_000

        fun bitrateFor(w: Int, h: Int, mime: String): Int {
            val px = w.toLong() * h
            val base = if (px >= 3840L * 2160) 45_000_000 else if (px >= 1920L * 1080) 18_000_000 else 10_000_000
            return if (mime == MediaFormat.MIMETYPE_VIDEO_HEVC) base else (base * 1.4).toInt()
        }

        /** Prefer a hardware HEVC encoder that supports the size; else H.264. */
        fun pickVideoCodec(w: Int, h: Int): Pair<String, String> {
            val codecs = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.filter { it.isEncoder }
            for (mime in listOf(MediaFormat.MIMETYPE_VIDEO_HEVC, MediaFormat.MIMETYPE_VIDEO_AVC)) {
                val candidates = codecs.filter { c -> c.supportedTypes.any { it.equals(mime, true) } }
                    .sortedBy { if (it.isHardwareAccelerated) 0 else 1 }
                for (c in candidates) {
                    val caps = c.getCapabilitiesForType(mime)
                    if (caps.videoCapabilities?.isSizeSupported(w, h) == true &&
                        caps.colorFormats.contains(MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                    ) return mime to c.name
                }
            }
            error("No video encoder supports ${w}x$h")
        }
    }
}
