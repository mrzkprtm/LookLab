package com.looklab.camera.ui

import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.widget.Toast
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.Icon
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import com.looklab.camera.CameraController
import com.looklab.camera.CaptureMode
import com.looklab.camera.LensOption
import com.looklab.camera.LookLibrary
import com.looklab.camera.capture.MediaSaver
import com.looklab.camera.capture.VideoRecorder
import com.looklab.camera.gl.CameraRenderer
import com.looklab.camera.stab.MotionTracker
import com.looklab.camera.stab.StabMode
import com.looklab.camera.stab.StabPlanner
import com.looklab.camera.stab.StabilizeJob
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

val Amber = Color(0xFFFFB547)
private val Panel = Color(0xCC111114)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CameraScreen(library: LookLibrary, audioAllowed: Boolean) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()

    val renderer = remember { CameraRenderer(context.assets) }
    val controller = remember { CameraController(context, lifecycle, renderer) }
    DisposableEffect(Unit) {
        onDispose {
            controller.shutdown()
            renderer.release()
        }
    }

    var mode by remember { mutableStateOf(CaptureMode.PHOTO) }
    var lens by remember { mutableIntStateOf(CameraSelector.LENS_FACING_BACK) }
    var lensOptions by remember { mutableStateOf<List<LensOption>>(emptyList()) }
    var lensSel by remember { mutableStateOf<LensOption?>(null) }
    var switching by remember { mutableStateOf(true) }
    var presetId by remember { mutableStateOf<String?>("iphone-standard") }
    var params by remember { mutableStateOf(library.withDefaults(library.preset("iphone-standard")?.params ?: emptyMap())) }
    var strength by remember { mutableFloatStateOf(1f) }
    var heic by remember { mutableStateOf(true) }
    var flash by remember { mutableIntStateOf(ImageCapture.FLASH_MODE_OFF) }
    var stabMode by remember { mutableStateOf(StabMode.MEDIUM) }
    var tracker by remember { mutableStateOf<MotionTracker?>(null) }
    var stabProgress by remember { mutableStateOf<Float?>(null) }
    var frameAspect by remember { mutableFloatStateOf(3f / 4f) }
    var busy by remember { mutableStateOf(false) }
    var flashAnim by remember { mutableStateOf(false) }
    var recorder by remember { mutableStateOf<VideoRecorder?>(null) }
    var recStart by remember { mutableLongStateOf(0L) }
    var recSeconds by remember { mutableIntStateOf(0) }
    var lastThumb by remember { mutableStateOf<Bitmap?>(null) }
    var lastUri by remember { mutableStateOf<Uri?>(null) }
    var showAdjust by remember { mutableStateOf(false) }

    fun toast(msg: String) = Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()

    renderer.onFrameSize = { s -> frameAspect = s.width.toFloat() / s.height }
    renderer.onStreamReady = { switching = false }
    SideEffect {
        renderer.params = library.applyStrength(params, strength)
        renderer.mirrorPreview = lens == CameraSelector.LENS_FACING_FRONT
    }

    // lenses available on this phone for the current side (0.6x / 1x / 2x ...)
    LaunchedEffect(lens) {
        val opts = runCatching { controller.lensOptions(lens) }.getOrDefault(emptyList()).ifEmpty { listOf(LensOption("1x", null, 1f)) }
        lensOptions = opts
        lensSel = opts.firstOrNull { it.label == "1x" } ?: opts.firstOrNull()
    }
    // rebind only when the physical camera changes; digital zoom just sets the ratio
    val boundCamera = lensSel?.cameraId
    LaunchedEffect(mode, lens, boundCamera, lensOptions) {
        if (lensOptions.isEmpty()) return@LaunchedEffect
        switching = true
        try {
            // software stabilization (post-recording) replaces the vendor preview EIS
            controller.bind(mode, lens, false, flash, lensSel)
        } catch (e: Throwable) {
            switching = false
            toast("Could not open the camera: ${e.message}")
        }
    }
    LaunchedEffect(lensSel) { lensSel?.let { if (it.digital || it.zoom == 1f) controller.setZoom(if (it.digital) it.zoom else 1f) } }
    LaunchedEffect(flash) { controller.setFlash(flash) }
    LaunchedEffect(recorder) {
        while (recorder != null) {
            recSeconds = ((System.currentTimeMillis() - recStart) / 1000).toInt()
            delay(250)
        }
    }

    fun shoot() {
        if (busy) return
        busy = true
        flashAnim = true
        scope.launch {
            try {
                val effective = library.applyStrength(params, strength)
                val (fmt, uri, thumb) = withContext(Dispatchers.Default) {
                    val shot = controller.takePhoto()
                    val graded = renderer.renderStill(shot, effective)
                    shot.recycle()
                    val (fmt, uri) = MediaSaver.savePhoto(context, graded, heic)
                    val th = Bitmap.createScaledBitmap(graded, 160, (160f * graded.height / graded.width).roundToInt(), true)
                    graded.recycle()
                    Triple(fmt, uri, th)
                }
                lastThumb = thumb
                lastUri = uri
                toast("Saved ($fmt)")
            } catch (e: Throwable) {
                toast("Failed: ${e.message}")
            } finally {
                busy = false
            }
        }
    }

    fun toggleRecording() {
        val rec = recorder
        if (rec == null) {
            scope.launch {
                try {
                    val size = withContext(Dispatchers.Default) { renderer.currentFrameSize() }
                    val w = size.width / 2 * 2
                    val h = size.height / 2 * 2
                    val r = withContext(Dispatchers.Default) { VideoRecorder(context, w, h, withAudio = audioAllowed) }
                    r.start()
                    // long side 320 px for analysis, same as the web stabilizer
                    val tr = if (stabMode != StabMode.OFF) {
                        val s = 320f / maxOf(w, h)
                        MotionTracker(w, h, ((w * s).roundToInt() / 4) * 4, ((h * s).roundToInt() / 4) * 4)
                    } else null
                    tracker = tr
                    renderer.attachEncoder(r.inputSurface, w, h, tr) {}
                    recStart = System.currentTimeMillis()
                    recorder = r
                    toast("Recording ${if (r.mime.contains("hevc")) "HEVC" else "H.264"} ${w}×$h")
                } catch (e: Throwable) {
                    toast("Could not record: ${e.message}")
                }
            }
        } else {
            recorder = null
            val tr = tracker
            tracker = null
            val mode = stabMode
            scope.launch {
                renderer.detachEncoder()
                val uri = withContext(Dispatchers.IO) { rec.stop() }
                if (uri == null) {
                    toast("Could not save the recording")
                    return@launch
                }
                lastUri = uri
                lastThumb = null
                if (tr == null || mode == StabMode.OFF) {
                    toast("Video saved")
                    return@launch
                }
                // post-recording stabilization with the motion measured while recording
                stabProgress = 0f
                try {
                    val (stableUri, crop) = withContext(Dispatchers.Default) {
                        val track = tr.finish(rec.originNs)
                        if (track.t.size < 10) error("the video is too short to stabilize")
                        val plan = StabPlanner.plan(track, mode)
                        StabilizeJob(context, uri, plan) { p -> stabProgress = p }.run() to (1 - 1 / plan.zoom)
                    }
                    lastUri = stableUri
                    toast("Video stabilized (${mode.label}, crop ${(crop * 100).roundToInt()}%)")
                } catch (e: Throwable) {
                    toast("Stabilizing failed, the original video is kept: ${e.message}")
                } finally {
                    stabProgress = null
                }
            }
        }
    }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        Column(Modifier.fillMaxSize()) {
            // ---------- top bar ----------
            Row(
                Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (mode == CaptureMode.PHOTO) {
                    Pill(
                        when (flash) {
                            ImageCapture.FLASH_MODE_ON -> "⚡ On"
                            ImageCapture.FLASH_MODE_AUTO -> "⚡ Auto"
                            else -> "⚡ Off"
                        },
                    ) {
                        flash = when (flash) {
                            ImageCapture.FLASH_MODE_OFF -> ImageCapture.FLASH_MODE_AUTO
                            ImageCapture.FLASH_MODE_AUTO -> ImageCapture.FLASH_MODE_ON
                            else -> ImageCapture.FLASH_MODE_OFF
                        }
                    }
                    Pill(if (heic) "HEIC" else "JPEG", active = heic) { heic = !heic }
                } else {
                    Pill("Stabil: ${stabMode.label}", active = stabMode != StabMode.OFF) {
                        if (recorder == null && stabProgress == null) {
                            stabMode = StabMode.entries[(stabMode.ordinal + 1) % StabMode.entries.size]
                        }
                    }
                    if (recorder != null) RecTimer(recSeconds)
                }
                Pill("Adjust") { showAdjust = true }
            }

            // ---------- viewfinder ----------
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                Box(
                    // fit inside the free space (9:16 video is taller than the area between the
                    // bars; a SurfaceView isn't clipped, so overflowing would cover the top bar)
                    Modifier.aspectRatio(frameAspect, matchHeightConstraintsFirst = true).clipToBounds()
                        .pointerInput(Unit) {
                            detectTapGestures { o ->
                                view.display?.let { d -> controller.focusAt(d, size.width, size.height, o.x, o.y) }
                            }
                        }
                        .pointerInput(Unit) {
                            detectTransformGestures { _, _, zoom, _ -> if (zoom != 1f) controller.zoomBy(zoom) }
                        },
                ) {
                    AndroidView(
                        modifier = Modifier.fillMaxSize(),
                        factory = { ctx ->
                            SurfaceView(ctx).apply {
                                // render the viewfinder at <= 720 px wide; the compositor scales it up
                                addOnLayoutChangeListener { v, l, t, r, b, _, _, _, _ ->
                                    val w = r - l
                                    val h = b - t
                                    if (w > 0 && h > 0) {
                                        val s = minOf(1f, 720f / w)
                                        (v as SurfaceView).holder.setFixedSize((w * s).roundToInt() / 2 * 2, (h * s).roundToInt() / 2 * 2)
                                    }
                                }
                                holder.addCallback(object : SurfaceHolder.Callback {
                                    override fun surfaceCreated(h: SurfaceHolder) {}
                                    override fun surfaceChanged(h: SurfaceHolder, f: Int, w: Int, hgt: Int) =
                                        renderer.setDisplaySurface(h.surface, w, hgt)

                                    override fun surfaceDestroyed(h: SurfaceHolder) = renderer.setDisplaySurface(null, 0, 0)
                                })
                            }
                        },
                    )
                    val a by animateFloatAsState(if (flashAnim) 0.7f else 0f, finishedListener = { flashAnim = false }, label = "flash")
                    Box(Modifier.fillMaxSize().alpha(a).background(Color.Black))
                    // hide the camera switch: stale/rotating frames until the new stream is ready
                    val cover by animateFloatAsState(if (switching) 1f else 0f, label = "switch")
                    if (cover > 0.01f) Box(Modifier.fillMaxSize().alpha(cover).background(Color.Black))

                    if (lensOptions.size > 1) {
                        Row(
                            Modifier.align(Alignment.BottomCenter).padding(bottom = 14.dp)
                                .clip(RoundedCornerShape(50)).background(Color(0x66000000)).padding(4.dp),
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            for (o in lensOptions) {
                                val sel = o == lensSel
                                Box(
                                    Modifier.size(if (sel) 40.dp else 34.dp).clip(CircleShape)
                                        .background(if (sel) Color(0xCC1C1C1E) else Color(0x991C1C1E))
                                        .clickable(enabled = recorder == null) { lensSel = o },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        if (sel) o.label else o.label.removeSuffix("x"),
                                        color = if (sel) Amber else Color.White,
                                        fontSize = if (sel) 13.sp else 11.sp,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // ---------- presets + intensity ----------
            Column(Modifier.fillMaxWidth().background(Color.Black).padding(top = 8.dp)) {
                LazyRow(contentPadding = PaddingValues(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    item {
                        Chip("Asli", presetId == null) {
                            presetId = null
                            params = library.neutral + mapOf("temporalDenoise" to (params["temporalDenoise"] ?: 0f))
                        }
                    }
                    items(library.presets, key = { it.id }) { p ->
                        Chip(p.name, presetId == p.id) {
                            presetId = p.id
                            params = library.withDefaults(p.params) + mapOf("temporalDenoise" to (params["temporalDenoise"] ?: 0f))
                            strength = 1f
                        }
                    }
                }
                if (presetId != null) {
                    Row(Modifier.padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("Intensity", color = Color.Gray, fontSize = 12.sp, modifier = Modifier.width(64.dp))
                        Slider(
                            value = strength,
                            onValueChange = { strength = it },
                            valueRange = 0f..1.5f,
                            modifier = Modifier.weight(1f),
                            colors = SliderDefaults.colors(thumbColor = Color.White, activeTrackColor = Amber),
                        )
                        Text("${(strength * 100).roundToInt()}%", color = Color.White, fontSize = 12.sp, modifier = Modifier.width(44.dp))
                    }
                }

                // ---------- mode switch ----------
                Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.Center) {
                    for (m in CaptureMode.entries) {
                        Text(
                            if (m == CaptureMode.PHOTO) "FOTO" else "VIDEO",
                            color = if (m == mode) Amber else Color.Gray,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 13.sp,
                            modifier = Modifier.clickable(enabled = recorder == null) { mode = m }.padding(horizontal = 16.dp, vertical = 8.dp),
                        )
                    }
                }

                // ---------- shutter row ----------
                Row(
                    Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 32.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        Modifier.size(52.dp).clip(RoundedCornerShape(10.dp)).background(Color(0xFF222226))
                            .clickable(enabled = lastUri != null) {
                                lastUri?.let { u ->
                                    context.startActivity(Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                                }
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        val thumb = lastThumb
                        if (thumb != null) {
                            Image(thumb.asImageBitmap(), null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                        } else if (lastUri != null) {
                            Text("▶", color = Color.White)
                        }
                    }
                    Shutter(mode, recording = recorder != null, busy = busy) {
                        if (mode == CaptureMode.PHOTO) shoot() else toggleRecording()
                    }
                    Box(
                        Modifier.size(52.dp).clip(CircleShape).background(Color(0xFF222226))
                            .clickable(enabled = recorder == null) {
                                lens = if (lens == CameraSelector.LENS_FACING_BACK) CameraSelector.LENS_FACING_FRONT else CameraSelector.LENS_FACING_BACK
                            },
                        contentAlignment = Alignment.Center,
                    ) { Icon(Icons.Filled.Refresh, contentDescription = "Switch camera", tint = Color.White, modifier = Modifier.size(26.dp)) }
                }
            }
        }

        stabProgress?.let { p ->
            Box(Modifier.fillMaxSize().background(Color(0xB3000000)).pointerInput(Unit) { detectTapGestures { } }, contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("Stabilizing video… ${(p * 100).roundToInt()}%", color = Color.White, fontWeight = FontWeight.SemiBold)
                    Box(Modifier.padding(top = 12.dp).width(220.dp).height(4.dp).clip(RoundedCornerShape(2.dp)).background(Color(0xFF333338))) {
                        Box(Modifier.fillMaxSize(p.coerceIn(0f, 1f)).background(Amber))
                    }
                    Text("The original video is safe in your gallery", color = Color.Gray, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
                }
            }
        }

        if (showAdjust) {
            ModalBottomSheet(
                onDismissRequest = { showAdjust = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false),
                containerColor = Color(0xFF111114),
                scrimColor = Color.Transparent,
            ) {
                AdjustSheet(library, params, mode, onChange = { k, v -> params = params + (k to v) }, onReset = {
                    params = library.neutral
                    presetId = null
                })
            }
        }
    }
}

@Composable
private fun AdjustSheet(
    library: LookLibrary,
    params: Map<String, Float>,
    mode: CaptureMode,
    onChange: (String, Float) -> Unit,
    onReset: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().height(420.dp).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("Adjust", color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
            TextButton(onClick = onReset) { Text("Reset", color = Amber) }
        }
        for (g in library.groups) {
            Text(g.title.uppercase(), color = Color.Gray, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 14.dp, bottom = 2.dp))
            for (s in g.params) {
                if (s.videoOnly && mode != CaptureMode.VIDEO) continue
                if (s.key == "lutStrength" || s.key == "deblock") continue // no LUT / compression on live camera
                val v = params[s.key] ?: 0f
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(s.label, color = Color.White, fontSize = 13.sp, modifier = Modifier.width(130.dp))
                    Slider(
                        value = v,
                        onValueChange = { onChange(s.key, it) },
                        valueRange = s.min..s.max,
                        modifier = Modifier.weight(1f),
                        colors = SliderDefaults.colors(thumbColor = Color.White, activeTrackColor = Amber),
                    )
                    Text(
                        if (s.hue) "${v.roundToInt()}°" else "${(v * 100).roundToInt()}",
                        color = Color.Gray,
                        fontSize = 12.sp,
                        modifier = Modifier.width(40.dp).padding(start = 6.dp),
                    )
                }
            }
        }
        Spacer(Modifier.height(32.dp))
    }
}

/** iPhone-style recording timer: red pill, blinking dot, hh:mm:ss once past an hour. */
@Composable
private fun RecTimer(seconds: Int) {
    val blink = rememberInfiniteTransition(label = "rec")
    val dot by blink.animateFloat(1f, 0.15f, infiniteRepeatable(tween(600), RepeatMode.Reverse), label = "dot")
    val h = seconds / 3600
    val m = seconds / 60 % 60
    val s = seconds % 60
    Row(
        Modifier.clip(RoundedCornerShape(8.dp)).background(Color(0xFFD92D20)).padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(7.dp).alpha(dot).clip(CircleShape).background(Color.White))
        Text(
            if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%02d:%02d".format(m, s),
            color = Color.White,
            fontSize = 15.sp,
            fontWeight = FontWeight.SemiBold,
            fontFamily = FontFamily.Monospace,
            modifier = Modifier.padding(start = 6.dp),
        )
    }
}

@Composable
private fun Shutter(mode: CaptureMode, recording: Boolean, busy: Boolean, onClick: () -> Unit) {
    val inner by animateFloatAsState(if (recording) 0.45f else if (busy) 0.75f else 0.86f, label = "shutter")
    Box(
        Modifier.size(76.dp).border(4.dp, Color.White, CircleShape).padding(6.dp).clickable(enabled = !busy, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.fillMaxSize(inner)
                .clip(if (recording) RoundedCornerShape(8.dp) else CircleShape)
                .background(if (mode == CaptureMode.VIDEO) Color(0xFFE5484D) else Color.White),
        )
    }
}

@Composable
private fun Pill(text: String, active: Boolean = false, onClick: () -> Unit) {
    Text(
        text,
        color = if (active) Color.Black else Color.White,
        fontSize = 12.sp,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.clip(RoundedCornerShape(50)).background(if (active) Amber else Panel).clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 6.dp),
    )
}

@Composable
private fun Chip(text: String, selected: Boolean, onClick: () -> Unit) {
    Text(
        text,
        color = if (selected) Color.Black else Color.White,
        fontSize = 13.sp,
        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
        modifier = Modifier.clip(RoundedCornerShape(50)).background(if (selected) Amber else Color(0xFF222226))
            .clickable(onClick = onClick).padding(horizontal = 14.dp, vertical = 8.dp),
    )
}
