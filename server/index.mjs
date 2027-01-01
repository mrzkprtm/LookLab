// LookLab local export server: receives a video + baked .cube LUT and encodes
// it with ffmpeg (HEVC .mov like iPhone, or H.264 .mp4).
import express from 'express'
import multer from 'multer'
import ffmpegPath from 'ffmpeg-static'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const PORT = Number(process.env.API_PORT ?? 8787)
const FFMPEG = process.env.FFMPEG_BIN || ffmpegPath
const WORK = path.join(tmpdir(), 'looklab')
mkdirSync(WORK, { recursive: true })

// Jobs clean up after themselves, but not when the server was closed halfway. Videos are
// private and large, so remove whatever an earlier run left behind more than a day ago.
for (const name of readdirSync(WORK)) {
  const dir = path.join(WORK, name)
  try {
    if (Date.now() - statSync(dir).mtimeMs > 24 * 3600_000) rmSync(dir, { recursive: true, force: true })
  } catch {}
}

let ffmpegInfo = { version: null, hevc: false }
try {
  const v = execFileSync(FFMPEG, ['-hide_banner', '-version']).toString()
  ffmpegInfo.version = v.match(/ffmpeg version (\S+)/)?.[1]?.split('-')[0] ?? 'unknown'
  ffmpegInfo.hevc = execFileSync(FFMPEG, ['-hide_banner', '-encoders']).toString().includes('libx265')
} catch (e) {
  console.error('[looklab] ffmpeg not found:', e.message)
}

// An unknown extension is stored as .mp4, so that playlists are never opened as such.
const videoExt = (name = '') => {
  const ext = path.extname(name).toLowerCase()
  return VIDEO_EXT.has(ext) ? ext : '.mp4'
}

/** @type {Map<string, {status:string, progress:number, error?:string, dir:string, out?:string, name:string, proc?:import('node:child_process').ChildProcess, created:number}>} */
const jobs = new Map()

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      req.jobId ??= randomUUID()
      const dir = path.join(WORK, req.jobId)
      mkdirSync(dir, { recursive: true })
      cb(null, dir)
    },
    filename: (_req, file, cb) =>
      cb(null, file.fieldname === 'lut' ? 'look.cube' : file.fieldname === 'stab' ? 'stab.cmd' : 'input' + videoExt(file.originalname)),
  }),
  limits: { fileSize: 8 * 1024 ** 3 },
})

const app = express()

// Only the LookLab page may use this server, not other sites open in the same browser.
// Behind your own proxy, set LOOKLAB_HOSTS to the host names it forwards.
const HOSTS = new Set(['localhost', '127.0.0.1', ...(process.env.LOOKLAB_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean)])
app.use((req, res, next) => {
  if (!HOSTS.has(req.hostname) || req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({ error: 'forbidden' })
  next()
})

app.get('/api/health', (_req, res) => {
  res.json({ ok: !!ffmpegInfo.version, ffmpeg: ffmpegInfo.version, hevc: ffmpegInfo.hevc })
})

const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.3gp'])
const num = (v, d, min, max) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d
}

function preFilters(o) {
  const f = []
  if (o.height > 0) f.push(`scale=-2:'min(${o.height},ih)':flags=lanczos`)
  else f.push("scale='trunc(iw/2)*2':'trunc(ih/2)*2'") // 4:2:0 video needs even sides
  if (o.fps > 0) f.push(`fps=${o.fps}`)
  return f
}

