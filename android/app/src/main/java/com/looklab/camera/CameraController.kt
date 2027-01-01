package com.looklab.camera

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Matrix
import android.util.Log
import android.hardware.camera2.CameraCharacteristics
import android.util.Range
import androidx.annotation.OptIn
import androidx.camera.camera2.interop.Camera2CameraInfo
import androidx.camera.camera2.interop.ExperimentalCamera2Interop
import kotlin.math.abs
import kotlin.math.hypot
import android.util.Size
import android.view.Display
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.DisplayOrientedMeteringPointFactory
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.looklab.camera.gl.CameraRenderer
import java.util.concurrent.Executors
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.suspendCoroutine

enum class CaptureMode { PHOTO, VIDEO }

/** A lens choice: a separate physical camera ([digital] = false) or digital zoom on one. */
data class LensOption(val label: String, val cameraId: String?, val zoom: Float, val digital: Boolean = false)

/** Binds CameraX use cases; frames go to [CameraRenderer], stills via ImageCapture. */
class CameraController(private val context: Context, private val owner: LifecycleOwner, private val renderer: CameraRenderer) {
    private var provider: ProcessCameraProvider? = null
    private var camera: Camera? = null
    private var imageCapture: ImageCapture? = null
    private val captureExecutor = Executors.newSingleThreadExecutor()

    var stabilizationSupported = false
        private set

    private suspend fun provider(): ProcessCameraProvider = provider ?: suspendCoroutine { cont ->
        val f = ProcessCameraProvider.getInstance(context)
        f.addListener({
            try {
                cont.resume(f.get().also { provider = it })
            } catch (e: Throwable) {
                cont.resumeWithException(e)
            }
        }, ContextCompat.getMainExecutor(context))
    }

    /**
     * Lenses this app may use for [lensFacing], labelled like the stock camera
     * (0.6x / 1x / 2x). Built from each visible camera's 35 mm-equivalent focal
     * length; tiny 2 MP macro/depth sensors are skipped. "2x" is digital zoom on
     * the main camera.
     */
    @OptIn(ExperimentalCamera2Interop::class)
    suspend fun lensOptions(lensFacing: Int): List<LensOption> {
        val p = provider()
        val main = runCatching { Camera2CameraInfo.from(p.getCameraInfo(CameraSelector.Builder().requireLensFacing(lensFacing).build())).cameraId }.getOrNull()
        class Cam(val id: String, val equiv: Float, val px: Int)
        val cams = p.availableCameraInfos.filter { it.lensFacing == lensFacing }.mapNotNull { info ->
            val c2 = Camera2CameraInfo.from(info)
            val fl = c2.getCameraCharacteristic(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)?.firstOrNull() ?: return@mapNotNull null
            val size = c2.getCameraCharacteristic(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE) ?: return@mapNotNull null
            val arr = c2.getCameraCharacteristic(CameraCharacteristics.SENSOR_INFO_PIXEL_ARRAY_SIZE)
            Cam(c2.cameraId, fl * 43.27f / hypot(size.width, size.height), (arr?.width ?: 0) * (arr?.height ?: 0))
        }
        Log.d("LookLab", "visible cameras facing=$lensFacing: " + cams.joinToString { "${it.id}(${"%.0f".format(it.equiv)}mm, ${it.px / 1_000_000}MP)" } + " main=$main")
        val mainCam = cams.firstOrNull { it.id == main } ?: cams.maxByOrNull { it.px } ?: return listOf(LensOption("1x", null, 1f))
        val out = ArrayList<LensOption>()
        for (c in cams.filter { it.px >= 3_000_000 && it.id != mainCam.id }.sortedBy { it.equiv }) {
            val ratio = c.equiv / mainCam.equiv
            if (abs(ratio - 1f) < 0.08f || out.any { abs(it.zoom - ratio) < 0.08f }) continue
            out += LensOption(label(ratio), c.id, ratio)
        }
        // logical multi-camera that exposes ultra-wide through zoom < 1
        val minZoom = runCatching { p.getCameraInfo(CameraSelector.Builder().requireLensFacing(lensFacing).build()).zoomState.value?.minZoomRatio }.getOrNull() ?: 1f
        if (minZoom < 0.95f && out.none { it.zoom < 1f }) out += LensOption(label(minZoom), mainCam.id, minZoom, digital = true)
        out += LensOption("1x", mainCam.id, 1f)
        if (lensFacing == CameraSelector.LENS_FACING_BACK) out += LensOption("2x", mainCam.id, 2f, digital = true)
        return out.sortedBy { it.zoom }
    }

    /** 0.56 -> "0.6x", 2.0 -> "2x" */
    private fun label(r: Float): String = if (r < 1f) String.format(java.util.Locale.US, "%.1fx", r) else String.format(java.util.Locale.US, "%.0fx", r)

