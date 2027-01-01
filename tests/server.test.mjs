// Starts the real export server and encodes a short generated clip with ffmpeg.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import ffmpeg from 'ffmpeg-static'
import { planStabilization, toSendCmd } from '../src/stabilizer.ts'

const PORT = 18787
const url = `http://127.0.0.1:${PORT}`
const W = 320, H = 180, FPS = 30, N = 45
const dir = mkdtempSync(path.join(tmpdir(), 'looklab-test-'))
const clip = path.join(dir, 'shaky.mp4')
// Camera shake: how far the crop window moves over a still picture, per frame.
const shakeX = (n) => Math.round(14 * Math.sin(n * 0.9))
const shakeY = (n) => Math.round(8 * Math.cos(n * 1.3))
const run = (...args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 1 << 28 })
let server

const identity = () => {
  const rows = ['LUT_3D_SIZE 2']
  for (const b of [0, 1]) for (const g of [0, 1]) for (const r of [0, 1]) rows.push(`${r} ${g} ${b}`)
  return rows.join('\n') + '\n'
}

async function encode(options, stab, source = clip) {
  const fd = new FormData()
  fd.append('options', JSON.stringify(options))
  fd.append('lut', new Blob([identity()]), 'look.cube')
  if (stab) fd.append('stab', new Blob([stab]), 'stab.cmd')
  fd.append('video', new Blob([readFileSync(source)]), 'my clip' + path.extname(source))
  const { id } = await (await fetch(`${url}/api/video`, { method: 'POST', body: fd })).json()
  for (;;) {
    const s = await (await fetch(`${url}/api/jobs/${id}`)).json()
    assert.notEqual(s.status, 'error', s.error)
    if (s.status === 'done') {
      const out = path.join(dir, `${id}-${s.name}`)
      writeFileSync(out, Buffer.from(await (await fetch(`${url}/api/jobs/${id}/file`)).arrayBuffer()))
      return { out, name: s.name }
    }
    await new Promise((r) => setTimeout(r, 100))
  }
}

const info = (file) => {
  try {
    execFileSync(ffmpeg, ['-hide_banner', '-i', file], { stdio: 'pipe' })
  } catch (e) {
    return String(e.stderr)
  }
}

/** Mean difference between neighbouring frames, in the middle of the picture. */
function movement(file) {
  const raw = run('-i', file, '-vf', `crop=${W - 80}:${H - 60}`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-')
  const size = (W - 80) * (H - 60)
  let sum = 0
  for (let i = size; i < raw.length; i++) sum += Math.abs(raw[i] - raw[i - size])
  return sum / (raw.length - size)
}

before(async () => {
  const sx = '40+round(14*sin(n*0.9))', sy = '30+round(8*cos(n*1.3))'
  // fps at the end: some ffmpeg versions otherwise assume 25 and drop frames
  run('-f', 'lavfi', '-i', `testsrc2=s=${W + 80}x${H + 60}:r=${FPS}`, '-vf', `trim=end_frame=1,loop=loop=${N - 1}:size=1,setpts=N/${FPS}/TB,crop=${W}:${H}:${sx}:${sy},fps=${FPS}`, '-crf', '12', '-pix_fmt', 'yuv420p', clip)
  server = spawn(process.execPath, ['server/index.mjs'], { env: { ...process.env, API_PORT: String(PORT), TEMP: dir, TMP: dir, TMPDIR: dir } })
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/api/health`).then((r) => r.ok, () => false)) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('the server did not start')
})

after(async () => {
  const closed = new Promise((r) => server.once('close', r))
  server.kill()
  await closed
  rmSync(dir, { recursive: true, force: true })
})

test('exports HEVC .mov with the hvc1 tag', async () => {
  const { out, name } = await encode({ codec: 'hevc', crf: 24 })
  assert.equal(name, 'my clip_looklab.mov')
  assert.match(info(out), /Video: hevc .*hvc1.*320x180/)
})

test('exports H.264 with every detail filter on', async () => {
  const all = { sharpen: 0.6, clarity: 0.3, denoise: 0.4, chromaDenoise: 0.7, temporalDenoise: 0.5, deblock: 0.4, grain: 0.2, vignette: 0.3 }
  const { out } = await encode({ codec: 'h264', crf: 24, height: 720, fps: 24, ...all })
  assert.match(info(out), /Video: h264 .*320x180.*24 fps/)
})

test('a stabilized export really is steadier', async () => {
  const frames = Array.from({ length: N }, (_, n) => n)
  const track = {
    w: W, h: H, duration: N / FPS,
    t: Float64Array.from(frames, (n) => n / FPS),
    x: Float64Array.from(frames, (n) => -shakeX(n)),
    y: Float64Array.from(frames, (n) => -shakeY(n)),
    a: new Float64Array(N),
  }
  const { cmd, cw, ch } = toSendCmd(planStabilization(track, 'tripod'), W, H, 0, N / FPS)
  const shaky = movement((await encode({ codec: 'h264', crf: 14 })).out)
  const steady = movement((await encode({ codec: 'h264', crf: 14, stab: { w: W, h: H, cw, ch } }, cmd)).out)
  assert.ok(steady < shaky / 4, `movement ${shaky.toFixed(2)} -> ${steady.toFixed(2)}`)
})

test('videos with odd sizes or stretched pixels are exported', async () => {
  const odd = path.join(dir, 'odd.webm')
  run('-f', 'lavfi', '-i', 'testsrc2=s=321x181:r=30:d=0.3', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-pix_fmt', 'yuv420p', odd)
  assert.match(info((await encode({ codec: 'hevc' }, undefined, odd)).out), /320x180/)

  // 320 stored pixels shown as 401: the browser reports 401 to the stabilizer
  const wide = path.join(dir, 'wide.mp4')
  run('-i', clip, '-vf', 'setsar=401/320', '-crf', '20', wide)
  const still = { w: 401, h: H, duration: 1, t: Float64Array.of(0, 1), x: new Float64Array(2), y: new Float64Array(2), a: new Float64Array(2) }
  const { cmd, cw, ch } = toSendCmd(planStabilization(still, 'tripod'), 401, H, 0, 1)
  assert.match(info((await encode({ codec: 'hevc', stab: { w: 401, h: H, cw, ch } }, cmd, wide)).out), /400x180/)
})

test('other websites cannot use the server', async () => {
  const status = (headers) => new Promise((resolve, reject) => http.get(`${url}/api/health`, { headers }, (r) => resolve(r.resume().statusCode)).on('error', reject))
  assert.equal(await status({}), 200)
  assert.equal(await status({ 'sec-fetch-site': 'same-origin' }), 200)
  assert.equal(await status({ 'sec-fetch-site': 'cross-site' }), 403)
  assert.equal(await status({ host: 'evil.example' }), 403)
})

test('incomplete uploads and unknown jobs are refused', async () => {
  const fd = new FormData()
  fd.append('options', '{}')
  assert.equal((await fetch(`${url}/api/video`, { method: 'POST', body: fd })).status, 400)
  assert.equal((await fetch(`${url}/api/jobs/nope`)).status, 404)
})
