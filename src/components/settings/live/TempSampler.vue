<template>
  <div class="ts-wrap" :class="{ 'is-dark': dark }">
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

const props = defineProps({
  temp: { type: Number, default: 0.7 },
  accent: { type: String, default: '#1D4ED8' },
  dark: { type: Boolean, default: false },
})

const cvRef = ref(null)
const BINS = 16
let bins = new Array(BINS).fill(0)
let total = 0
let raf = 0
let ro = null
let falling = []
const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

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

  const padX = 10, topY = 12, bottomY = h - 14
  const plotW = w - padX * 2
  const plotH = bottomY - topY
  const sigma = sigmaOf(props.temp)
  const peakRatio = peakRatioNow()
  const maxP = Math.max(...Array.from({ length: BINS }, (_, i) => gaussN((i + 0.5) / BINS, sigma)))

  // 直方图（与曲线同包络）
  const binW = plotW / BINS
  ctx.fillStyle = props.accent
  for (let i = 0; i < BINS; i++) {
    const binCurveShare = gaussN((i + 0.5) / BINS, sigma) / maxP
    const hRatio = total ? Math.min(1.05, (bins[i] / (total * (maxP / (BINS * 1.35)))) * peakRatio * 0.62) : 0
    const idealRatio = binCurveShare * peakRatio
    void hRatio
    void idealRatio
    // 用实际计数与期望均值混合，让柱形既稳定又跟手
    const expectedCount = total * (gaussN((i + 0.5) / BINS, sigma) / (sigma * Math.sqrt(2 * Math.PI))) * (1 / BINS)
    const scalePx = (binCurveShare * peakRatio * plotH) / Math.max(1, expectedCount)
    const bh = Math.min(plotH, bins[i] * scalePx)
    ctx.globalAlpha = props.dark ? 0.34 : 0.2
    ctx.fillRect(padX + i * binW + 2, bottomY - bh, binW - 4, bh)
  }
  ctx.globalAlpha = 1

  // 基线
  ctx.strokeStyle = props.dark ? '#3a414d' : '#cbd5e1'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(padX, bottomY + 0.5)
  ctx.lineTo(w - padX, bottomY + 0.5)
  ctx.stroke()

  // 曲线
  ctx.beginPath()
  for (let px = 0; px <= plotW; px += 2) {
    const x = px / plotW
    const y = bottomY - gaussN(x, sigma) * peakRatio * plotH
    if (px === 0) ctx.moveTo(padX + px, y)
    else ctx.lineTo(padX + px, y)
  }
  ctx.strokeStyle = props.accent
  ctx.lineWidth = 2.4
  ctx.stroke()
  ctx.lineTo(padX + plotW, bottomY)
  ctx.lineTo(padX, bottomY)
  ctx.closePath()
  ctx.globalAlpha = props.dark ? 0.14 : 0.09
  ctx.fill()
  ctx.globalAlpha = 1

  // 落点
  ctx.fillStyle = props.accent
  for (const p of falling) {
    ctx.globalAlpha = Math.max(0, 1 - p.t * 0.7)
    ctx.beginPath()
    ctx.arc(padX + p.x * plotW, p.y0 + (bottomY - p.y0) * p.t, 2.3, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
  void ts
}

function tick() {
  const cv = cvRef.value
  if (!cv) return
  const w = cv.clientWidth, h = cv.clientHeight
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
  draw(0)
}

onMounted(() => {
  seedExpected()
  ro = new ResizeObserver(() => draw(performance.now()))
  if (cvRef.value) ro.observe(cvRef.value)
  if (reduced) renderStatic()
  else raf = requestAnimationFrame(tick)
})

watch(() => [props.temp, props.accent, props.dark], () => {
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
.ts-foot { display: flex; justify-content: space-between; font-size: 12px; color: #4b5563; }
.ts-mid { font-weight: 600; color: #1f2937; font-variant-numeric: tabular-nums; }
.ts-wrap.is-dark .ts-foot { color: #aeb5c2; }
.ts-wrap.is-dark .ts-mid { color: #eceef2; }
</style>
