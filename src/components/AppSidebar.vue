<template>
  <aside class="app-sidebar">
    <div class="brand-block" data-tauri-drag-region>
      <img :src="APP_ICON_URI" class="brand-mark" alt="" />
      <strong class="brand-text" :aria-hidden="collapsed">Personnel PLM</strong>
    </div>

    <!-- 宽度和文字过渡统一由外壳控制；关闭组件自带折叠，避免标题被卸载。 -->
    <el-menu v-if="modelValue"
      :default-active="modelValue"
      :collapse-transition="false"
      class="app-menu"
      @select="$emit('update:modelValue', $event)"
    >
      <el-menu-item-group v-for="group in groups" :key="group.id" :class="{ 'system-nav-group': group.id === 'system' }">
        <template #title><span class="sidebar-group-label" :aria-hidden="collapsed">{{ group.label }}</span></template>
        <el-tooltip v-for="item in group.items" :key="item.id" :content="item.hint || item.label" :disabled="!collapsed" :trigger="['hover', 'focus']" :trigger-keys="[]" placement="right" :show-after="240" :hide-after="0">
          <el-menu-item :index="item.id" :aria-label="item.hint || item.label" :aria-current="modelValue === item.id ? 'page' : undefined"
            :tabindex="modelValue === item.id ? 0 : -1" @keydown="onItemKeydown">
            <!-- 有后台任务时图标换成转圈：收起侧栏后只剩图标，任务状态仍然看得见 -->
            <el-icon class="nav-ico" :class="{ 'is-loading': item.busy }">
              <component :is="item.busy ? 'Loading' : item.icon" />
            </el-icon>
            <span class="sidebar-item-label" :aria-hidden="collapsed">{{ item.label }}</span>
          </el-menu-item>
        </el-tooltip>
      </el-menu-item-group>
    </el-menu>
    <footer v-if="modelValue" class="app-statusbar">
      <slot />
      <button class="sidebar-toggle" type="button" :title="collapsed ? '展开侧栏' : '收起侧栏'"
        :aria-label="collapsed ? '展开侧栏' : '收起侧栏'" :aria-expanded="!collapsed" @click="$emit('toggle-collapse')">
        <el-icon><Expand v-if="collapsed" /><Fold v-else /></el-icon>
      </button>
    </footer>
  </aside>
</template>

<script setup>
import { computed } from 'vue'
import { hasPlugin, pluginBusy } from '../store'
import { pluginGroups } from '../utils/workspace'
import { APP_ICON_URI } from './settings/appIconData'

defineProps({
  modelValue: { type: String, required: true },
  /** 收起：侧栏只留图标（宽度由外层 .app-shell 的 is-sidebar-collapsed 决定） */
  collapsed: { type: Boolean, default: false },
})
defineEmits(['update:modelValue', 'toggle-collapse'])

const groups = computed(() => [
  ...pluginGroups.map(group => ({
    ...group, items: group.items.filter(item => hasPlugin(item.id)).map(item => {
      const busy = pluginBusy(item.id)
      return { ...item, busy, hint: busy ? `${item.label}（任务进行中）` : item.label }
    }),
  })).filter(group => group.items.length),
  { id: 'system', label: '', items: [
    { id: 'plugins', label: '插件中心', icon: 'Grid' },
    { id: 'settings', label: '设置', icon: 'Setting' },
  ] },
])

function onItemKeydown(event) {
  if (!['Enter', ' ', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  const item = event.currentTarget
  if (event.key === 'Enter' || event.key === ' ') { item.click(); return }
  const items = [...item.closest('.app-menu').querySelectorAll('[role="menuitem"]')]
  const index = items.indexOf(item)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
  items[next]?.focus()
}
</script>
