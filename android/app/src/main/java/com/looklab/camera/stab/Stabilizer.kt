package com.looklab.camera.stab

import java.nio.ByteBuffer
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Kotlin port of src/stabilizer.ts (same algorithm, same constants):
 * pyramidal block matching with a uniqueness test, rigid fit with outlier
 * rejection, Gaussian trajectory smoothing, auto-zoom and per-frame clamping.
 *
 * Conventions: pixels of the recorded frame, y pointing down. A correction
 * (dx, dy, da) moves frame content by R(da)·p + d about the centre.
 */
enum class StabMode(val label: String, val sigma: Double, val maxZoom: Double) {
    OFF("Off", 0.0, 1.0),
    LIGHT("Light", 0.25, 1.08),
    MEDIUM("Medium", 0.6, 1.12),
    STRONG("Strong", 1.4, 1.18),
    TRIPOD("Tripod", 0.0, 1.25),
}

class MotionTrack(val w: Int, val h: Int, val t: DoubleArray, val x: DoubleArray, val y: DoubleArray, val a: DoubleArray)

class StabPlan(val zoom: Double, val t: DoubleArray, val dx: FloatArray, val dy: FloatArray, val da: FloatArray)

/* ------------------------------------------------------------------ */
/* Motion estimation                                                    */
/* ------------------------------------------------------------------ */

private class Gray(val w: Int, val h: Int, val d: FloatArray)

private class Vec(val px: Float, val py: Float, val vx: Float, val vy: Float)

private class Rigid(val tx: Double, val ty: Double, var a: Double)

private fun half(g: Gray): Gray {
    val w = g.w shr 1
    val h = g.h shr 1
    val d = FloatArray(w * h)
    for (y in 0 until h) for (x in 0 until w) {
        val i = 2 * y * g.w + 2 * x
        d[y * w + x] = (g.d[i] + g.d[i + 1] + g.d[i + g.w] + g.d[i + g.w + 1]) * 0.25f
    }
    return Gray(w, h, d)
}

private fun sad(a: Gray, b: Gray, x0: Int, y0: Int, bs: Int, dx: Int, dy: Int): Float {
    var s = 0f
    for (y in 0 until bs) {
        val ra = (y0 + y) * a.w + x0
        val rb = (y0 + y + dy) * b.w + x0 + dx
        for (x in 0 until bs) s += abs(a.d[ra + x] - b.d[rb + x])
    }
    return s
}

private fun blockStd(g: Gray, x0: Int, y0: Int, bs: Int): Float {
    var s = 0f
    var s2 = 0f
    for (y in 0 until bs) for (x in 0 until bs) {
        val v = g.d[(y0 + y) * g.w + x0 + x]
        s += v
        s2 += v * v
    }
    val n = (bs * bs).toFloat()
    return sqrt(max(0f, s2 / n - (s / n) * (s / n)))
}

