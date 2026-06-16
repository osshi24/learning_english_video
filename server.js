const express = require('express')
const path = require('path')
const fs = require('fs')
const https = require('https')
const crypto = require('crypto')
const { execSync } = require('child_process')
const YTDlpWrap = require('yt-dlp-wrap').default
const ffmpeg = require('fluent-ffmpeg')
const ffmpegPath = require('ffmpeg-static')
// @xenova/transformers uses ES module internally — load via dynamic import
let _pipeline = null
async function getPipeline() {
  if (_pipeline) return _pipeline
  const { pipeline } = await import('@xenova/transformers')
  _pipeline = await pipeline('automatic-speech-recognition', 'Xenova/whisper-base.en')
  return _pipeline
}

ffmpeg.setFfmpegPath(ffmpegPath)

const app = express()
const PORT = 3000
const DOWNLOADS = path.join(__dirname, 'downloads')
const BIN_DIR = path.join(__dirname, 'bin')

fs.mkdirSync(DOWNLOADS, { recursive: true })
fs.mkdirSync(BIN_DIR, { recursive: true })

// Platform-specific standalone binary name (no Python required)
const YTDLP_ASSETS = { darwin: 'yt-dlp_macos', win32: 'yt-dlp.exe', linux: 'yt-dlp' }
const ytDlpBinName = YTDLP_ASSETS[process.platform] || 'yt-dlp'
const ytDlpBin = path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
let ytDlp = null

// Follow redirects and download file
function downloadFile(url, destPath, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 8) return reject(new Error('Too many redirects'))
    https.get(url, { headers: { 'User-Agent': 'nodejs/yt-dlp-downloader' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return downloadFile(res.headers.location, destPath, redirects + 1).then(resolve).catch(reject)
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} from ${url}`))
      const file = fs.createWriteStream(destPath)
      res.pipe(file)
      file.on('finish', () => file.close(resolve))
      file.on('error', reject)
    }).on('error', reject)
  })
}

async function getYtDlp() {
  if (ytDlp) return ytDlp

  // Prefer system-installed yt-dlp (brew install yt-dlp)
  try {
    const cmd = process.platform === 'win32' ? 'where yt-dlp' : 'which yt-dlp'
    const systemPath = execSync(cmd, { encoding: 'utf8', stdio: 'pipe' }).trim().split('\n')[0]
    if (systemPath) {
      console.log(`yt-dlp từ hệ thống: ${systemPath}`)
      ytDlp = new YTDlpWrap(systemPath)
      return ytDlp
    }
  } catch {}

  // Download standalone binary (no Python dependency)
  if (!fs.existsSync(ytDlpBin)) {
    const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${ytDlpBinName}`
    console.log(`Tải yt-dlp standalone (${ytDlpBinName})...`)
    await downloadFile(url, ytDlpBin)
    if (process.platform !== 'win32') fs.chmodSync(ytDlpBin, '755')
    console.log('yt-dlp sẵn sàng')
  }

  ytDlp = new YTDlpWrap(ytDlpBin)
  return ytDlp
}

app.use(express.json())
app.use(express.static('public'))
app.use('/video', express.static(DOWNLOADS))

// SSE clients: sessionId → response
const clients = new Map()

app.get('/api/events/:sid', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders()

  clients.set(req.params.sid, res)
  req.on('close', () => clients.delete(req.params.sid))
})

function emit(sid, data) {
  const client = clients.get(sid)
  if (client) client.write(`data: ${JSON.stringify(data)}\n\n`)
}

app.post('/api/process', (req, res) => {
  const { url, sid } = req.body
  if (!url || !sid) return res.status(400).json({ error: 'Missing params' })

  // Return cached result directly in response to avoid SSE race condition
  const vid = getVideoId(url)
  const mp4 = path.join(DOWNLOADS, `${vid}.mp4`)
  const jsonFile = path.join(DOWNLOADS, `${vid}.json`)
  if (fs.existsSync(mp4) && fs.existsSync(jsonFile)) {
    const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'))
    const transcript = Array.isArray(data) ? data : data.segments
    const title = Array.isArray(data) ? null : data.title
    return res.json({ ok: true, cached: true, vid, transcript, title })
  }

  res.json({ ok: true, cached: false })
  run(url, sid)
})

async function run(url, sid) {
  try {
    const normalized = normalizeUrl(url)
    const vid = getVideoId(url)
    const mp4 = path.join(DOWNLOADS, `${vid}.mp4`)
    const wav = path.join(DOWNLOADS, `${vid}.wav`)
    const jsonFile = path.join(DOWNLOADS, `${vid}.json`)

    emit(sid, { type: 'step', msg: 'Đang tải video...' })
    const dl = await getYtDlp()
    await dl.execPromise([
      normalized,
      '-o', mp4,
      '-f', 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720][ext=mp4]/best',
      '--merge-output-format', 'mp4',
      '--ffmpeg-location', ffmpegPath,
      '--no-playlist',
    ])

    emit(sid, { type: 'step', msg: 'Đang trích xuất audio...' })
    await extractAudio(mp4, wav)

    emit(sid, { type: 'step', msg: 'Đang nhận dạng giọng nói... (lần đầu tải model ~150MB)' })
    const transcript = await transcribeAudio(wav)

    // Get video title from yt-dlp
    let title = null
    try {
      const dl2 = await getYtDlp()
      const out = await dl2.execPromise([normalized, '--get-title', '--no-playlist'])
      title = out.trim().split('\n')[0] || null
    } catch {}

    fs.writeFileSync(jsonFile, JSON.stringify({ url, title, processedAt: Date.now(), segments: transcript }, null, 2))
    try { fs.unlinkSync(wav) } catch {}

    emit(sid, { type: 'done', vid, transcript, title })
  } catch (err) {
    emit(sid, { type: 'error', msg: err.message })
  }
}

