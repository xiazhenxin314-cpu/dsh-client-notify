#!/usr/bin/env node
// dsh-client-notify — CDP e2e 实机冒烟（Node ≥22 原生 WebSocket + Chrome headless）。
// 覆盖：页面加载零 console 错 / 插件样式与徽标注入 / 发送消息→(c) working 徽标→
// (b) 发送回执(Notification spy)/ 完成后 (a) done 通知与 toast / 每轮去重。
// 用法: node tools/e2e-notify-smoke.mjs <dshPort> <token> [cdpPort]
import { execFile } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [dshPort, token, cdpPort = '9345'] = process.argv.slice(2)
if (!dshPort || !token) { console.error('用法: node e2e-notify-smoke.mjs <dshPort> <token> [cdpPort]'); process.exit(2) }

const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

const userDataDir = mkdtempSync(join(tmpdir(), 'chrome-notify-e2e-'))
const chrome = execFile('google-chrome', [
  '--headless=new', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`,
  '--window-size=1280,900', 'about:blank',
])
const cleanup = () => { try { chrome.kill('SIGKILL') } catch {} }
process.on('exit', cleanup)
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('chrome 启动超时')), 15_000)
  const poll = async () => {
    try { await fetch(`http://127.0.0.1:${cdpPort}/json/version`); clearTimeout(t); resolve() } catch { setTimeout(poll, 300) }
  }
  poll()
})

const res = await fetch(`http://127.0.0.1:${cdpPort}/json/new?${new URLSearchParams({ url: 'about:blank' })}`, { method: 'PUT' })
const target = await res.json()
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
let seq = 0
const pending = new Map()
const consoleErrors = []
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
    consoleErrors.push((msg.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300))
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(String(msg.params?.exceptionDetails?.exception?.description ?? msg.params?.exceptionDetails?.text ?? '').slice(0, 300))
  }
}
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++seq
  pending.set(id, resolve)
  ws.send(JSON.stringify({ id, method, params }))
})
await send('Runtime.enable')
await send('Page.enable')
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails !== undefined) return { __error: r.result.exceptionDetails.exception?.description ?? 'evaluate failed' }
  return r.result?.result?.value
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, timeoutMs, intervalMs = 500) => {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const value = await fn()
    if (value) return value
    await sleep(intervalMs)
  }
  return null
}

// 1) 打开页面并等 boot
await send('Page.navigate', { url: `http://127.0.0.1:${dshPort}/?token=${token}` })
const booted = await until(async () => await evaluate(`!!document.querySelector('[data-shell-overlay]')`), 60_000, 1000)
record('页面 boot(overlay 渲染)', booted === true)
await sleep(2000)

// 2) 授予通知权限(CDP),注入 Notification spy 与 toast 记录器
const grant = await send('Browser.setPermission', {
  permission: { name: 'notifications' }, setting: 'granted',
})
record('CDP 授予 Notification 权限', grant.result !== undefined, JSON.stringify(grant.error ?? {}).slice(0, 100))
const spyOk = await evaluate(`(() => {
  const Orig = window.Notification
  const log = []
  const Wrapped = class extends Orig {
    constructor(title, options) { log.push({ title, body: options?.body ?? '', tag: options?.tag ?? '' }); super(title, options) }
  }
  Object.defineProperty(Wrapped, 'permission', { get: () => Orig.permission })
  Wrapped.requestPermission = Orig.requestPermission?.bind(Orig)
  window.Notification = Wrapped
  window.__notifyLog = log
  const toastLog = []
  new MutationObserver((muts) => {
    for (const m of muts) for (const node of m.addedNodes) {
      if (node?.classList?.contains?.('dsh-notify-toast')) toastLog.push(node.textContent ?? '')
    }
  }).observe(document.documentElement, { childList: true, subtree: true })
  window.__toastLog = toastLog
  return typeof window.__notifyLog === 'object'
})()`)
record('注入 Notification spy + toast 记录器', spyOk === true)