private fun matchLevel(a: Gray, b: Gray, bs: Int, step: Int, r: Int, pdx: Double, pdy: Double, subpixel: Boolean): List<Vec> {
    val out = ArrayList<Vec>()
    val m = r + ceil(max(abs(pdx), abs(pdy))).toInt() + 2
    val dSize = 2 * r + 1
    val surf = FloatArray(dSize * dSize)
    var y0 = m
    while (y0 + bs + m <= a.h) {
        var x0 = m
        while (x0 + bs + m <= a.w) {
            if (blockStd(a, x0, y0, bs) >= 4f) {
                val cx = round(pdx).toInt()
                val cy = round(pdy).toInt()
                var best = Float.MAX_VALUE
                var bi = 0
                for (dy in -r..r) for (dx in -r..r) {
                    val i = (dy + r) * dSize + dx + r
                    surf[i] = sad(a, b, x0, y0, bs, cx + dx, cy + dy)
                    if (surf[i] < best) {
                        best = surf[i]
                        bi = i
                    }
                }
                val bdx = bi % dSize - r
                val bdy = bi / dSize - r
                var second = Float.MAX_VALUE
                for (i in surf.indices) {
                    if (abs(i % dSize - r - bdx) <= 1 && abs(i / dSize - r - bdy) <= 1) continue
                    if (surf[i] < second) second = surf[i]
                }
                val unique = second == Float.MAX_VALUE || best <= second * 0.8f
                val onBorder = abs(bdx) == r || abs(bdy) == r
                if (unique && !onBorder) {
                    val bx = cx + bdx
                    val by = cy + bdy
                    var fx = bx.toFloat()
                    var fy = by.toFloat()
                    if (subpixel) {
                        fun para(l: Float, c: Float, rr: Float): Float {
                            val den = l - 2 * c + rr
                            return if (den > 1e-6f) (0.5f * (l - rr) / den).coerceIn(-0.5f, 0.5f) else 0f
                        }
                        fun inb(dx: Int, dy: Int) = x0 + dx >= 0 && y0 + dy >= 0 && x0 + dx + bs <= b.w && y0 + dy + bs <= b.h
                        if (inb(bx - 1, by) && inb(bx + 1, by)) fx += para(sad(a, b, x0, y0, bs, bx - 1, by), best, sad(a, b, x0, y0, bs, bx + 1, by))
                        if (inb(bx, by - 1) && inb(bx, by + 1)) fy += para(sad(a, b, x0, y0, bs, bx, by - 1), best, sad(a, b, x0, y0, bs, bx, by + 1))
                    }
                    out += Vec(x0 + bs / 2f, y0 + bs / 2f, fx, fy)
                }
            }
            x0 += step
        }
        y0 += step
    }
    return out
}

private fun median(v: List<Float>): Double = if (v.isEmpty()) 0.0 else v.sorted()[v.size shr 1].toDouble()

private fun fitRigid(vs: List<Vec>, cx: Float, cy: Float): Rigid? {
    var pts = vs
    var res = Rigid(0.0, 0.0, 0.0)
    var iter = 0
    while (iter < 3 && pts.size >= 3) {
        var pcx = 0.0; var pcy = 0.0; var qcx = 0.0; var qcy = 0.0
        for (v in pts) {
            pcx += v.px - cx; pcy += v.py - cy
            qcx += v.px - cx + v.vx; qcy += v.py - cy + v.vy
        }
        val n = pts.size
        pcx /= n; pcy /= n; qcx /= n; qcy /= n
        var sxx = 0.0
        var sxy = 0.0
        for (v in pts) {
            val px = v.px - cx - pcx
            val py = v.py - cy - pcy
            val qx = v.px - cx + v.vx - qcx
            val qy = v.py - cy + v.vy - qcy
            sxx += px * qx + py * qy
            sxy += px * qy - py * qx
        }
        val a = atan2(sxy, sxx)
        val c = cos(a)
        val s = sin(a)
        res = Rigid(qcx - (c * pcx - s * pcy), qcy - (s * pcx + c * pcy), a)
        val err = pts.map { v ->
            val px = v.px - cx
            val py = v.py - cy
            hypot(c * px - s * py + res.tx - (px + v.vx), s * px + c * py + res.ty - (py + v.vy)).toFloat()
        }
        val thr = max(0.6, median(err) * 2.5)
        val keep = pts.filterIndexed { i, _ -> err[i] <= thr }
        if (keep.size == pts.size) break
        pts = keep
        iter++
    }
    return if (pts.size < 3) null else res
}

private fun estimate(prev: Array<Gray>, cur: Array<Gray>): Rigid? {
    val v2 = matchLevel(prev[2], cur[2], 8, 6, 8, 0.0, 0.0, false)
    if (v2.size < 3) return null
    var gx = median(v2.map { it.vx })
    var gy = median(v2.map { it.vy })
    val v1 = matchLevel(prev[1], cur[1], 10, 10, 4, gx * 2, gy * 2, false)
    if (v1.size >= 3) {
        gx = median(v1.map { it.vx })
        gy = median(v1.map { it.vy })
    } else {
        gx *= 2; gy *= 2
    }
    val v0 = matchLevel(prev[0], cur[0], 16, 18, 4, gx * 2, gy * 2, true)
    val fallback = Rigid(gx * 2, gy * 2, 0.0)
    if (v0.size < 6) return fallback
    val r = fitRigid(v0, prev[0].w / 2f, prev[0].h / 2f) ?: return fallback
    r.a = r.a.coerceIn(-0.035, 0.035)
    return r
}