function mainFilters(o) {
  const f = []
  // compression blocks first, on the original pixel grid
  if (o.deblock > 0) {
    const a = (0.05 + o.deblock * 0.15).toFixed(3)
    const b = (0.03 + o.deblock * 0.07).toFixed(3)
    f.push(`deblock=filter=strong:block=8:alpha=${a}:beta=${b}:gamma=${b}:delta=${b}`)
  }
  // stabilization computed in the browser: per-frame rotate + crop, scaled back
  if (o.stab) {
    const { w, h, cw, ch } = o.stab
    f.push(
      // the browser measured in display pixels, which differ from stored ones in anamorphic video
      `scale=${w}:${h}:flags=lanczos`,
      'setsar=1',
      'sendcmd=f=stab.cmd',
      'rotate@st=a=0:c=black',
      `crop@st=w=${cw}:h=${ch}:x=${(w - cw) / 2}:y=${(h - ch) / 2}`,
      `scale=${w}:${h}:flags=lanczos`,
    )
  }
  f.push(...preFilters(o))
  // noise: luma (grain), chroma (colored dots), temporal (between frames)
  if (o.denoiseHQ && o.denoise > 0) f.push(`nlmeans=s=${(1 + o.denoise * 5).toFixed(2)}:p=7:r=11`)
  const L = o.denoiseHQ ? 0 : o.denoise
  const C = o.chromaDenoise
  const T = o.temporalDenoise
  if (L > 0 || C > 0 || T > 0) {
    f.push(`hqdn3d=${(L * 5).toFixed(2)}:${(C * 8 + L * 2).toFixed(2)}:${(L * 6 + T * 10).toFixed(2)}:${(C * 8 + L * 3 + T * 10).toFixed(2)}`)
  }
  // large-scale chroma blotches (phone ISP mottling): blur only the colour planes.
  // Chroma is 2x subsampled, so radius r covers ~2r luma px; luma stays untouched.
  if (C > 0) f.push(`boxblur=0:0:${Math.max(1, Math.round(2 + C * 8))}:${C > 0.5 ? 2 : 1}`)
  // contrast-adaptive sharpening: sharpens detail without blowing up noise
  if (o.sharpen > 0) {
    f.push(`cas=strength=${Math.min(1, o.sharpen * 0.9).toFixed(3)}`)
    if (o.sharpen > 0.4) f.push(`unsharp=5:5:${((o.sharpen - 0.4) * 1.2).toFixed(3)}:5:5:0`)
  }
  if (o.clarity !== 0) f.push(`unsharp=13:13:${(o.clarity * 0.9).toFixed(3)}:5:5:0`)
  f.push('lut3d=file=look.cube:interp=tetrahedral')
  if (o.vignette > 0) f.push(`vignette=angle=${(0.25 + o.vignette * 0.55).toFixed(3)}`)
  if (o.grain > 0) f.push(`noise=c0s=${Math.round(o.grain * 22)}:c0f=t+u`)
  return f.join(',')
}

function probeDuration(file, cwd) {
  try {
    execFileSync(FFMPEG, ['-hide_banner', '-i', file], { cwd, stdio: 'pipe' })
  } catch (e) {
    const m = String(e.stderr).match(/Duration: (\d+):(\d+):([\d.]+)/)
    if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3]
  }
  return 0
}

/** Run ffmpeg, reporting progress (0..1) of this pass. */
function runFfmpeg(job, args, duration, onProgress) {
  return new Promise((resolve, reject) => {
    console.log('[looklab] ffmpeg', args.join(' '))
    const proc = spawn(FFMPEG, args, { cwd: job.dir })
    job.proc = proc
    let errTail = ''
    proc.stderr.on('data', (d) => (errTail = (errTail + d.toString()).slice(-2000)))
    proc.stdout.on('data', (d) => {
      const m = d.toString().match(/out_time_us=(\d+)/g)
      if (m && duration) onProgress(Math.min(1, Number(m[m.length - 1].split('=')[1]) / 1e6 / duration))
    })
    proc.on('close', (code) => {
      job.proc = undefined
      if (job.status === 'cancelled') return reject(new Error('cancelled'))
      if (code === 0) resolve()
      else reject(new Error('ffmpeg failed: ' + (errTail.trim().split('\n').slice(-3).join(' ') || `exit ${code}`)))
    })
  })
}

