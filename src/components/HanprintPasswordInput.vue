<template>
  <div @keydown.esc="hide" @focusout="onFocusOut">
    <el-input
      style="width: 100%"
      :model-value="preview || modelValue"
      :readonly="!!preview"
      :type="visible ? 'text' : 'password'"
      autocomplete="new-password"
      aria-label="汉印密码"
      :placeholder="account.pwdConfigured ? '••••••（留空保持不变，输入新密码替换）' : '汉印平台密码（未配置）'"
      @update:model-value="value => !preview && emit('update:modelValue', value)"
    >
      <template #suffix>
        <el-button
          v-if="modelValue || account.pwdConfigured"
          link
          data-hanprint-eye
          :aria-label="label"
          :title="label"
          :aria-pressed="visible"
          :aria-busy="pending"
          @click.stop="toggle"
        >
          <el-icon v-if="pending" class="is-loading"><Loading /></el-icon>
          <el-icon v-else-if="visible"><Hide /></el-icon>
          <el-icon v-else><View /></el-icon>
        </el-button>
      </template>
    </el-input>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'

const props = defineProps({ modelValue: String, account: { type: Object, required: true } })
const emit = defineEmits(['update:modelValue'])
// 预览只用于只读显示，不能进入保存或测试连接用的新密码输入。
const preview = ref('')
const showDraft = ref(false)
const pending = ref(false)
const visible = computed(() => !!preview.value || showDraft.value)
const label = computed(() => visible.value ? '隐藏汉印密码' : props.modelValue ? '显示新密码' : '查看已保存的汉印密码')
let request = 0
let timer

function hide() {
  request++
  clearTimeout(timer)
  preview.value = ''
  showDraft.value = false
  pending.value = false
}

function onFocusOut(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) hide()
}

async function toggle(event) {
  if (visible.value || pending.value) return hide()
  if (props.modelValue) {
    showDraft.value = true
    return
  }
  if (!props.account.pwdConfigured) return
  event.currentTarget.focus({ preventScroll: true })
  const id = ++request
  pending.value = true
  try {
    const result = await window.gitReport.showHanprintPassword()
    if (id !== request) return
    if (!result?.ok || !result.password) {
      ElMessage.error(result?.error || '无法显示已保存的汉印密码')
      return
    }
    preview.value = result.password
    timer = setTimeout(hide, 15000)
  } catch {
    if (id === request) ElMessage.error('无法显示已保存的汉印密码')
  } finally {
    if (id === request) pending.value = false
  }
}

watch([
  () => !!props.modelValue, () => props.account.pwdConfigured,
  () => props.account.baseUrl, () => props.account.clientId, () => props.account.account,
], hide, { flush: 'sync' })
onMounted(() => {
  window.addEventListener('blur', hide)
  document.addEventListener('visibilitychange', hide)
})
onBeforeUnmount(() => {
  hide()
  window.removeEventListener('blur', hide)
  document.removeEventListener('visibilitychange', hide)
})
</script>
