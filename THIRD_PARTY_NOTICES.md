# Third-party notices

LookLab is MIT licensed (see [LICENSE](LICENSE)). This repository contains only its own code, plus:

| Part | Licence |
| --- | --- |
| Gradle wrapper (`android/gradlew`, `android/gradlew.bat`, `android/gradle/wrapper`) | Apache-2.0 |
| Photos in `docs/images` | Creative Commons, see [CREDITS.md](docs/images/CREDITS.md) |

`npm install` downloads the packages it uses. The main ones:

| Package | Licence |
| --- | --- |
| React, Vite, Tailwind CSS, Express, Multer | MIT |
| Lucide icons | ISC |
| idb-keyval | Apache-2.0 |
| Inter font (`@fontsource-variable/inter`) | SIL Open Font License 1.1 |
| [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static), which includes ffmpeg with x264 and x265 | GPL-3.0-or-later |

ffmpeg runs as a separate program. If you pass on a copy of LookLab together with `node_modules`, you also pass on ffmpeg and must follow the GPL for it. HEVC and H.264 may also be covered by patents in your country.

The Android app uses AndroidX, CameraX and Jetpack Compose (Apache-2.0).
