package com.looklab.camera.capture

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.util.Log
import androidx.heifwriter.HeifWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Saves results into the gallery (DCIM/LookLab) via MediaStore. */
object MediaSaver {
    private const val TAG = "LookLabSave"
    private const val DIR = "DCIM/LookLab"

    private fun stamp() = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())

    /** Returns the saved format ("HEIC" or "JPEG") and its uri. */
    fun savePhoto(context: Context, bitmap: Bitmap, preferHeic: Boolean): Pair<String, Uri> {
        if (preferHeic) {
            try {
                return "HEIC" to saveHeic(context, bitmap)
            } catch (e: Throwable) {
                Log.w(TAG, "HEIC encode failed, falling back to JPEG", e)
            }
        }
        return "JPEG" to saveJpeg(context, bitmap)
    }

    private fun insert(context: Context, collection: Uri, name: String, mime: String): Uri {
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, DIR)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        return context.contentResolver.insert(collection, values) ?: error("MediaStore insert failed")
    }

    private fun publish(context: Context, uri: Uri) {
        context.contentResolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
    }

    private fun saveHeic(context: Context, bitmap: Bitmap): Uri {
        val uri = insert(context, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "LookLab_${stamp()}.heic", "image/heic")
        try {
            context.contentResolver.openFileDescriptor(uri, "rw")!!.use { pfd: ParcelFileDescriptor ->
                HeifWriter.Builder(pfd.fileDescriptor, bitmap.width, bitmap.height, HeifWriter.INPUT_MODE_BITMAP)
                    .setQuality(92)
                    .setMaxImages(1)
                    .build()
                    .use { w ->
                        w.start()
                        w.addBitmap(bitmap)
                        w.stop(10_000)
                    }
            }
            publish(context, uri)
            return uri
        } catch (e: Throwable) {
            context.contentResolver.delete(uri, null, null)
            throw e
        }
    }

    private fun saveJpeg(context: Context, bitmap: Bitmap): Uri {
        val uri = insert(context, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "LookLab_${stamp()}.jpg", "image/jpeg")
        context.contentResolver.openOutputStream(uri)!!.use { bitmap.compress(Bitmap.CompressFormat.JPEG, 95, it) }
        publish(context, uri)
        return uri
    }

    /** Creates a pending video entry; call [finishVideo] when the file is complete. */
    fun createVideo(context: Context): Pair<Uri, ParcelFileDescriptor> {
        val uri = insert(context, MediaStore.Video.Media.EXTERNAL_CONTENT_URI, "LookLab_${stamp()}.mp4", "video/mp4")
        return uri to context.contentResolver.openFileDescriptor(uri, "rw")!!
    }

    fun finishVideo(context: Context, uri: Uri, ok: Boolean) {
        if (ok) publish(context, uri) else context.contentResolver.delete(uri, null, null)
    }
}
