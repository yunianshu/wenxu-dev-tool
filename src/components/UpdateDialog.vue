<template>
  <el-dialog
    :model-value="state.dialogVisible"
    title="应用更新"
    width="min(540px, 92vw)"
    append-to-body
    :close-on-click-modal="false"
    :show-close="state.phase !== 'installing'"
    :close-on-press-escape="state.phase !== 'installing'"
    class="app-update-dialog"
    @update:model-value="onVisibleChange"
  >
    <div class="update-body">
      <div class="update-version-row">
        <span class="version-chip">当前 v{{ state.currentVersion }}</span>
        <template v-if="state.version">
          <el-icon class="version-arrow"><ArrowRight /></el-icon>
          <span class="version-chip is-target">新版本 v{{ state.version }}</span>
        </template>
        <el-tag v-if="state.phase === 'ready'" type="success" size="small">已就绪</el-tag>
        <el-tag v-else-if="state.phase === 'up-to-date'" type="success" size="small">已是最新</el-tag>
      </div>

      <div v-if="notesHtml && state.phase !== 'up-to-date'" class="update-notes">
        <div class="notes-title">更新内容</div>
        <div class="notes-markdown" v-html="notesHtml" />
      </div>

      <div v-if="state.phase === 'downloading'" class="update-progress">
        <el-progress :percentage="progressPercent" :indeterminate="!state.total" :show-text="false" />
        <p class="progress-caption">
          <template v-if="state.total">已下载 {{ sizeMb(state.downloaded) }} / {{ sizeMb(state.total) }} MB（{{ progressPercent }}%）</template>
          <template v-else>正在下载更新包…</template>
          <span>关闭窗口不会中断下载</span>
        </p>
      </div>

      <div v-else-if="state.phase === 'ready'" class="update-ready-tip">
        <el-icon><CircleCheckFilled /></el-icon>
        <span>安装包已下载并通过签名校验。重启后将自动完成安装并重新打开应用。</span>
      </div>
      <div v-else-if="state.phase === 'installing'" class="update-ready-tip">
        <el-icon class="is-loading"><Loading /></el-icon>
        <span>正在启动安装程序，请勿重复操作…</span>
      </div>
      <p v-else-if="state.phase === 'up-to-date'" class="update-plain">
        当前应用已是最新版本（v{{ state.currentVersion }}）。
        <span v-if="state.lastCheckedAt">刚刚完成检查。</span>
      </p>
      <p v-else-if="state.phase === 'idle'" class="update-plain">点击下方按钮检查是否有可用的新版本。</p>

      <el-alert v-if="state.error" :title="state.error" type="error" :closable="false" show-icon class="update-alert" />
      <el-alert v-if="state.phase === 'ready' && blockReason" :title="blockReason" type="warning" :closable="false" show-icon class="update-alert" />
    </div>

    <template #footer>
      <div class="update-footer">
        <el-button
          v-if="state.version && (state.phase === 'available' || state.phase === 'error')"
          text
          class="ignore-btn"
          @click="controller.ignoreVersion()"
        >忽略此版本</el-button>
        <div class="footer-actions">
          <template v-if="state.phase === 'up-to-date'">
            <el-button text :loading="false" @click="controller.check({ manual: true })">重新检查</el-button>
            <el-button type="primary" @click="controller.remindLater()">完成</el-button>
          </template>
          <template v-else-if="state.phase === 'idle'">
            <el-button @click="controller.remindLater()">关闭</el-button>
            <el-button type="primary" @click="controller.check({ manual: true })">检查更新</el-button>
          </template>
          <template v-else-if="state.phase === 'checking'">
            <el-button @click="controller.remindLater()">后台检查</el-button>
            <el-button type="primary" loading disabled>正在检查…</el-button>
          </template>
          <template v-else-if="state.phase === 'downloading'">
            <el-button type="primary" plain @click="controller.remindLater()">后台下载</el-button>
          </template>
          <template v-else-if="state.phase === 'installing'">
            <el-button type="primary" loading disabled>正在启动安装…</el-button>
          </template>
          <template v-else-if="state.phase === 'ready'">
            <el-button :disabled="state.phase === 'installing'" @click="controller.remindLater()">稍后提醒我</el-button>
            <el-button type="primary" :disabled="!!blockReason" @click="controller.installAndRestart()">立即重启安装</el-button>
          </template>
          <template v-else>
            <el-button @click="controller.remindLater()">稍后提醒我</el-button>
            <el-button type="primary" @click="runPrimaryAction">
              {{ state.phase === 'error' ? (primaryAction === 'check' ? '重新检查' : '重试下载') : '下载更新' }}
            </el-button>
          </template>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { useAppUpdate } from '../composables/useAppUpdate'

const controller = useAppUpdate()
const { state, blockReason, progressPercent, primaryAction } = controller

const notesHtml = computed(() => {
  if (!state.notes) return ''
  return DOMPurify.sanitize(marked.parse(state.notes, { async: false, gfm: true }))
})

function sizeMb(bytes) {
  return (Number(bytes || 0) / 1024 / 1024).toFixed(1)
}

function onVisibleChange(value) {
  if (!value) controller.remindLater()
  else controller.openDialog()
}

function runPrimaryAction() {
  void controller.runPrimary()
}
</script>

<style scoped>
.update-body { display: flex; flex-direction: column; gap: 12px; }
.update-version-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.version-chip { padding: 4px 10px; border-radius: 6px; background: var(--surface-subtle); font-size: 13px; color: var(--ink-soft); font-weight: 500; }
.version-chip.is-target { background: var(--accent-soft); color: var(--accent-strong); font-weight: 650; }
.version-arrow { color: var(--text-muted); }
.notes-title { font-size: 12px; font-weight: 600; color: var(--text-muted); margin-bottom: 6px; }
.notes-markdown { max-height: 210px; overflow: auto; padding: 10px 14px; border-radius: 8px; background: var(--surface-subtle); font-size: 13px; line-height: 1.7; color: var(--brand-text); }
.notes-markdown :deep(h2), .notes-markdown :deep(h1) { font-size: 14px; margin: 4px 0 8px; }
.notes-markdown :deep(ul) { margin: 0; padding-left: 20px; }
.notes-markdown :deep(li) { margin: 3px 0; }
.notes-markdown :deep(p) { margin: 0 0 6px; }
.update-progress { padding: 12px 14px; border-radius: 8px; background: var(--surface-subtle); }
.progress-caption { display: flex; justify-content: space-between; gap: 10px; margin: 8px 0 0; font-size: 12px; color: var(--text-muted); }
.progress-caption span { white-space: nowrap; }
.update-ready-tip { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px; border-radius: 8px; background: var(--accent-soft); color: var(--accent-strong); font-size: 13px; line-height: 1.6; }
.update-ready-tip .el-icon { margin-top: 3px; flex-shrink: 0; font-size: 16px; }
.update-plain { margin: 0; font-size: 13px; color: var(--text-muted); }
.update-alert { margin: 0; }
.update-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.ignore-btn { color: var(--text-muted); }
.footer-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.footer-actions .el-button + .el-button { margin-left: 0; }
</style>