function normalizeUrl(url) {
  // douyin.com/jingxuan?modal_id=ID → douyin.com/video/ID
  const douyinModal = url.match(/douyin\.com\/jingxuan\?.*modal_id=(\d+)/)
  if (douyinModal) return `https://www.douyin.com/video/${douyinModal[1]}`
  return url
}

function getVideoId(url) {
  const normalized = normalizeUrl(url)
  // YouTube: keep human-readable ID for existing cache compatibility
  const yt = normalized.match(
    /(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|v\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  )
  if (yt) return yt[1]
  // Douyin video URL
  const dy = normalized.match(/douyin\.com\/video\/(\d+)/)
  if (dy) return `dy_${dy[1]}`
  // Other platforms: stable hash of URL
  return crypto.createHash('sha1').update(normalized.trim()).digest('hex').slice(0, 12)
}

function extractAudio(src, dest) {
  return new Promise((resolve, reject) => {
    ffmpeg(src)
      .output(dest)
      .audioChannels(1)
      .audioFrequency(16000)
      .audioCodec('pcm_s16le')
      .format('wav')
      .on('end', resolve)
      .on('error', reject)
      .run()
  })
}

async function transcribeAudio(wavPath) {
  const transcriber = await getPipeline()

  // Node.js has no AudioContext — load WAV manually as Float32Array
  // ffmpeg outputs: 16kHz, mono, PCM s16le
  const buf = fs.readFileSync(wavPath)

  // Find the 'data' chunk offset (skip WAV header safely)
  let dataOffset = 44
  for (let i = 12; i < Math.min(buf.length - 8, 200); i++) {
    if (buf.toString('ascii', i, i + 4) === 'data') {
      dataOffset = i + 8
      break
    }
  }

  const int16 = new Int16Array(buf.buffer, buf.byteOffset + dataOffset,
    Math.floor((buf.length - dataOffset) / 2))
  const float32 = new Float32Array(int16.length)
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768.0
  }

  const result = await transcriber(float32, {
    sampling_rate: 16000,
    return_timestamps: true,
    chunk_length_s: 30,
    stride_length_s: 5,
  })

  const chunks = result.chunks || []
  return chunks
    .map(c => {
      // Strip Whisper noise markers: [Music], [Applause], ♪, *, _
      const cleaned = (c.text || '')
        .replace(/\[.*?\]/g, '')
        .replace(/[♪♫*_]/g, '')
        .trim()
      return { ...c, _cleaned: cleaned }
    })
    .filter(c => {
      // Keep only chunks that have at least 2 real words (letters only)
      const words = c._cleaned.match(/[a-zA-Z']+/g) || []
      return words.length >= 2
    })
    .map((c, i) => ({
      id: i,
      start: c.timestamp[0] ?? 0,
      end: c.timestamp[1] ?? (c.timestamp[0] + 3),
      text: c._cleaned,
    }))
}

app.get('/api/history', (req, res) => {
  try {
    const items = fs.readdirSync(DOWNLOADS)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        const vid = f.replace('.json', '')
        const mp4 = path.join(DOWNLOADS, `${vid}.mp4`)
        if (!fs.existsSync(mp4)) return null
        try {
          const data = JSON.parse(fs.readFileSync(path.join(DOWNLOADS, f), 'utf8'))
          const isNew = !Array.isArray(data)
          const stat = fs.statSync(path.join(DOWNLOADS, f))
          return {
            vid,
            url: isNew ? data.url : `https://www.youtube.com/watch?v=${vid}`,
            title: isNew ? data.title : null,
            processedAt: isNew ? data.processedAt : stat.mtimeMs,
            segmentCount: isNew ? data.segments.length : data.length,
          }
        } catch { return null }
      })
      .filter(Boolean)
      .sort((a, b) => b.processedAt - a.processedAt)
    res.json(items)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.delete('/api/history/:vid', (req, res) => {
  const vid = req.params.vid
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(vid)) return res.status(400).json({ error: 'Invalid vid' })
  const mp4 = path.join(DOWNLOADS, `${vid}.mp4`)
  const json = path.join(DOWNLOADS, `${vid}.json`)
  try { fs.unlinkSync(mp4) } catch {}
  try { fs.unlinkSync(json) } catch {}
  res.json({ ok: true })
})

app.listen(PORT, "0.0.0.0", () => {
  console.log(`\n🎓 Learning English Video`)
  console.log(`→ Mở trình duyệt: http://localhost:${PORT}\n`)
})