/* ------------------------------------------------------------------ */
/* Live tracker (fed during recording)                                  */
/* ------------------------------------------------------------------ */

/**
 * Receives small RGBA frames (rows bottom-up, straight from glReadPixels)
 * during recording and accumulates the camera trajectory on a worker thread.
 */
class MotionTracker(private val frameW: Int, private val frameH: Int, val analysisW: Int, val analysisH: Int) {
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "LookLabMotion") }
    private var prev: Array<Gray>? = null
    private var X = 0.0
    private var Y = 0.0
    private var A = 0.0
    private val ts = ArrayList<Long>()
    private val xs = ArrayList<Double>()
    private val ys = ArrayList<Double>()
    private val ascum = ArrayList<Double>()
    private val pending = java.util.concurrent.atomic.AtomicInteger(0)

    /** [rgba] is copied; safe to reuse after return. Frames are dropped if the worker falls behind. */
    fun push(timestampNs: Long, rgba: ByteBuffer, mirrored: Boolean = false) {
        if (pending.get() > 6) return
        val n = analysisW * analysisH
        // caller thread (GL): one bulk copy only; conversion happens on the worker
        val bytes = ByteArray(n * 4)
        rgba.rewind()
        rgba.get(bytes)
        pending.incrementAndGet()
        worker.execute {
            try {
                val gray = FloatArray(n)
                // flip rows: GL rows are bottom-up
                for (y in 0 until analysisH) {
                    val src = (analysisH - 1 - y) * analysisW * 4
                    val dst = y * analysisW
                    for (x in 0 until analysisW) {
                        val i = src + x * 4
                        gray[dst + x] = 0.299f * (bytes[i].toInt() and 0xff) + 0.587f * (bytes[i + 1].toInt() and 0xff) + 0.114f * (bytes[i + 2].toInt() and 0xff)
                    }
                }
                val l0 = Gray(analysisW, analysisH, gray)
                val l1 = half(l0)
                val cur = arrayOf(l0, l1, half(l1))
                val p = prev
                if (p != null) {
                    estimate(p, cur)?.let {
                        val k = frameW.toDouble() / analysisW
                        // analysis frames may be mirrored relative to the recording
                        X += (if (mirrored) -it.tx else it.tx) * k
                        Y += it.ty * k
                        A += if (mirrored) -it.a else it.a
                    }
                }
                prev = cur
                synchronized(this) {
                    if (ts.isEmpty() || timestampNs > ts.last()) {
                        ts += timestampNs; xs += X; ys += Y; ascum += A
                    }
                }
            } finally {
                pending.decrementAndGet()
            }
        }
    }

    /** Wait for queued frames, then return the trajectory with times relative to [originNs] (seconds). */
    fun finish(originNs: Long): MotionTrack {
        worker.shutdown()
        worker.awaitTermination(5, java.util.concurrent.TimeUnit.SECONDS)
        synchronized(this) {
            return MotionTrack(
                frameW, frameH,
                DoubleArray(ts.size) { (ts[it] - originNs) / 1e9 },
                xs.toDoubleArray(), ys.toDoubleArray(), ascum.toDoubleArray(),
            )
        }
    }
}

/* ------------------------------------------------------------------ */
/* Planning                                                             */
/* ------------------------------------------------------------------ */

object StabPlanner {
    private fun smooth(t: DoubleArray, v: DoubleArray, sigma: Double): DoubleArray {
        val out = DoubleArray(v.size)
        var lo = 0
        for (i in v.indices) {
            while (t[i] - t[lo] > 3 * sigma) lo++
            var s = 0.0
            var ws = 0.0
            var j = lo
            while (j < v.size && t[j] - t[i] <= 3 * sigma) {
                val w = exp(-((t[j] - t[i]) * (t[j] - t[i])) / (2 * sigma * sigma))
                s += w * v[j]
                ws += w
                j++
            }
            out[i] = s / ws
        }
        return out
    }

