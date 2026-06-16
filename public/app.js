let segments = []
let cur = 0
let hintOn = false
let doneSets = new Set()

const video = document.getElementById('video')

// Global keyboard shortcuts (not in input)
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return
  if (e.key === 'ArrowLeft')  prevSeg()
  if (e.key === 'ArrowRight') nextSeg()
  if (e.key === 'r' || e.key === 'R') replaySeg()
})

// ── Entry point ──────────────────────────────────────────

async function startProcess() {
  const url = document.getElementById('url-input').value.trim()
  if (!url) { alert('Vui lòng nhập YouTube URL'); return }

  const sid = Math.random().toString(36).slice(2, 9)

  showScreen('progress')
  setFill(5)

  // Open SSE stream before sending request to avoid race condition
  const es = new EventSource(`/api/events/${sid}`)
  es.onmessage = e => {
    const d = JSON.parse(e.data)
    if (d.type === 'step')  onStep(d.msg)
    if (d.type === 'done')  { es.close(); onDone(d) }
    if (d.type === 'error') { es.close(); onError(d.msg) }
  }
  es.onerror = () => { es.close(); onError('Mất kết nối server') }

  try {
    const res = await fetch('/api/process', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, sid }),
    })
    const data = await res.json()
    if (data.cached) {
      es.close()
      onDone(data)
    }
  } catch {
    es.close()
    onError('Không thể kết nối đến server')
  }
}

// ── Screen management ────────────────────────────────────

function showScreen(name) {
  document.getElementById('screen-home').style.display     = name === 'home'     ? '' : 'none'
  document.getElementById('screen-progress').style.display = name === 'progress' ? '' : 'none'
  document.getElementById('screen-player').style.display   = name === 'player'   ? 'grid' : 'none'
  document.getElementById('btn-process').disabled = name === 'progress'
}

function setFill(pct) {
  document.getElementById('progress-fill').style.width = pct + '%'
}

function onStep(msg) {
  document.getElementById('progress-msg').textContent = msg
  if (msg.includes('tải video'))   setFill(25)
  if (msg.includes('audio'))        setFill(55)
  if (msg.includes('nhận dạng'))   setFill(80)
}

function onError(msg) {
  showScreen('home')
  alert('Lỗi: ' + msg)
}

function onDone({ vid, transcript }) {
  segments = transcript
  doneSets = new Set()

  video.src = `/video/${vid}.mp4`
  video.load()

  renderTranscript()
  goTo(0)
  showScreen('player')

  // Highlight segment as video plays
  video.addEventListener('timeupdate', syncHighlight)
}

// ── Transcript panel ──────────────────────────────────────

function renderTranscript() {
  const list = document.getElementById('transcript-list')
  list.innerHTML = segments.map((s, i) => `
    <div class="tseg" id="tseg-${i}" onclick="clickSeg(${i})">
      <div class="ts-time">${fmt(s.start)}</div>
      <div class="ts-text">${escHtml(s.text)}</div>
    </div>
  `).join('')

  updateStats()
}

function updateStats() {
  document.getElementById('transcript-stats').textContent =
    `${doneSets.size}/${segments.length} xong`
}

function syncHighlight() {
  // Don't hijack segment while user is actively typing or has result showing
  const input = document.getElementById('dict-input')
  const result = document.getElementById('word-result')
  if (input.value.trim() || result.children.length > 0) return

  const t = video.currentTime
  const i = segments.findIndex(s => t >= s.start && t < s.end)
  if (i !== -1 && i !== cur) goTo(i, false)
}

// ── Navigation ────────────────────────────────────────────

function clickSeg(i) {
  video.currentTime = segments[i].start
  video.pause()
  goTo(i, false)
}

function goTo(i, seekVideo = true) {
  if (i < 0 || i >= segments.length) return
  cur = i

  // Update active highlight in transcript
  document.querySelectorAll('.tseg').forEach(el => el.classList.remove('active'))
  const el = document.getElementById(`tseg-${i}`)
  if (el) {
    el.classList.add('active')
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  if (seekVideo) video.currentTime = segments[i].start

  // Reset dictation state
  document.getElementById('dict-input').value = ''
  document.getElementById('word-result').innerHTML = ''
  document.getElementById('match-label').textContent = ''
  document.getElementById('hint-text').style.display = 'none'
  document.getElementById('hint-text').style.color = ''
  document.getElementById('btn-hint').textContent = 'Gợi ý'
  hintOn = false

  document.getElementById('seg-counter').textContent = `${i + 1} / ${segments.length}`
  document.getElementById('dict-input').focus()
}

function prevSeg() { goTo(cur - 1) }
function nextSeg() { goTo(cur + 1) }

function replaySeg() {
  video.currentTime = segments[cur].start
  video.play()
}

// ── Dictation ─────────────────────────────────────────────

function onInputKey(e) {
  if (e.key === 'Enter') checkAnswer()
}

function checkAnswer() {
  const input = document.getElementById('dict-input').value
  if (!input.trim()) return

  const seg = segments[cur]
  const words = compareWords(input, seg.text)
  const okCount = words.filter(w => w.status === 'ok').length
  const pct = Math.round(okCount / words.length * 100)

  document.getElementById('match-label').textContent = `Khớp: ${pct}%`

  document.getElementById('word-result').innerHTML = words.map(w => {
    const title = w.status === 'fail' ? ` title="Bạn gõ: ${escAttr(w.input)}"` : ''
    return `<span class="chip ${w.status}"${title}>${escHtml(w.ref)}</span>`
  }).join('')

  if (pct === 100) {
    doneSets.add(cur)
    document.getElementById(`tseg-${cur}`)?.classList.add('done')
    updateStats()
    setTimeout(nextSeg, 600)
  }
}

function compareWords(input, ref) {
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const refWords = ref.trim().split(/\s+/)
  const inWords  = input.trim().split(/\s+/)

  return refWords.map((rw, i) => {
    const iw  = inWords[i] || ''
    const status = !iw ? 'skip' : norm(iw) === norm(rw) ? 'ok' : 'fail'
    return { ref: rw, input: iw, status }
  })
}

// ── Hint / Answer ─────────────────────────────────────────

function toggleHint() {
  hintOn = !hintOn
  const hintEl = document.getElementById('hint-text')
  if (hintOn) {
    const seg = segments[cur]
    hintEl.textContent = seg.text
      .split(/\s+/)
      .map(w => w[0] + '•'.repeat(Math.max(0, w.length - 1)))
      .join('  ')
    hintEl.style.color = ''
    hintEl.style.display = 'block'
    document.getElementById('btn-hint').textContent = 'Ẩn gợi ý'
  } else {
    hintEl.style.display = 'none'
    document.getElementById('btn-hint').textContent = 'Gợi ý'
  }
}

function showAnswer() {
  const hintEl = document.getElementById('hint-text')
  hintEl.textContent = segments[cur].text
  hintEl.style.color = '#a5b4fc'
  hintEl.style.display = 'block'
  hintOn = false
  document.getElementById('btn-hint').textContent = 'Gợi ý'
}

// ── Helpers ───────────────────────────────────────────────

function fmt(secs) {
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

function escHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}

function escAttr(s) {
  return String(s).replace(/"/g, '&quot;')
}
