<template>
  <div class="wwb" :class="{ 'is-dark': dark }">
    <div class="wwb-top">
      <span class="wwb-range">上班 {{ stats.startHM }} – {{ stats.crossDay ? '次日 ' : '' }}{{ stats.nowHM }}</span>
      <span class="wwb-hours" :style="{ color: accent }">{{ stats.hours.toFixed(1) }}h</span>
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
import { workWindowStats } from '../themeModel'

const props = defineProps({
  dark: { type: Boolean, default: false },
  accent: { type: String, default: '#1D4ED8' },
})

const cvRef = ref(null)
const clockTick = ref(0)
let clockTimer = null
let raf = 0
let ro = null
const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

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

  const padX = 2
  const barY = Math.round(h * 0.36)
  const barH = 24
  const spanW = w - padX * 2
  const xOf = (min) => padX + (Math.min(1440, Math.max(0, min)) / 1440) * spanW

  ctx.fillStyle = props.dark ? '#272b33' : '#e8ecf2'
  ctx.beginPath()
  ctx.roundRect(padX, barY, spanW, barH, 5)
  ctx.fill()

  const s = stats.value
  const endForBar = Math.min(1440, s.end)
  if (endForBar > s.start) {
    ctx.save()
    ctx.fillStyle = props.accent
    ctx.globalAlpha = 0.85
    ctx.beginPath()
    ctx.roundRect(xOf(s.start), barY, Math.max(3, xOf(endForBar) - xOf(s.start)), barH, 4)
    ctx.fill()
    ctx.restore()
  }

  // 午休重叠扣除块画成镂空底 + 斜线
  const lsX = Math.max(xOf(s.start), xOf(s.ls))
  const leX = Math.min(xOf(endForBar), xOf(s.le))
  if (leX > lsX && endForBar > s.start) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(lsX, barY, leX - lsX, barH)
    ctx.clip()
    ctx.fillStyle = props.dark ? '#1a1c20' : '#ffffff'
    ctx.fillRect(lsX, barY, leX - lsX, barH)
    ctx.strokeStyle = props.dark ? '#4a5160' : '#94a3b8'
    ctx.lineWidth = 1.5
    for (let x = lsX - barH; x < leX + barH; x += 7) {
      ctx.beginPath()
      ctx.moveTo(x, barY + barH)
      ctx.lineTo(x + barH, barY)
      ctx.stroke()
    }
    ctx.restore()
    ctx.strokeStyle = props.dark ? '#5b6475' : '#64748b'
    ctx.strokeRect(lsX, barY, leX - lsX, barH)
  }

  // 当前时刻游标缓慢呼吸
  const pulse = reduced ? 1 : 0.65 + 0.35 * Math.sin(ts / 480)
  ctx.strokeStyle = props.dark ? '#eceef2' : '#161a21'
  ctx.globalAlpha = pulse
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(xOf(s.end), barY - 6)
  ctx.lineTo(xOf(s.end), barY + barH + 6)
  ctx.stroke()
  ctx.globalAlpha = 1

  ctx.fillStyle = props.dark ? '#aeb5c2' : '#475569'
  ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif'
  ctx.textAlign = 'center'
  const marks = [0, 6, 12, 18, 24]
  marks.forEach((hr, i) => {
    const x = Math.min(w - 8, Math.max(8, (hr / 24) * w))
    ctx.fillRect(x - 0.5, barY + barH + 5, 1, 5)
    void i
  })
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

watch(() => [state.config?.zentao?.workStart, state.config?.zentao?.lunchStart, state.config?.zentao?.lunchEnd, props.dark, props.accent], () => draw(performance.now()))

onBeforeUnmount(() => {
  if (raf) cancelAnimationFrame(raf)
  if (clockTimer) clearInterval(clockTimer)
  if (ro) ro.disconnect()
})
</script>

<style scoped>
.wwb { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.wwb-top { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.wwb-range { font-size: 13px; color: #3f4756; }
.wwb.is-dark .wwb-range { color: #c4cbd7; }
.wwb-hours { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.1; }
.wwb-canvas { display: block; width: 100%; height: 54px; }
.wwb-axis { display: flex; justify-content: space-between; font-size: 12px; color: #475569; }
.wwb.is-dark .wwb-axis { color: #aeb5c2; }
</style>
