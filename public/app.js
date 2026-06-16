// ── Theme ─────────────────────────────────────────────────

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme)
  document.getElementById('btn-theme').textContent = theme === 'light' ? '🌙' : '☀️'
}

function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light'
  localStorage.setItem('theme', next)
  applyTheme(next)
}

applyTheme(localStorage.getItem('theme') || 'dark')
loadHomeHistory()

// ─────────────────────────────────────────────────────────

let segments = []
let cur = 0
let doneSets = new Set()
let segmentResults = new Map()  // i → {ok, fail, skip}
let summaryShown = false

// Word-by-word dictation state
let wordStates = []
let wordIdx = 0
let firstLetterMode = false
let showAllMode = false

// Playback control
let autoContinue = true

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

  const isPlayer = name === 'player'
  document.getElementById('btn-new-video').style.display = isPlayer ? '' : 'none'

  if (name === 'home') loadHomeHistory()
}

async function loadHomeHistory() {
  try {
    const items = await fetch('/api/history').then(r => r.json())
    const wrap = document.getElementById('home-history')
    const list = document.getElementById('home-history-list')
    if (!items.length) { wrap.style.display = 'none'; return }
    wrap.style.display = ''
    list.innerHTML = items.map(item => renderHistoryItem(item)).join('')
  } catch {}
}

function setFill(pct) {
  document.getElementById('progress-fill').style.width = pct + '%'
}

function onStep(msg) {
  document.getElementById('progress-msg').textContent = msg
  if (msg.includes('tải video'))  setFill(25)
  if (msg.includes('audio'))       setFill(55)
  if (msg.includes('nhận dạng'))  setFill(80)
}

function onError(msg) {
  showScreen('home')
  alert('Lỗi: ' + msg)
}

function onDone({ vid, transcript, title }) {
  segments = transcript
  doneSets = new Set()
  segmentResults = new Map()
  summaryShown = false

  document.getElementById('header-title').textContent = title || ''
  document.getElementById('video-title').textContent = title || ''
  video.src = `/video/${vid}.mp4`
  video.load()

  renderTranscript()
  goTo(0)
  showScreen('player')
  switchTab('transcript')

  video.addEventListener('timeupdate', onTimeUpdate)
}

function onTimeUpdate() {
  // Auto-pause at segment end — check before syncHighlight to avoid cur advancing
  if (!video.paused && segments[cur] && video.currentTime >= segments[cur].end) {
    video.pause()
    document.getElementById('dict-input').focus()
    return
  }
  syncHighlight()
}

// ── Transcript panel ──────────────────────────────────────

function renderTranscript() {
  const list = document.getElementById('transcript-list')
  list.innerHTML = segments.map((s, i) => {
    const done = doneSets.has(i)
    return `
      <div class="tseg${done ? ' done' : ''}" id="tseg-${i}" onclick="clickSeg(${i})">
        <div class="ts-time">${fmt(s.start)}</div>
        <div class="ts-text${done ? '' : ' ts-blur'}">${escHtml(s.text)}</div>
      </div>
    `
  }).join('')
  updateStats()
}

function updateStats() {
  document.getElementById('transcript-stats').textContent =
    `${doneSets.size}/${segments.length} xong`
}

