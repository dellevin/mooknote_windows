// mpv 全屏原生控制窗：独立轻量页面，不挂 Vue/路由。
// 状态来自 window.mook.mpv.onStatus 广播；操作复用既有 mpv:* IPC，
// 上一项/下一项/退出全屏/鼠标唤醒经专用通道转发回播放器主窗口。
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T

const seek = $<HTMLInputElement>('seek')
const volume = $<HTMLInputElement>('volume')
const cur = $('cur')
const dur = $('dur')
const playBtn = $('play')
const playIcon = $('playIcon')
const muteBtn = $('mute')
const muteIcon = $('muteIcon')
const titleEl = $('title')

const ICON_PAUSE =
  '<rect x="7.5" y="5" width="3.4" height="14" rx="1.3" /><rect x="13.1" y="5" width="3.4" height="14" rx="1.3" />'
const ICON_PLAY = '<path d="m9 7 8 5-8 5z" />'
const ICON_VOL = '<path d="M5 10v4h4l4 3V7l-4 3zM16 9a4 4 0 0 1 0 6" />'
const ICON_MUTE = '<path d="M5 10v4h4l4 3V7l-4 3zM17 9l4 6M21 9l-4 6" />'

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00'
  const s = Math.floor(sec % 60)
  const m = Math.floor((sec / 60) % 60)
  const h = Math.floor(sec / 3600)
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

let duration = 0
let muted = false
let dragging = false

// mpv 状态广播：position/duration/paused/volume/fileName
window.mook.mpv.onStatus((status) => {
  const s = status as { position: number; duration: number; paused: boolean; volume: number; fileName: string }
  duration = s.duration || 0
  dur.textContent = formatTime(duration)
  if (!dragging) {
    cur.textContent = formatTime(s.position)
    const pct = duration > 0 ? (s.position / duration) * 100 : 0
    seek.value = String(pct)
    seek.style.setProperty('--played', `${pct}%`)
  }
  playIcon.innerHTML = s.paused ? ICON_PLAY : ICON_PAUSE
  const v01 = Math.max(0, Math.min(1, s.volume / 100))
  volume.value = String(v01)
  volume.style.setProperty('--vol', `${v01 * 100}%`)
  if (s.fileName) titleEl.textContent = s.fileName.split(/[\\/]/).pop() || s.fileName
})

// 进度：拖动时只更新本地显示，松手才发 seek，避免被状态回写打架
seek.addEventListener('input', () => {
  dragging = true
  const pct = Number(seek.value)
  seek.style.setProperty('--played', `${pct}%`)
  cur.textContent = formatTime((duration * pct) / 100)
})
seek.addEventListener('change', () => {
  const pct = Number(seek.value)
  if (duration > 0) void window.mook.mpv.seek((duration * pct) / 100, 'absolute')
  dragging = false
})

playBtn.addEventListener('click', () => {
  void window.mook.mpv.toggle()
})

volume.addEventListener('input', () => {
  const v01 = Number(volume.value)
  volume.style.setProperty('--vol', `${v01 * 100}%`)
  void window.mook.mpv.setVolume(v01)
  if (v01 > 0 && muted) {
    muted = false
    muteIcon.innerHTML = ICON_VOL
    void window.mook.mpv.setMute(false)
  }
})

muteBtn.addEventListener('click', () => {
  muted = !muted
  muteIcon.innerHTML = muted ? ICON_MUTE : ICON_VOL
  void window.mook.mpv.setMute(muted)
})

$('prev').addEventListener('click', () => void window.mook.mpv.controlPrev())
$('next').addEventListener('click', () => void window.mook.mpv.controlNext())
$('exit').addEventListener('click', () => void window.mook.mpv.controlExitFullscreen())

// 模式切换：窗口模式（本地播放嵌入态）没有“退出全屏”语义，隐藏该按钮
window.mook.mpv.onControlMode((mode) => {
  $('exit').style.display = mode === 'windowed' ? 'none' : ''
})

// 鼠标活动 → 通知主窗口保持控制条显示（自动隐藏计时器在主窗口侧）
const wake = (): void => void window.mook.mpv.controlMouseMove()
document.addEventListener('mousemove', wake)
document.addEventListener('mousedown', wake)