    suspend fun bind(mode: CaptureMode, lensFacing: Int, stabilize: Boolean, flashMode: Int, lens: LensOption? = null) {
        val p = provider()
        val selector = CameraSelector.Builder().requireLensFacing(lensFacing).apply {
            val id = lens?.cameraId
            if (id != null) addCameraFilter { infos -> infos.filter { cameraIdOf(it) == id }.ifEmpty { infos } }
        }.build()
        if (!p.hasCamera(selector)) error("This camera is not available")

        val photo = mode == CaptureMode.PHOTO
        val previewSelector = ResolutionSelector.Builder()
            .setAspectRatioStrategy(if (photo) AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY else AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
            .setResolutionStrategy(
                ResolutionStrategy(
                    if (photo) Size(1440, 1080) else Size(1920, 1080),
                    ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER,
                ),
            )
            .build()
        val info = p.getCameraInfo(selector)
        stabilizationSupported = Preview.getPreviewCapabilities(info).isStabilizationSupported
        val preview = Preview.Builder()
            .setResolutionSelector(previewSelector)
            // keep 30 fps indoors (AE would otherwise stretch exposure down to ~15 fps); NR handles the extra noise
            .setTargetFrameRate(Range(30, 30))
            .apply { if (stabilize && stabilizationSupported) setPreviewStabilizationEnabled(true) }
            .build()
        preview.setSurfaceProvider { request -> renderer.onSurfaceRequested(request) }

        val useCases = mutableListOf<androidx.camera.core.UseCase>(preview)
        imageCapture = if (photo) {
            ImageCapture.Builder()
                .setCaptureMode(ImageCapture.CAPTURE_MODE_MAXIMIZE_QUALITY)
                .setFlashMode(flashMode)
                .setResolutionSelector(
                    ResolutionSelector.Builder()
                        .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
                        // ~12 MP keeps full-res GPU processing within memory on most phones
                        .setResolutionStrategy(ResolutionStrategy(Size(4032, 3024), ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER))
                        .build(),
                )
                .build()
                .also { useCases += it }
        } else null

        p.unbindAll()
        camera = p.bindToLifecycle(owner, selector, *useCases.toTypedArray())
        // digital zoom (2x, or < 1x on logical cameras); separate lenses start at 1.0
        camera?.cameraControl?.setZoomRatio(if (lens?.digital == true) lens.zoom else 1f)
    }

    @OptIn(ExperimentalCamera2Interop::class)
    private fun cameraIdOf(info: androidx.camera.core.CameraInfo) = runCatching { Camera2CameraInfo.from(info).cameraId }.getOrNull()

    fun setFlash(mode: Int) {
        imageCapture?.flashMode = mode
    }

    /** Capture a still and return it upright (EXIF/sensor rotation applied). */
    suspend fun takePhoto(): Bitmap = suspendCoroutine { cont ->
        val ic = imageCapture ?: return@suspendCoroutine cont.resumeWithException(IllegalStateException("Photo mode is not ready"))
        ic.takePicture(captureExecutor, object : ImageCapture.OnImageCapturedCallback() {
            override fun onCaptureSuccess(image: ImageProxy) {
                try {
                    val bmp = image.toBitmap()
                    val rot = image.imageInfo.rotationDegrees
                    val upright = if (rot != 0) {
                        Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, Matrix().apply { postRotate(rot.toFloat()) }, true)
                            .also { if (it !== bmp) bmp.recycle() }
                    } else bmp
                    cont.resume(upright)
                } catch (e: Throwable) {
                    cont.resumeWithException(e)
                } finally {
                    image.close()
                }
            }

            override fun onError(exception: ImageCaptureException) = cont.resumeWithException(exception)
        })
    }

    fun focusAt(display: Display, viewW: Int, viewH: Int, x: Float, y: Float) {
        val cam = camera ?: return
        try {
            val factory = DisplayOrientedMeteringPointFactory(display, cam.cameraInfo, viewW.toFloat(), viewH.toFloat())
            cam.cameraControl.startFocusAndMetering(FocusMeteringAction.Builder(factory.createPoint(x, y)).build())
        } catch (e: Throwable) {
            Log.w("LookLab", "focus", e)
        }
    }

    fun setZoom(ratio: Float) {
        camera?.cameraControl?.setZoomRatio(ratio)
    }

    fun zoomBy(factor: Float) {
        val cam = camera ?: return
        val z = cam.cameraInfo.zoomState.value ?: return
        cam.cameraControl.setZoomRatio((z.zoomRatio * factor).coerceIn(z.minZoomRatio, z.maxZoomRatio))
    }

    fun shutdown() {
        provider?.unbindAll()
        captureExecutor.shutdown()
    }
}