// 3) 发送一条测试消息（真实模型调用）
const sent = await evaluate(`(() => {
  const input = document.querySelector('[contenteditable="true"]')
  if (input === null) return 'no-input'
  input.focus()
  document.execCommand('insertText', false, '测试会话提醒插件：请只回复数字 1，不要使用任何工具。')
  return 'typed'
})()`)
if (sent !== 'typed') { record('输入测试消息', false, String(sent)); cleanup(); process.exit(1) }
const clicked = await evaluate(`(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Send message')
  if (btn === undefined) return 'no-button'
  btn.click()
  return 'clicked'
})()`)
record('发送测试消息', clicked === 'clicked', String(sent))

// 4) (c) working 徽标出现
const working = await until(async () => await evaluate(`document.querySelector('.dsh-notify-badge')?.dataset?.state === 'working'`), 30_000, 400)
record('(c) 发送后顶栏徽标进入 working(转圈)', working === true)
const ringShown = working === true && await evaluate(`(() => {
  const badge = document.querySelector('.dsh-notify-badge[data-state="working"]')
  const ring = badge?.querySelector('.dsh-notify-badge-ring')
  return ring !== null && ring !== undefined && getComputedStyle(ring).animationName.includes('spin')
})()`)
record('(c) working 态为旋转圆环动画', ringShown === true)

// 5) (b) 发送回执：桌面通知(spy)或 toast
const sentReceipt = await until(async () => await evaluate(`(() => {
  const n = (window.__notifyLog ?? []).find((e) => (e.tag ?? '').startsWith('dsh-notify-sent-'))
  if (n) return 'notification:' + n.title + ':' + (n.body ?? '').slice(0, 40)
  const t = (window.__toastLog ?? []).find((s) => s.includes('消息已发送'))
  if (t) return 'toast:' + t.slice(0, 40)
  return null
})()`), 20_000, 300)
record('(b) 发送回执产生', typeof sentReceipt === 'string', String(sentReceipt))

// 6) (a) 完成通知 + (c) 徽标回 idle
const done = await until(async () => await evaluate(`(() => {
  const n = (window.__notifyLog ?? []).find((e) => (e.tag ?? '').startsWith('dsh-notify-done-'))
  if (n) return 'notification:' + n.title + ':' + (n.body ?? '')
  const t = (window.__toastLog ?? []).find((s) => s.includes('模型已完成回复'))
  if (t) return 'toast:' + t
  return null
})()`), 180_000, 700)
record('(a) 完成通知产生(通知或前台 toast)', typeof done === 'string', String(done))
const idleAgain = await until(async () => await evaluate(`document.querySelector('.dsh-notify-badge')?.dataset?.state === 'idle' || document.querySelector('.dsh-notify-badge')?.dataset?.state === undefined`), 30_000, 700)
record('(c) 完成后徽标回 idle(隐藏)', idleAgain === true)

// 7) 去重：日志里 done/sent 各至多 1 条
const dedup = await evaluate(`JSON.stringify({
  notify: window.__notifyLog ?? [],
  toast: window.__toastLog ?? [],
})`)
const log = JSON.parse(dedup ?? '{}')
const doneCount = (log.notify ?? []).filter((e) => (e.tag ?? '').startsWith('dsh-notify-done-')).length
  + (log.toast ?? []).filter((s) => s.includes('模型已完成回复')).length
record('(a) 每轮只通知一次(去重)', doneCount === 1, `done 出现 ${doneCount} 次`)

// 8) 全程 console 无与插件相关的错误
const pluginErrors = consoleErrors.filter((e) => /client-notify|ModuleLoader/i.test(e))
record('console 无插件相关错误', pluginErrors.length === 0, pluginErrors.slice(0, 3).join(' | '))
const allErrors = consoleErrors.length
console.log(`(console 错误总数: ${allErrors}${allErrors > 0 ? ' — ' + consoleErrors.slice(0, 3).join(' | ') : ''})`)

const failed = results.filter((r) => !r.pass).length
console.log(`\n== 结果: ${results.length - failed}/${results.length} PASS ==`)
cleanup()
process.exit(failed === 0 ? 0 : 1)