    private fun fits(w: Int, h: Int, z: Double, dx: Double, dy: Double, da: Double): Boolean {
        val c = cos(-da)
        val s = sin(-da)
        for (qx in doubleArrayOf(-w / 2.0, w / 2.0)) for (qy in doubleArrayOf(-h / 2.0, h / 2.0)) {
            val ux = qx / z - dx
            val uy = qy / z - dy
            val sx = c * ux - s * uy
            val sy = s * ux + c * uy
            if (abs(sx) > w / 2.0 + 0.01 || abs(sy) > h / 2.0 + 0.01) return false
        }
        return true
    }

    fun plan(track: MotionTrack, mode: StabMode): StabPlan {
        val n = track.t.size
        val (sx, sy, sa) = if (mode == StabMode.TRIPOD) {
            Triple(DoubleArray(n) { track.x.average() }, DoubleArray(n) { track.y.average() }, DoubleArray(n) { track.a.average() })
        } else {
            Triple(smooth(track.t, track.x, mode.sigma), smooth(track.t, track.y, mode.sigma), smooth(track.t, track.a, mode.sigma))
        }
        val dx = FloatArray(n) { (sx[it] - track.x[it]).toFloat() }
        val dy = FloatArray(n) { (sy[it] - track.y[it]).toFloat() }
        val da = FloatArray(n) { (sa[it] - track.a[it]).toFloat() }
        val w = track.w
        val h = track.h

        val need = DoubleArray(n) { i ->
            if (fits(w, h, 1.0, dx[i].toDouble(), dy[i].toDouble(), da[i].toDouble())) 1.0 else {
                var lo = 1.0
                var hi = 3.0
                repeat(20) {
                    val m = (lo + hi) / 2
                    if (fits(w, h, m, dx[i].toDouble(), dy[i].toDouble(), da[i].toDouble())) hi = m else lo = m
                }
                hi
            }
        }.sorted()
        val zoom = if (n == 0) 1.0 else min(mode.maxZoom, need[floor((n - 1) * 0.95).toInt()] * 1.01)

        for (i in 0 until n) {
            if (fits(w, h, zoom, dx[i].toDouble(), dy[i].toDouble(), da[i].toDouble())) continue
            var lo = 0.0
            var hi = 1.0
            repeat(16) {
                val m = (lo + hi) / 2
                if (fits(w, h, zoom, dx[i] * m, dy[i] * m, da[i] * m)) lo = m else hi = m
            }
            dx[i] = (dx[i] * lo).toFloat()
            dy[i] = (dy[i] * lo).toFloat()
            da[i] = (da[i] * lo).toFloat()
        }
        return StabPlan(zoom, track.t, dx, dy, da)
    }

    /** Correction for the frame shown at [time] seconds (step lookup, interpolate across gaps). */
    fun correctionAt(plan: StabPlan, time: Double): Triple<Float, Float, Float> {
        val t = plan.t
        val n = t.size
        if (n == 0) return Triple(0f, 0f, 0f)
        val q = time + 1e-3
        fun at(i: Int) = Triple(plan.dx[i], plan.dy[i], plan.da[i])
        if (q <= t[0]) return at(0)
        if (q >= t[n - 1]) return at(n - 1)
        var lo = 0
        var hi = n - 1
        while (hi - lo > 1) {
            val m = (lo + hi) shr 1
            if (t[m] <= q) lo = m else hi = m
        }
        val gap = t[hi] - t[lo]
        if (gap < 0.05) return at(lo)
        val f = ((q - t[lo]) / gap).toFloat()
        return Triple(
            plan.dx[lo] + (plan.dx[hi] - plan.dx[lo]) * f,
            plan.dy[lo] + (plan.dy[hi] - plan.dy[lo]) * f,
            plan.da[lo] + (plan.da[hi] - plan.da[lo]) * f,
        )
    }
}
