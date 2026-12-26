/**
 * 冒烟测试钩子（仅供自动化验证）：入口在窗口与托盘创建后调用，未设置 SMOKE_EXIT_MS 时不做任何事。
 */
const { app, webContents } = require('electron')
const path = require('path')
const fs = require('fs')

function installSmokeHooks(mainWindow) {
  // 冒烟测试钩子（仅供自动化验证）：设置 SMOKE_EXIT_MS 后自动退出，
  // 并将渲染层 error/warning 控制台消息转发到 stdout 以便断言
  if (process.env.SMOKE_EXIT_MS) {
    const wc = mainWindow.webContents
    // 冒烟自动化依赖稳定的 timer/IPC 时序：后台或被遮挡窗口的链式 setTimeout 会被
    // Chromium 强制节流（最严 1 次/分钟），SMOKE_EVAL 的轮询断言会因此失真——
    // 冒烟运行禁用渲染节流，eval 期间保持窗口前台（仅冒烟模式，不影响正常使用）
    wc.setBackgroundThrottling(false)
    if (process.env.SMOKE_EVAL && process.env.SMOKE_HIDDEN !== '1') {
      mainWindow.show()
      mainWindow.focus()
    }
    wc.on('console-message', (_e, level, message) => {
      if (level >= 2) console.log(`[SMOKE][renderer:${level >= 3 ? 'error' : 'warn'}]`, message)
    })
    wc.on('did-fail-load', (_e, code, desc) => console.log('[SMOKE][did-fail-load]', code, desc))
    // 调试用：SMOKE_GUEST_KEY=Escape 时周期性地向 webview guest 注入按键，
    // 验证「焦点在 dsh 页面内按 Esc 退出全屏」（宿主页收不到 guest 的按键）
    if (process.env.SMOKE_GUEST_KEY) {
      const key = process.env.SMOKE_GUEST_KEY
      const startMs = Number(process.env.SMOKE_GUEST_KEY_MS) || 50000
      const times = Number(process.env.SMOKE_GUEST_KEY_TIMES) || 4
      for (let i = 0; i < times; i++) {
        setTimeout(() => {
          try {
            const guests = webContents.getAllWebContents().filter((c) => c.getType() === 'webview')
            for (const guest of guests) {
              guest.sendInputEvent({ type: 'keyDown', keyCode: key })
              guest.sendInputEvent({ type: 'keyUp', keyCode: key })
            }
            console.log('[SMOKE][guest-key]', key, `→ ${guests.length} 个 guest`)
          } catch (err) { console.log('[SMOKE][guest-key-err]', err.message) }
        }, startMs + i * 5000)
      }
    }
    // 点击打开目标视图（SMOKE_VIEW，默认「部署」），验证应用壳与各页面可正常挂载
    setTimeout(() => {
      wc.executeJavaScript(`(() => {
        const items = [...document.querySelectorAll('.el-menu-item')]
        const view = ${JSON.stringify(process.env.SMOKE_VIEW || '部署')}
        const target = items.find((e) => e.textContent.trim() === view)
        if (target) target.click()
        return items.map((e) => e.textContent.trim())
      })()`).then((menu) => console.log('[SMOKE][menu]', JSON.stringify(menu))).catch((e) => console.log('[SMOKE][click-err]', e.message))
    }, Number(process.env.SMOKE_CLICK_MS) || 3000)
    // 调试用：SMOKE_WATCH_MS=间隔 时周期性 dump 内容区根节点 class，观察视图切换过程
    if (process.env.SMOKE_WATCH_MS) {
      const watchTimer = setInterval(() => {
        wc.executeJavaScript(`(() => {
          const kids = [...document.querySelectorAll('.content-area > *')]
          return kids.map((k) => k.className)
        })()`).then((c) => console.log('[SMOKE][watch]', JSON.stringify(c))).catch(() => {})
      }, Number(process.env.SMOKE_WATCH_MS))
      watchTimer.unref?.()
    }
    // 调试用：SMOKE_EVAL=表达式 时在渲染层执行并打印结果（端到端验证 IPC 链路用）
    if (process.env.SMOKE_EVAL) {
      setTimeout(() => {
        // eval-start 打点：结果行缺失时用于区分「未开始执行」与「执行未返回」
        console.log('[SMOKE][eval-start]', new Date().toISOString())
        wc.executeJavaScript(`(${process.env.SMOKE_EVAL})`).then((r) => console.log('[SMOKE][eval]', JSON.stringify(r))).catch((e) => console.log('[SMOKE][eval-err]', e.message))
      }, Number(process.env.SMOKE_EVAL_MS) || 4000)
    }
    // 渲染进程异常（崩溃/无响应）在自动化里必须可见，否则表现为「eval 结果凭空消失」
    wc.on('render-process-gone', (_e, details) => console.log('[SMOKE][render-gone]', JSON.stringify(details)))
    mainWindow.on('unresponsive', () => console.log('[SMOKE][unresponsive]'))
    if (process.env.SMOKE_SCREENSHOT_PATH) {
      setTimeout(async () => {
        try {
          const output = path.resolve(process.env.SMOKE_SCREENSHOT_PATH)
          fs.mkdirSync(path.dirname(output), { recursive: true })
          if (process.env.SMOKE_HIDDEN !== '1') {
            mainWindow.show()
            mainWindow.focus()
          }
          const domInfo = await wc.executeJavaScript(`(() => {
            const root = document.querySelector('.content-area > *')
            // 页面标题：工具页（终端工作台 / Harness）把标题栏投递到了顶栏，一并查
            return { content: root ? root.className : '(empty)', title: document.querySelector('.content-area h1, .content-area .page-title, .app-topbar h1')?.textContent || '' }
          })()`).catch(() => null)
          if (domInfo) console.log('[SMOKE][dom]', JSON.stringify(domInfo))
          const image = await wc.capturePage()
          if (image.isEmpty()) throw new Error('渲染截图为空')
          fs.writeFileSync(output, image.toPNG())
          console.log('[SMOKE][screenshot]', output)
        } catch (err) {
          console.log('[SMOKE][screenshot-err]', err.message)
        }
      }, Number(process.env.SMOKE_SHOT_MS) || 4500)
    }
    setTimeout(() => app.quit(), Number(process.env.SMOKE_EXIT_MS) || 8000)
  }
}

module.exports = { installSmokeHooks }
