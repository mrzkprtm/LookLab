export type Media =
  | { kind: 'image'; file: File; name: string; w: number; h: number; preview: ImageBitmap }
  | { kind: 'video'; file: File; name: string; w: number; h: number; video: HTMLVideoElement; url: string }

const PREVIEW_MAX = 4096

export async function loadMedia(file: File): Promise<Media> {
  if (file.type.startsWith('video/') || /\.(mov|mp4|m4v|webm|mkv)$/i.test(file.name)) return loadVideo(file)
  if (/\.(heic|heif)$/i.test(file.name) || /hei[cf]/.test(file.type)) {
    try {
      return await loadImage(file)
    } catch {
      throw new Error('This browser cannot open HEIC. Convert it to JPG first, or use Safari.')
    }
  }
  return loadImage(file)
}

async function loadImage(file: File): Promise<Media> {
  const full = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const { width: w, height: h } = full
  const s = Math.min(1, PREVIEW_MAX / Math.max(w, h))
  let preview = full
  if (s < 1) {
    preview = await createImageBitmap(full, {
      resizeWidth: Math.round(w * s),
      resizeHeight: Math.round(h * s),
      resizeQuality: 'high',
    })
    full.close()
  }
  return { kind: 'image', file, name: file.name, w, h, preview }
}

function loadVideo(file: File): Promise<Media> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    video.src = url
    video.playsInline = true
    video.preload = 'auto'
    video.crossOrigin = 'anonymous'
    video.loop = true
    video.onloadeddata = () => {
      resolve({ kind: 'video', file, name: file.name, w: video.videoWidth, h: video.videoHeight, video, url })
    }
    video.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('This browser cannot play this video (unsupported codec). Try an H.264 MP4, or Safari/Edge for HEVC.'))
    }
  })
}

export function disposeMedia(m: Media | null) {
  if (!m) return
  if (m.kind === 'image') m.preview.close()
  else {
    m.video.pause()
    m.video.removeAttribute('src')
    m.video.load()
    URL.revokeObjectURL(m.url)
  }
}

/** Small downscaled snapshot used for preset thumbnails. */
export function snapshot(m: Media, maxSide = 260): HTMLCanvasElement {
  const s = Math.min(1, maxSide / Math.max(m.w, m.h))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(m.w * s))
  c.height = Math.max(1, Math.round(m.h * s))
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(m.kind === 'image' ? m.preview : m.video, 0, 0, c.width, c.height)
  return c
}
