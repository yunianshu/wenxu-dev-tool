<template>
  <div class="ts-wrap">
    <canvas ref="cvRef" class="ts-canvas" aria-label="温度采样分布演示" />
    <div class="ts-foot">
      <span>0 严谨</span>
      <span class="ts-mid">温度 {{ Number(temp).toFixed(1) }}</span>
      <span>1 发散</span>
    </div>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { state } from '../../../store'

const props = defineProps({
  temp: { type: Number, default: 0.7 },
})

const cvRef = ref(null)
const BINS = 16
let bins = new Array(BINS).fill(0)
let total = 0
let raf = 0
let ro = null
let falling = []
const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

function token(name, fallback) {
  const v = typeof document !== 'undefined' ? getComputedStyle(document.documentElement).getPropertyValue(name).trim() : ''
  return v || fallback
}

function sigmaOf(t) { return 0.04 + Math.min(1, Math.max(0, t)) * 0.23 }
function peakRatioNow() { return 0.9 - Math.min(1, Math.max(0, props.temp)) * 0.3 }
function gaussN(x, sigma) { return Math.exp(-((x - 0.5) ** 2) / (2 * sigma * sigma)) }

function sampleX(sigma) {
  let u = 0
  while (!u) u = Math.random()
  const v = Math.random()
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
  return Math.min(0.99, Math.max(0.01, 0.5 + z * sigma))
}

function seedExpected() {
  const sigma = sigmaOf(props.temp)
  const weights = Array.from({ length: BINS }, (_, i) => gaussN((i + 0.5) / BINS, sigma))
  const sum = weights.reduce((a, b) => a + b, 0)
  total = 240
  bins = weights.map((w) => (w / sum) * total)
}

function draw() {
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

  const isDark = state.ui.theme === 'dark'
  const accent = token(isDark ? '--accent-strong' : '--brand-accent', isDark ? '#72cbb9' : '#0e7a6d')
  const axisColor = token('--line-strong', '#cdd1d8')
  const padX = 10, topY = 12, bottomY = h - 14
  const plotW = w - padX * 2
  const plotH = bottomY - topY
  const sigma = sigmaOf(props.temp)
  const peakRatio = peakRatioNow()
  // 直方图柱（跟随曲线包络）
  const binW = plotW / BINS
  ctx.fillStyle = accent
  for (let i = 0; i < BINS; i++) {
    const binCurveShare = gaussN((i + 0.5) / BINS, sigma)
    const expectedCount = total * (gaussN((i + 0.5) / BINS, sigma) / (sigma * Math.sqrt(2 * Math.PI))) * (1 / BINS)
    const scalePx = (binCurveShare * peakRatio * plotH) / Math.max(1, expectedCount)
    const bh = Math.min(plotH, bins[i] * scalePx)
    ctx.globalAlpha = isDark ? 0.3 : 0.18
    ctx.fillRect(padX + i * binW + 2, bottomY - bh, binW - 4, bh)
  }
  ctx.globalAlpha = 1

  // 基线
  ctx.strokeStyle = axisColor
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(padX, bottomY + 0.5)
  ctx.lineTo(w - padX, bottomY + 0.5)
  ctx.stroke()

  // 分布曲线与浅填充
  ctx.beginPath()
  for (let px = 0; px <= plotW; px += 2) {
    const x = px / plotW
    const y = bottomY - gaussN(x, sigma) * peakRatio * plotH
    if (px === 0) ctx.moveTo(padX + px, y)
    else ctx.lineTo(padX + px, y)
  }
  ctx.strokeStyle = accent
  ctx.lineWidth = 2.3
  ctx.stroke()
  ctx.lineTo(padX + plotW, bottomY)
  ctx.lineTo(padX, bottomY)
  ctx.closePath()
  ctx.globalAlpha = isDark ? 0.12 : 0.08
  ctx.fill()
  ctx.globalAlpha = 1

  // 采样落点
  ctx.fillStyle = accent
  for (const p of falling) {
    ctx.globalAlpha = Math.max(0, 1 - p.t * 0.7)
    ctx.beginPath()
    ctx.arc(padX + p.x * plotW, p.y0 + (bottomY - p.y0) * p.t, 2.2, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

function tick() {
  const cv = cvRef.value
  if (!cv) return
  const h = cv.clientHeight
  const topY = 12, bottomY = h - 14
  const plotH = bottomY - topY
  const sigma = sigmaOf(props.temp)
  const peakRatio = peakRatioNow()
  for (let k = 0; k < 10; k++) {
    const x = sampleX(sigma)
    const b = Math.min(BINS - 1, Math.floor(x * BINS))
    bins[b] += 1
    total += 1
    const yCurve = bottomY - gaussN(x, sigma) * peakRatio * plotH
    falling.push({ x, y0: Math.min(bottomY - 6, Math.max(topY, yCurve - 18)), t: 0 })
  }
  for (const p of falling) p.t += 0.14
  falling = falling.filter((p) => p.t < 1.05)
  if (falling.length > 110) falling = falling.slice(-110)
  draw()
  raf = requestAnimationFrame(tick)
}

function renderStatic() {
  seedExpected()
  falling = []
  draw()
}

onMounted(() => {
  seedExpected()
  ro = new ResizeObserver(() => draw())
  if (cvRef.value) ro.observe(cvRef.value)
  if (reduced) renderStatic()
  else raf = requestAnimationFrame(tick)
})

watch(() => [props.temp, state.ui.theme], () => {
  falling = []
  if (reduced) renderStatic()
})

onBeforeUnmount(() => {
  if (raf) cancelAnimationFrame(raf)
  if (ro) ro.disconnect()
})
</script>

<style scoped>
.ts-wrap { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.ts-canvas { display: block; width: 100%; height: 156px; }
.ts-foot { display: flex; justify-content: space-between; font-size: 12px; color: var(--text-muted); }
.ts-mid { font-weight: 600; color: var(--ink-soft); font-variant-numeric: tabular-nums; }
</style>
