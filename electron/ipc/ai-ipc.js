/** AI 对话、连接测试与模型列表的 IPC。 */
const { ipcMain } = require('electron')
const store = require('../store')
const aiService = require('../ai-service')

function registerAiIpc() {
  // 请求标识隔离并发对话，结构化建议和普通聊天均可按请求停止。
  // 安全：明文 API Key 由主进程从 store 解析（getApiKey），渲染层不持有、也不接收
  const aiControllers = new WeakMap()
  ipcMain.handle('ai:chat', async (e, payload) => {
    const { messages, opts } = payload || {}
    const wc = e.sender
    const cfg = store.load()
    const requestId = typeof opts?.requestId === 'string' ? opts.requestId : ''
    let requests = aiControllers.get(wc)
    if (!requests) { requests = new Map(); aiControllers.set(wc, requests) }
    requests.get(requestId)?.abort()
    const controller = new AbortController()
    requests.set(requestId, controller)
    try {
      const input = {
        baseUrl: (opts && opts.baseUrl) || cfg.ai.baseUrl,
        apiKey: store.getApiKey(), // 忽略渲染层传入的 Key
        model: (opts && opts.model) || cfg.ai.model,
        messages,
        signal: controller.signal,
      }
      if (opts?.responseFormat === 'json') {
        const { text, finishReason } = await aiService.complete({
          ...input, temperature: 0, maxTokens: 8192, responseFormat: 'json',
        })
        return { ok: true, text, finishReason }
      }
      const full = await aiService.chat({
        ...input,
        temperature: opts && opts.temperature !== undefined ? opts.temperature : cfg.ai.temperature,
        onDelta: (text) => {
          if (requests.get(requestId) !== controller || controller.signal.aborted) return
          try { wc.send('ai:chatDelta', requestId ? { requestId, text } : text) } catch { /* noop */ }
        },
      })
      return { ok: true, text: full }
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') return { ok: false, aborted: true, error: '' }
      return { ok: false, error: (err && err.message) || String(err) }
    } finally {
      if (requests.get(requestId) === controller) requests.delete(requestId)
      if (!requests.size) aiControllers.delete(wc)
    }
  })
  ipcMain.handle('ai:stop', (e, requestId) => {
    const requests = aiControllers.get(e.sender)
    if (typeof requestId === 'string') requests?.get(requestId)?.abort()
    else for (const controller of requests?.values() || []) controller.abort()
    return true
  })
  ipcMain.handle('ai:test', async (_e, opts) => {
    const o = opts || {}
    try {
      return await aiService.test({
        baseUrl: o.baseUrl,
        apiKey: o.apiKey || store.getApiKey(o.profileId), // 允许测试未保存的新 Key
        model: o.model,
      })
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('ai:models', async (_e, opts) => {
    const o = opts || {}
    try {
      const models = await aiService.listModels({
        baseUrl: o.baseUrl,
        apiKey: o.apiKey || store.getApiKey(o.profileId),
      })
      return { ok: true, models }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
}

module.exports = { registerAiIpc }