function syncHighlight() {
  if (video.paused) return  // Don't shift segment while paused (post-pause timeupdate)

  const input = document.getElementById('dict-input')
  if (input.value.trim() || wordIdx > 0) return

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

  document.querySelectorAll('.tseg').forEach(el => el.classList.remove('active'))
  const el = document.getElementById(`tseg-${i}`)
  if (el) {
    el.classList.add('active')
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  if (seekVideo) video.currentTime = segments[i].start

  // Reset dictation
  wordStates = buildWordStates(segments[i])
  wordIdx = 0
  firstLetterMode = false
  showAllMode = false
  document.getElementById('btn-first-letter').textContent = 'Chữ cái đầu'
  document.getElementById('btn-show-all').textContent = 'Hiện tất cả'
  document.getElementById('dict-input').value = ''
  document.getElementById('match-label').textContent = ''
  renderWordGrid()

  document.getElementById('seg-counter').textContent = `${i + 1} / ${segments.length}`
  document.getElementById('dict-input').focus()
}

function prevSeg() { goTo(cur - 1) }
function nextSeg() { goTo(cur + 1) }

function replaySeg() {
  video.currentTime = segments[cur].start
  video.play()
}

// ── Word-grid dictation ───────────────────────────────────

function buildWordStates(seg) {
  return seg.text.trim().split(/\s+/).map(ref => ({
    ref,
    len: ref.length,
    status: 'pending',
    userInput: ''
  }))
}

function renderWordGrid() {
  const grid = document.getElementById('word-grid')
  grid.innerHTML = wordStates.map((w, i) => {
    if (w.status === 'ok') {
      return `<span class="wchip ok">${escHtml(w.ref)}</span>`
    }
    if (w.status === 'fail') {
      return `<span class="wchip fail" title="Bạn gõ: ${escAttr(w.userInput)}">${escHtml(w.ref)}</span>`
    }
    if (w.status === 'skip') {
      return `<span class="wchip skip">${escHtml(w.ref)}</span>`
    }
    // pending — show dots, first-letter hint, or full word
    const isCurrent = i === wordIdx
    const display = showAllMode
      ? escHtml(w.ref)
      : firstLetterMode
        ? escHtml(w.ref[0] + '•'.repeat(Math.max(0, w.len - 1)))
        : '•'.repeat(w.len)
    return `<span class="wchip pending${isCurrent ? ' current' : ''}">${display}</span>`
  }).join('')
}

function onInputChange(e) {
  const val = e.target.value
  if (val.endsWith(' ')) {
    const typed = val.trim()
    e.target.value = ''
    submitWord(typed)
  }
}

function onInputKey(e) {
  if (e.key === 'Enter') {
    const typed = document.getElementById('dict-input').value.trim()
    document.getElementById('dict-input').value = ''
    submitWord(typed)
  }
}

function submitWord(typed) {
  if (wordIdx >= wordStates.length) return

  const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const w = wordStates[wordIdx]

  if (!typed) {
    w.status = 'skip'
    w.userInput = ''
  } else {
    w.userInput = typed
    w.status = norm(typed) === norm(w.ref) ? 'ok' : 'fail'
  }
  wordIdx++

  renderWordGrid()

  if (wordIdx >= wordStates.length) {
    finishSegment()
  } else {
    updateMatchLabel()
  }
}

function finishSegment() {
  const ok   = wordStates.filter(w => w.status === 'ok').length
  const fail = wordStates.filter(w => w.status === 'fail').length
  const skip = wordStates.filter(w => w.status === 'skip').length
  const pct  = Math.round(ok / wordStates.length * 100)

  document.getElementById('match-label').textContent = `Khớp: ${pct}%`

  // Record result for this segment (overwrite if retried)
  segmentResults.set(cur, { ok, fail, skip })

  if (pct === 100) {
    doneSets.add(cur)
    const tseg = document.getElementById(`tseg-${cur}`)
    if (tseg) {
      tseg.classList.add('done')
      tseg.classList.remove('active')  // fix: remove active highlight when done
      tseg.querySelector('.ts-text')?.classList.remove('ts-blur')
    }
    updateStats()
  }

  if (autoContinue && cur + 1 < segments.length) {
    setTimeout(() => {
      goTo(cur + 1)
      video.play()
    }, 800)
  }

  // Show summary once when all segments have been attempted
  if (!summaryShown && segmentResults.size === segments.length) {
    summaryShown = true
    const delay = (autoContinue && cur + 1 < segments.length) ? 1000 : 400
    setTimeout(showScoreSummary, delay)
  }
}

function setSpeed(val) {
  video.playbackRate = parseFloat(val)
  document.querySelectorAll('#speed-group button').forEach(btn => {
    btn.classList.toggle('btn-active', parseFloat(btn.textContent) === parseFloat(val))
  })
}

function toggleAutoContinue() {
  autoContinue = !autoContinue
  const btn = document.getElementById('btn-auto')
  btn.classList.toggle('btn-active', autoContinue)
}

function updateMatchLabel() {
  const checked = wordStates.filter(w => w.status !== 'pending')
  if (!checked.length) { document.getElementById('match-label').textContent = ''; return }
  const ok  = checked.filter(w => w.status === 'ok').length
  const pct = Math.round(ok / wordStates.length * 100)
  document.getElementById('match-label').textContent = `Khớp: ${pct}%`
}

// ── Hint controls ─────────────────────────────────────────

function toggleFirstLetter() {
  firstLetterMode = !firstLetterMode
  document.getElementById('btn-first-letter').textContent =
    firstLetterMode ? 'Ẩn chữ đầu' : 'Chữ cái đầu'
  renderWordGrid()
}

function toggleShowAll() {
  showAllMode = !showAllMode
  document.getElementById('btn-show-all').textContent = showAllMode ? 'Ẩn tất cả' : 'Hiện tất cả'
  renderWordGrid()
}

// ── Score summary ─────────────────────────────────────────

function showScoreSummary() {
  let totalOk = 0, totalFail = 0, totalSkip = 0
  segmentResults.forEach(r => {
    totalOk  += r.ok
    totalFail += r.fail
    totalSkip += r.skip
  })
  const total = totalOk + totalFail + totalSkip
  const pct   = total > 0 ? Math.round(totalOk / total * 100) : 0

  const gradeMap = [
    [95, 'S', '#f59e0b'],
    [85, 'A', '#22c55e'],
    [70, 'B', '#6366f1'],
    [55, 'C', '#f97316'],
    [0,  'D', '#ef4444'],
  ]
  const [, letter, color] = gradeMap.find(([min]) => pct >= min)

  const grade = document.getElementById('score-grade')
  grade.textContent = letter
  grade.style.setProperty('--grade-color', color)

  document.getElementById('score-pct').textContent  = `${pct}%`
  document.getElementById('sc-ok').textContent      = totalOk
  document.getElementById('sc-fail').textContent    = totalFail
  document.getElementById('sc-skip').textContent    = totalSkip
  document.getElementById('sc-segs').textContent    = `${doneSets.size}/${segments.length}`

  document.getElementById('score-modal').style.display = 'flex'
}

function closeScoreModal() {
  document.getElementById('score-modal').style.display = 'none'
}

// ── Tabs ─────────────────────────────────────────────────

function switchTab(tab) {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tab)
  })
  document.getElementById('tab-transcript').style.display = tab === 'transcript' ? 'flex' : 'none'
  document.getElementById('tab-history').style.display    = tab === 'history'    ? 'flex' : 'none'
  if (tab === 'history') loadHistory()
}

