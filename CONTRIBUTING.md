# Contributing

Bug reports, ideas and pull requests are welcome. For a larger change, please open an issue first so we can agree on the direction.

## Set up

```bash
npm install
npm run dev        # page on :5173, export server on :8787
npm run typecheck
npm test           # needs no browser; exports real videos with ffmpeg
```

## Where things are

| File | What it does |
| --- | --- |
| `src/engine/shaders.ts` | All image processing, in one fragment shader |
| `src/engine/params.ts` | The sliders and their ranges |
| `src/engine/presets.ts` | Built-in presets. Add new ones here |
| `src/engine/glEngine.ts` | WebGL2 renderer, and baking a look into a LUT |
| `src/engine/importers.ts`, `lightroom.ts`, `gcam.ts`, `luts.ts` | Preset and LUT import |
| `src/stabilizer.ts` | Motion analysis and smoothing |
| `src/exporter.ts` | Photo export, and the client for video export |
| `server/index.mjs` | Video export with ffmpeg |
| `src/components` | The interface |
| `android` | Camera app. Its `assets/looklab` files are generated from `src/engine` |

After a change in `src/engine`, run `npm run presets` and commit the updated Android assets. CI checks this.

## Guidelines

- The preview and the export must match. If you change one, check the other.
- Only add presets, photos and LUTs that you made yourself or that have a licence allowing it.
- Use your own or openly licensed photos in issues and pull requests, and remove their location data.
- The export server must only listen on `127.0.0.1` and never build shell commands.

| Variable | Purpose |
| --- | --- |
| `API_PORT` | Port of the export server, 8787 by default. The dev page expects 8787 |
| `FFMPEG_BIN` | Use your own ffmpeg |
| `LOOKLAB_HOSTS` | Extra host names the export server accepts, separated by commas, if you put it behind a proxy |

## Releasing

1. Update the version in `package.json` and `android/app/build.gradle.kts` (raise `versionCode` too), and add it to `CHANGELOG.md`.
2. Push and wait for CI.
3. Build the APK from a **fresh clone**, so that your own git-ignored presets do not end up in it. Set `LOOKLAB_SIGNING` to your signing file and run `./gradlew assembleRelease`.
4. Publish a GitHub release with the APK and its SHA-256.
