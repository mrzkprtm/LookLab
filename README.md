<div align="center">

<img src="public/icon.svg" width="88" alt="LookLab logo">

# LookLab

**Give photos and videos a modern phone-camera or film look.**<br>
Live preview on your GPU, video export with ffmpeg, and nothing leaves your computer.

[![CI](https://github.com/mrzkprtm/LookLab/actions/workflows/ci.yml/badge.svg)](https://github.com/mrzkprtm/LookLab/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/mrzkprtm/LookLab?color=f59e0b)](https://github.com/mrzkprtm/LookLab/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-f59e0b)](LICENSE)
![WebGL2](https://img.shields.io/badge/WebGL2-live%20preview-990000)
![React and TypeScript](https://img.shields.io/badge/React-TypeScript-3178c6?logo=react&logoColor=white)
![Android camera](https://img.shields.io/badge/Android-camera%20app-3ddc84?logo=android&logoColor=white)

[**Get started**](#get-started) ·
[Android app](https://github.com/mrzkprtm/LookLab/releases/latest) ·
[Looks](#looks) ·
[Features](#features) ·
[Privacy](#privacy) ·
[Help](#help) ·
[Contribute](CONTRIBUTING.md)

<img src="docs/images/before-after.webp" width="820" alt="A divider sweeps across three travel photos, showing each one before and after a LookLab preset">

<sub>Crystal Clear, Teal &amp; Orange and iPhone Vibrant. <a href="docs/images/CREDITS.md">Photo credits</a></sub>

</div>

## Why LookLab

- **See it live.** Every slider and preset updates at once, for photos and for playing video.
- **More than a filter.** Lifts shadows, protects bright skies, cleans up noise and sharpens edges without sharpening the grain.
- **Steady video.** The stabilizer works in the preview, and the export uses the same motion.
- **Bring your own looks.** Import Lightroom presets, LUTs and GCam configs.
- **Private.** It runs on your computer. No account, no upload, no tracking.

<img src="docs/images/screenshot.jpg" width="900" alt="The LookLab editor: a foggy mountain village split into original and edited halves, with preset thumbnails on the right">

## Get started

You need [Node.js](https://nodejs.org) 22.18 or newer and a current browser.

```bash
git clone https://github.com/mrzkprtm/LookLab.git
cd LookLab
npm install
npm run dev
```

Open <http://localhost:5173> and drop in a photo or video. `npm install` also downloads ffmpeg, which exports the videos.

For everyday use, build it once and start it on <http://localhost:8787>:

```bash
npm run build
npm start
```

## Looks

19 presets, each with an intensity slider. Change anything and save it as your own.

<img src="docs/images/presets.jpg" width="900" alt="The same photo as original and with eight presets: iPhone Standard, iPhone Warm, Crystal Clear, HDR+ Punch, Teal and Orange, Moody, Vintage Film and Noir">

The phone looks are made by eye to resemble how those cameras render. They are not copies of anyone's processing.

## Features

Click a heading to open it.

<details open>
<summary><b>Video</b>: stabilizer and export</summary>
<br>

<img src="docs/images/video.jpg" width="900" alt="A video of boats at sea with the stabilizer set to Medium">

- Four stabilizer levels: Light, Medium, Strong and Tripod. The video is analysed once, then you can switch freely.
- Export as HEVC `.mov` or H.264 `.mp4`, with your choice of size, frame rate and quality.
- **Test 5 seconds** checks the result before a long export.
- Noise reduction between frames, and optional high-quality denoise.

</details>

<details>
<summary><b>Photo</b>: sliders and export</summary>
<br>

| Group | Sliders |
| --- | --- |
| Light | Exposure, contrast, highlights, shadows, whites, blacks, fade |
| Color | Warmth, tint, saturation, vibrance that protects skin |
| Color grading | Shadow and highlight hue, amount, balance |
| Detail | Smart sharpen, clarity, dehaze, noise, color noise, compression artifacts |
| Effects | Vignette, grain, LUT strength |

Export as JPEG, WebP or PNG, in original size, 24 MP, 12 MP or for social media.

</details>

<details>
<summary><b>Import</b>: presets and LUTs</summary>
<br>

| File | What is used |
| --- | --- |
| `.cube`, `.3dl`, LUT `.png` | The whole 3D LUT |
| Lightroom `.xmp`, `.dng`, `.lrtemplate` | Sliders, tone curves, HSL and color grading |
| GCam `.xml` | Colour, tone and detail values. Capture settings do not apply to a finished photo |
| LookLab `.json` | Everything |

Lightroom and GCam work differently inside, so expect a close match, not an identical one.

To build your own preset files into the app, put them in `presets/gcam` or `presets/lightroom` and run `npm run presets`. Git ignores these folders. Please don't share presets that other people made without asking them.

</details>

<details>
<summary><b>Android camera</b>: the same looks while you shoot (experimental)</summary>
<br>

The `android` folder contains a camera app that uses the same shader and presets, live in the viewfinder. It asks for the camera and microphone only, and has no internet access.

Download the `.apk` from the [latest release](https://github.com/mrzkprtm/LookLab/releases/latest) and open it on a phone with Android 10 or newer. Android will ask you to allow the install.

To build it yourself, use Android Studio or JDK 17 to 25:

```bash
cd android
./gradlew assembleDebug
```

</details>

## Privacy

Photos are edited and saved in your browser. Videos go to a small server on your own computer (`127.0.0.1`), which hands them to ffmpeg. Its working files are deleted 30 seconds after the download, or the next time it starts if it was closed early and they are more than a day old.

Exported photos contain no metadata, so no location. Exported videos keep the details that ffmpeg copies from the original, such as the recording date. Check them before you share a video.

## Help

<details>
<summary><b>"The export server is not running"</b></summary>
<br>

Use `npm run dev`, which starts the page and the server together. If ffmpeg was not downloaded, run `npm install` again, or set `FFMPEG_BIN` to the path of your own ffmpeg.

</details>

<details>
<summary><b>My photo or video does not open</b></summary>
<br>

LookLab opens what your browser can. Most browsers cannot read HEIC photos, and some cannot play HEVC video. Convert the file to JPEG or H.264, or try Safari or Edge.

</details>

<details>
<summary><b>The export looks a little different from the preview</b></summary>
<br>

Colour and tone are the same: they are baked into a LUT with the preview's own shader. Sharpening, noise reduction, vignette and grain use similar ffmpeg filters, so they come close but are not identical.

</details>

<details>
<summary><b>Analysing for the stabilizer takes long</b></summary>
<br>

Keep the tab in front. In a background tab the browser slows it down a lot.

</details>

## How it works

```mermaid
flowchart LR
    F["Photo or video"] --> S["WebGL2 shader"]
    P["Presets, sliders, LUT"] --> S
    S --> V["Live preview"]
    S -- "photo" --> J["JPEG, WebP, PNG"]
    S -- "colour baked into a 3D LUT" --> X["ffmpeg on your computer"]
    M["Motion analysis"] --> V
    M -- "same motion" --> X
    X --> O["HEVC or H.264 video"]
    S -. "same shader" .-> A["Android camera"]
```

[CONTRIBUTING.md](CONTRIBUTING.md) shows where everything is.

## Licence

LookLab is released under the [MIT licence](LICENSE). [Third-party notices](THIRD_PARTY_NOTICES.md) lists what it builds on. The photos in `docs/images` have [their own licences](docs/images/CREDITS.md).

LookLab is not affiliated with Apple, Google, Adobe or Kodak. iPhone, Pixel, Lightroom and Portra are trademarks of their owners and only describe a style or file format here.
