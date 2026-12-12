<template>
  <div class="page work-overview">
    <div class="shelf-interior">
      <el-alert v-if="error || knowledge.data.error" :title="[error, knowledge.data.error].filter(Boolean).join('；')" type="warning" :closable="false">
        <el-button text @click="retry">重试</el-button>
      </el-alert>
      <p v-if="state.projects.loading && !projects.length" role="status">正在加载项目…</p>
      <template v-else-if="projects.length">
        <ProjectBookshelf :projects="projects" :current-id="state.projects.currentId" />
        <div v-if="currentProject" id="shelf-project" class="open-book">
          <section class="project-page" aria-labelledby="shelf-project-name">
            <header class="project-heading">
              <h3 id="shelf-project-name">{{ currentProject.name }}</h3>
              <button type="button" class="book-link" @click="go('projects')">项目详情 <el-icon><TopRight /></el-icon></button>
            </header>
            <div class="project-meta">
              <span v-if="currentProject.description">{{ currentProject.description }}</span>
              <span class="project-status" :data-status="currentProject.status">{{ projectStatusLabel(currentProject.status) }}</span>
            </div>
            <div class="project-actions">
              <button type="button" class="project-action primary" :disabled="!currentProject.localPath" @click="go('terminal')">
                <strong><el-icon><Monitor /></el-icon>打开终端</strong>
                <small>{{ loading ? '读取中…' : terminalError ? '会话状态暂不可用' : `${liveSessions} 个运行会话` }}</small>
              </button>
              <button type="button" class="project-action" @click="reviewOpen = true">
                <strong><el-icon><Notebook /></el-icon>写复盘</strong>
                <small>{{ knowledge.data.error ? '记录暂不可用' : !knowledge.data.loaded ? '读取中…' : `${recordCount} 条知识记录` }}</small>
              </button>
            </div>
            <p v-if="!currentProject.localPath" class="path-hint">
              关联本地目录后即可打开终端。<el-button text @click="$emit('edit-project', currentProject)">关联目录</el-button>
            </p>
          </section>
          <BookshelfReleases :key="currentProject.id" :project="currentProject" :history="history"
            :loading="loading" :error="historyError" @deploy="go('deploy', $event)" />
        </div>
      </template>
      <section v-else class="empty-shelf">
        <h2>先建立项目，再按需接入能力</h2>
        <p>在侧栏「项目」中点击「新建项目」，填写名称即可加入书架。</p>
      </section>
    </div>

    <BookshelfReview v-if="currentProject && reviewOpen" :key="currentProject.id" :project="currentProject"
      :history="history" :loading="loading" :history-error="historyError"
      @closed="reviewOpen = false" @records="go('knowledge')" />
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { state } from '../store'
import { useProjects } from '../composables/useProjects'
import { useWorkOverview } from '../composables/useWorkOverview'
import { useKnowledge } from '../composables/useKnowledge'
import { knowledgeMatches } from '../utils/knowledge'
import { projectStatusLabel } from '../utils/project-context'
import ProjectBookshelf from '../components/ProjectBookshelf.vue'
import BookshelfReleases from '../components/BookshelfReleases.vue'
import BookshelfReview from '../components/BookshelfReview.vue'

const emit = defineEmits(['navigate', 'edit-project'])
const { currentProject } = useProjects()
const { sessions, history, loading, error, historyError, terminalError, refresh } = useWorkOverview(currentProject)
const knowledge = useKnowledge()
const projects = computed(() => [...state.projects.items].sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0)))
const liveSessions = computed(() => sessions.value.filter(row => row.projectId === currentProject.value?.id && !row.exited).length)
const recordCount = computed(() => knowledge.data.records.filter(row => knowledgeMatches(row, { projectId: state.projects.currentId })).length)

onMounted(() => {
  knowledge.load()
})
function retry() {
  if (error.value) refresh()
  if (knowledge.data.error) knowledge.load(true)
}
function go(target, targetId) {
  emit('navigate', { target, projectId: currentProject.value.id, targetId })
}