app.post('/api/video', upload.fields([{ name: 'video', maxCount: 1 }, { name: 'lut', maxCount: 1 }, { name: 'stab', maxCount: 1 }]), (req, res) => {
  const id = req.jobId
  const video = req.files?.video?.[0]
  const lut = req.files?.lut?.[0]
  if (!id || !video || !lut) return res.status(400).json({ error: 'video and lut are required' })
  if (!ffmpegInfo.version) return res.status(500).json({ error: 'ffmpeg is not available' })

  let raw = {}
  try {
    raw = JSON.parse(req.body.options ?? '{}')
  } catch {}
  const o = {
    codec: raw.codec === 'h264' || !ffmpegInfo.hevc ? 'h264' : 'hevc',
    height: [0, 720, 1080, 2160].includes(Number(raw.height)) ? Number(raw.height) : 0,
    fps: [0, 24, 30, 60].includes(Number(raw.fps)) ? Number(raw.fps) : 0,
    crf: Math.round(num(raw.crf, 20, 10, 35)),
    sharpen: num(raw.sharpen, 0, 0, 1),
    clarity: num(raw.clarity, 0, -1, 1),
    denoise: num(raw.denoise, 0, 0, 1),
    chromaDenoise: num(raw.chromaDenoise, 0, 0, 1),
    grain: num(raw.grain, 0, 0, 1),
    vignette: num(raw.vignette, 0, -1, 1),
    temporalDenoise: num(raw.temporalDenoise, 0, 0, 1),
    deblock: num(raw.deblock, 0, 0, 1),
    denoiseHQ: raw.denoiseHQ === true,
    stab: null,
    clipStart: num(raw.clipStart, 0, 0, 1e6),
    clipSeconds: num(raw.clipSeconds, 0, 0, 60),
  }

  const stabFile = req.files?.stab?.[0]
  const rs = raw.stab
  if (stabFile && rs) {
    const even = (v) => Math.floor(num(v, 0, 16, 16384) / 2) * 2
    const w = even(rs.w)
    const h = even(rs.h)
    const cw = Math.round(num(rs.cw, w, 16, w) / 2) * 2
    const ch = Math.round(num(rs.ch, h, 16, h) / 2) * 2
    o.stab = { w, h, cw, ch }
  }

  const dir = path.dirname(video.path)
  const input = path.basename(video.path)
  const ext = o.codec === 'hevc' ? 'mov' : 'mp4'
  const out = `output.${ext}`
  const base = path.parse(video.originalname || 'video').name
  const job = {
    status: 'running',
    progress: 0,
    stage: 'Encoding',
    dir,
    name: `${base}_looklab${o.clipSeconds ? '_preview' : ''}.${ext}`,
    created: Date.now(),
  }
  jobs.set(id, job)

  const full = probeDuration(input, dir)
  const clip = o.clipSeconds > 0 ? ['-ss', o.clipStart.toFixed(3), '-t', String(o.clipSeconds)] : []
  const duration = o.clipSeconds > 0 ? Math.min(o.clipSeconds, Math.max(0.1, full - o.clipStart)) : full

  const color = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']
  const vcodec =
    o.codec === 'hevc'
      ? ['-c:v', 'libx265', '-preset', 'medium', '-crf', String(o.crf), '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p',
         '-x265-params', 'log-level=error:colorprim=bt709:transfer=bt709:colormatrix=bt709']
      : ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(Math.max(10, o.crf - 2)), '-pix_fmt', 'yuv420p', '-profile:v', 'high']
  const progress = ['-progress', 'pipe:1', '-nostats']

  ;(async () => {
    job.stage = 'Encoding'
    await runFfmpeg(
      job,
      [
        '-hide_banner', '-y', ...clip, '-protocol_whitelist', 'file', '-i', input,
        '-map', '0:v:0', '-map', '0:a?',
        '-vf', mainFilters(o),
        ...vcodec, ...color,
        '-c:a', 'aac', '-b:a', '192k',
        '-movflags', '+faststart', '-map_metadata', '0',
        ...progress, out,
      ],
      duration,
      (p) => (job.progress = Math.min(0.99, p)),
    )
    if (!existsSync(path.join(dir, out))) throw new Error('No output file')
    job.status = 'done'
    job.progress = 1
    job.out = path.join(dir, out)
  })().catch((e) => {
    if (job.status === 'cancelled') return
    job.status = 'error'
    job.error = e.message
    console.error('[looklab]', e.message)
  })

  res.json({ id })
})

app.get('/api/jobs/:id', (req, res) => {
  const j = jobs.get(req.params.id)
  if (!j) return res.status(404).json({ status: 'error', error: 'job not found' })
  res.json({ status: j.status, progress: j.progress, stage: j.stage, error: j.error, name: j.name })
})

app.get('/api/jobs/:id/file', (req, res) => {
  const j = jobs.get(req.params.id)
  if (!j?.out) return res.status(404).end()
  res.download(j.out, j.name, () => {
    // clean up shortly after download
    setTimeout(() => cleanup(req.params.id), 30_000)
  })
})

app.delete('/api/jobs/:id', (req, res) => {
  const j = jobs.get(req.params.id)
  if (j) {
    j.status = 'cancelled'
    j.proc?.kill('SIGKILL')
    setTimeout(() => cleanup(req.params.id), 1000)
  }
  res.json({ ok: true })
})

function cleanup(id) {
  const j = jobs.get(id)
  if (!j) return
  try {
    rmSync(j.dir, { recursive: true, force: true })
  } catch {}
  jobs.delete(id)
}

// drop stale jobs after 2h
setInterval(() => {
  for (const [id, j] of jobs) if (Date.now() - j.created > 2 * 3600_000 && !j.proc) cleanup(id)
}, 10 * 60_000).unref()

// serve the built frontend in production (npm run build && npm start)
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist')
if (existsSync(dist)) {
  app.use(express.static(dist))
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')))
}

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[looklab] api on http://localhost:${PORT}  ffmpeg=${ffmpegInfo.version} hevc=${ffmpegInfo.hevc}`)
})

