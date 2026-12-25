<template>
  <div class="wwb">
    <div class="wwb-top">
      <span class="wwb-range">{{ stats.startHM }} – {{ stats.crossDay ? '次日 ' : '' }}{{ stats.nowHM }}</span>
      <span class="wwb-hours">{{ stats.hours.toFixed(1) }}h</span>
    </div>
    <canvas ref="cvRef" class="wwb-canvas" aria-label="工时窗口预览" />
    <div class="wwb-axis">
      <span>00</span><span>06</span><span>12</span><span>18</span><span>24</span>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { state } from '../../../store'
import { workWindowStats } from '../settingsModel'

const cvRef = ref(null)
const clockTick = ref(0)
let clockTimer = null
let raf = 0
let ro = null
const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

function token(name, fallback) {
  const v = typeof document !== 'undefined' ? getComputedStyle(document.documentElement).getPropertyValue(name).trim() : ''
  return v || fallback
}

const stats = computed(() => {
  void clockTick.value
  return workWindowStats(state.config, new Date())
})

function draw(ts = 0) {
  const cv = cvRef.value
  if (!cv) return
  const w = cv.clientWidth
  const h = cv.clientHeight
  if (!w || !h) return
  const dpr = window.devicePixelRatio || 1
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr)
    cv.height = Math.round(h * dpr)
  }
  const ctx = cv.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  const accent = token('--brand-accent', '#0e7a6d')
  const trackCol = token('--surface-subtle', '#f2f4f7')
  const cutCol = token('--surface', '#ffffff')
  const hatchCol = token('--text-muted', '#71717a')
  const cursorCol = token('--brand-text', '#18181b')

  const padX = 2
  const barY = Math.round(h * 0.34)
  const barH = 24
  const spanW = w - padX * 2
  const xOf = (min) => padX + (Math.min(1440, Math.max(0, min)) / 1440) * spanW

  ctx.fillStyle = trackCol
  ctx.beginPath()
  ctx.roundRect(padX, barY, spanW, barH, 5)
  ctx.fill()

  const s = stats.value
  const endForBar = Math.min(1440, s.end)
  if (endForBar > s.start) {
    ctx.save()
    ctx.fillStyle = accent
    ctx.beginPath()
    ctx.roundRect(xOf(s.start), barY, Math.max(3, xOf(endForBar) - xOf(s.start)), barH, 4)
    ctx.fill()
    ctx.restore()
  }

  // 午休重叠扣除块：表面底色 + 斜纹
  const lsX = Math.max(xOf(s.start), xOf(s.ls))
  const leX = Math.min(xOf(endForBar), xOf(s.le))
  if (leX > lsX && endForBar > s.start) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(lsX, barY, leX - lsX, barH)
    ctx.clip()
    ctx.fillStyle = cutCol
    ctx.fillRect(lsX, barY, leX - lsX, barH)
    ctx.strokeStyle = hatchCol
    ctx.lineWidth = 1.4
    for (let x = lsX - barH; x < leX + barH; x += 7) {
      ctx.beginPath()
      ctx.moveTo(x, barY + barH)
      ctx.lineTo(x + barH, barY)
      ctx.stroke()
    }
    ctx.restore()
    ctx.strokeStyle = hatchCol
    ctx.strokeRect(lsX, barY, leX - lsX, barH)
  }

  const pulse = reduced ? 1 : 0.65 + 0.35 * Math.sin(ts / 480)
  ctx.strokeStyle = cursorCol
  ctx.globalAlpha = pulse
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(xOf(s.end), barY - 5)
  ctx.lineTo(xOf(s.end), barY + barH + 5)
  ctx.stroke()
  ctx.globalAlpha = 1

  ctx.fillStyle = hatchCol
  for (const hr of [0, 6, 12, 18, 24]) {
    const x = Math.min(w - 8, Math.max(8, (hr / 24) * w))
    ctx.fillRect(x - 0.5, barY + barH + 5, 1, 4)
  }
}

function loop(ts) {
  draw(ts)
  if (!reduced) raf = requestAnimationFrame(loop)
}

onMounted(() => {
  clockTimer = setInterval(() => { clockTick.value += 1 }, 15000)
  ro = new ResizeObserver(() => draw(performance.now()))
  if (cvRef.value) ro.observe(cvRef.value)
  if (reduced) draw(0)
  else raf = requestAnimationFrame(loop)
})

watch(() => [state.config?.zentao?.workStart, state.config?.zentao?.lunchStart, state.config?.zentao?.lunchEnd, state.ui.theme], () => draw(performance.now()))

onBeforeUnmount(() => {
  if (raf) cancelAnimationFrame(raf)
  if (clockTimer) clearInterval(clockTimer)
  if (ro) ro.disconnect()
})
</script>

<style scoped>
.wwb { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.wwb-top { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.wwb-range { font-size: 13px; color: var(--ink-soft); font-variant-numeric: tabular-nums; }
.wwb-hours { font-size: 22px; font-weight: 700; color: var(--accent-strong); font-variant-numeric: tabular-nums; line-height: 1.1; }
.wwb-canvas { display: block; width: 100%; height: 54px; }
.wwb-axis { display: flex; justify-content: space-between; font-size: 12px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
</style>