const reviewOpen = ref(false)
watch(() => currentProject.value?.id, () => { reviewOpen.value = false }, { flush: 'sync' })
</script>

<style scoped>
.work-overview {
  --book-paper: #f5f4ed; --book-ink: #202923; --book-muted: #565e54;
  --book-line: #b9bbb0; --book-line-soft: #ced1c4; --book-hover: #e7eadd; --book-success: #326342;
  container: bookshelf / inline-size; min-width: 0; min-height: 100%; color: var(--book-ink); background: var(--book-paper);
  font: 14px/1.45 var(--el-font-family);
}
:global(:root[data-theme=dark] .work-overview) {
  --book-paper: #202421; --book-ink: #e5e9df; --book-muted: #b8beb2;
  --book-line: #626b61; --book-line-soft: #444c44; --book-hover: #303a31; --book-success: #99ce9a;
}
.shelf-interior { width: min(100%, 1440px); margin: 0 auto; padding: 23px clamp(20px,3.3cqi,49px) 34px; }
.shelf-interior > .el-alert { margin-bottom: 16px; }
.work-overview :deep(button:focus-visible) { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
.work-overview :deep(.book-link) { display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-height: 44px; padding: 0; background: none; border: 0; color: inherit; font: 600 13px var(--el-font-family); white-space: nowrap; cursor: pointer; }
.work-overview :deep(.book-link:hover) { text-decoration: underline; text-underline-offset: 3px; }
.open-book { display: grid; grid-template-columns: minmax(0,.84fr) minmax(0,1.16fr); margin-top: 25px; border-top: 2px solid var(--book-ink); }
.project-page { min-width: 0; padding: 15px clamp(15px,2.8cqi,38px) 0 0; }
.project-heading, .project-meta, .project-actions, .project-action strong, .project-status { display: flex; align-items: center; }
.project-heading { justify-content: space-between; gap: 10px; }
.project-heading h3 { margin: 0; min-width: 0; font: 700 clamp(27px,3.6cqi,48px)/1.1 Inter, Arial, var(--el-font-family); overflow-wrap: anywhere; letter-spacing: -.055em; }
.project-meta { flex-wrap: wrap; gap: 6px 12px; margin: 6px 0 20px; min-height: 24px; color: var(--book-muted); overflow-wrap: anywhere; }
.project-status { gap: 5px; white-space: nowrap; font-size: 12px; }
.project-status::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--book-success); }
.project-status[data-status=paused]::before { background: var(--warning); }
.project-status[data-status=archived]::before { background: var(--text-muted); }
.project-actions { align-items: stretch; gap: 9px; }
.project-action { flex: 1; min-width: 0; display: grid; align-content: center; gap: 5px; min-height: 68px; padding: 10px 13px; border: 1px solid var(--book-line); border-radius: 2px; background: transparent; color: var(--book-ink); text-align: left; cursor: pointer; }
.project-action:hover { background: var(--book-hover); }
.project-action.primary { background: var(--book-ink); color: var(--book-paper); border-color: var(--book-ink); }
.project-action:disabled { opacity: .55; cursor: not-allowed; }
.project-action strong { gap: 8px; font-size: 15px; }
.project-action small { font-size: 12px; color: var(--book-muted); }
.project-action.primary small { color: inherit; opacity: .86; }
.path-hint, .empty-shelf p { color: var(--book-muted); }
.empty-shelf h2 { margin-bottom: 8px; }
@container bookshelf (max-width: 910px) {
  .shelf-interior { padding: 21px 22px 27px; }
  .project-page { padding-right: 18px; }
}
@container bookshelf (max-width: 700px) {
  .shelf-interior { padding: 16px; }
  .open-book { grid-template-columns: minmax(0, 1fr); margin-top: 18px; }
  .project-page { padding: 14px 0 18px; }
  .project-meta { margin-bottom: 12px; }
}
</style>