function renderHistoryItem(item) {
  return `
    <div class="hitem" onclick="loadFromHistory('${escAttr(item.url)}', '${item.vid}')">
      <img class="h-thumb" src="https://img.youtube.com/vi/${item.vid}/mqdefault.jpg"
           onerror="this.style.display='none'" loading="lazy">
      <div class="h-info">
        <div class="h-title">${escHtml(item.title || item.vid)}</div>
        <div class="h-meta">${item.segmentCount} câu · ${fmtDate(item.processedAt)}</div>
      </div>
      <button class="h-delete" title="Xoá video" onclick="event.stopPropagation(); deleteVideo('${item.vid}')">✕</button>
    </div>
  `
}

async function deleteVideo(vid) {
  if (!confirm('Xoá video này? File mp4 và transcript sẽ bị xoá.')) return
  try {
    const res = await fetch(`/api/history/${vid}`, { method: 'DELETE' })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(`HTTP ${res.status}: ${body.error || 'unknown'}`)
    }
    loadHomeHistory()
    loadHistory()
  } catch (err) {
    console.error('deleteVideo failed:', err)
    alert(`Xoá thất bại — ${err.message}\n\nThử restart server: Ctrl+C rồi npm start`)
  }
}

async function loadHistory() {
  const list = document.getElementById('history-list')
  list.innerHTML = '<div class="history-empty">Đang tải...</div>'
  try {
    const items = await fetch('/api/history').then(r => r.json())
    if (!items.length) {
      list.innerHTML = '<div class="history-empty">Chưa có video nào</div>'
      return
    }
    list.innerHTML = items.map(item => renderHistoryItem(item)).join('')
  } catch {
    list.innerHTML = '<div class="history-empty">Không tải được lịch sử</div>'
  }
}

async function loadFromHistory(url, vid) {
  showScreen('progress')
  setFill(10)
  try {
    const res = await fetch('/api/process', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, sid: 'hist_' + vid }),
    })
    const data = await res.json()
    if (data.cached) {
      document.getElementById('url-input').value = url
      onDone(data)
    }
  } catch {
    showScreen('home')
  }
}

function fmtDate(ts) {
  const diff = Date.now() - ts
  if (diff < 86400000)   return 'Hôm nay'
  if (diff < 172800000)  return 'Hôm qua'
  const d = new Date(ts)
  return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`
}

// ── Helpers ───────────────────────────────────────────────

function fmt(secs) {
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}

function escAttr(s) {
  return String(s).replace(/"/g, '&quot;')
}
