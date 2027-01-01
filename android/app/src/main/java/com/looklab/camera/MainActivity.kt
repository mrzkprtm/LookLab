package com.looklab.camera

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.looklab.camera.ui.Amber
import com.looklab.camera.ui.CameraScreen

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val library = LookLibrary.load(this)
        setContent {
            MaterialTheme(colorScheme = darkColorScheme(primary = Amber, background = Color.Black, surface = Color(0xFF16161A))) {
                PermissionGate { audio -> CameraScreen(library, audioAllowed = audio) }
            }
        }
    }

    @Composable
    private fun PermissionGate(content: @Composable (audio: Boolean) -> Unit) {
        fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED
        var camera by remember { mutableStateOf(granted(Manifest.permission.CAMERA)) }
        var audio by remember { mutableStateOf(granted(Manifest.permission.RECORD_AUDIO)) }
        val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { res ->
            camera = res[Manifest.permission.CAMERA] ?: camera
            audio = res[Manifest.permission.RECORD_AUDIO] ?: audio
        }
        LaunchedEffect(Unit) {
            if (!camera || !audio) launcher.launch(arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO))
        }
        if (camera) {
            content(audio)
        } else {
            Column(
                Modifier.fillMaxSize().background(Color.Black).padding(32.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("LookLab needs access to the camera.", color = Color.White)
                Button(onClick = { launcher.launch(arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)) }, modifier = Modifier.padding(top = 16.dp)) {
                    Text("Allow camera")
                }
            }
        }
    }
}
