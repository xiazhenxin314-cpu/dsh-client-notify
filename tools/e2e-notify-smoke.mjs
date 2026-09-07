#!/usr/bin/env node
// dsh-client-notify — CDP e2e 实机冒烟（Node ≥22 原生 WebSocket + Chrome headless）。
// 覆盖：页面加载零 console 错 / favicon 蓝点→绿点 / 完成桌面通知 / 无发送回执、toast、浮层。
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

// 2) 授予通知权限(CDP),注入 Notification spy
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
  return typeof window.__notifyLog === 'object'
})()`)
record('注入 Notification spy', spyOk === true)

// 3) 发送一条测试消息（真实模型调用）
const sent = await evaluate(`(() => {
  const input = document.querySelector('[contenteditable="true"]')
  if (input === null) return 'no-input'
  input.focus()
  document.execCommand('insertText', false, '测试会话提醒插件：请只回复数字 1，不要使用任何工具。')
  return 'typed'
})()`)
if (sent !== 'typed') { record('输入测试消息', false, String(sent)); cleanup(); process.exit(1) }
const idleHref = await evaluate(`document.querySelector('link[rel="icon"]')?.href ?? ''`)
record('初始 favicon(idle)', typeof idleHref === 'string' && idleHref.startsWith('data:image/svg+xml'))
const clicked = await evaluate(`(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Send message')
  if (btn === undefined) return 'no-button'
  btn.click()
  return 'clicked'
})()`)
record('发送测试消息', clicked === 'clicked', String(sent))

// 4) 当前会话进入工作态：favicon 变为蓝点
const working = await until(async () => await evaluate(`(() => {
  const href = document.querySelector('link[rel="icon"]')?.href ?? ''
  return href !== ${JSON.stringify(idleHref)} && decodeURIComponent(href).includes('#4176e6')
})()`), 30_000, 400)
record('发送后 favicon 进入 working(蓝点)', working === true)

// 5) 完成通知：始终是真实桌面通知，且文案/摘要正确
const done = await until(async () => await evaluate(`(() => {
  const n = (window.__notifyLog ?? []).find((e) => (e.tag ?? '').startsWith('dsh-notify-done-'))
  return n ? JSON.stringify(n) : null
})()`), 180_000, 700)
const doneNotification = done === null ? undefined : JSON.parse(done)
record('完成产生桌面通知', doneNotification?.title === '深度求索完成', String(done))
record('完成通知包含会话标题/response 摘要', typeof doneNotification?.body === 'string'
  && doneNotification.body.includes('\n'), doneNotification?.body ?? '')

// 6) 完成态 favicon 为绿点，并保持到用户交互
const finished = await until(async () => await evaluate(`(() => {
  const href = document.querySelector('link[rel="icon"]')?.href ?? ''
  return decodeURIComponent(href).includes('#22c55e')
})()`), 30_000, 500)
record('完成后 favicon 进入 done(绿点)', finished === true)

const beforeInteraction = await evaluate(`document.querySelector('link[rel="icon"]')?.href ?? ''`)
await evaluate(`document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`)
const cleared = await until(async () => await evaluate(`document.querySelector('link[rel="icon"]')?.href !== ${JSON.stringify(beforeInteraction)}`), 10_000, 300)
record('用户交互清除 done favicon', cleared === true)

// 7) 明确没有旧行为，并且每轮只通知一次
const log = JSON.parse(await evaluate(`JSON.stringify({ notify: window.__notifyLog ?? [] })`) ?? '{}')
const doneCount = (log.notify ?? []).filter((e) => (e.tag ?? '').startsWith('dsh-notify-done-')).length
const sentCount = (log.notify ?? []).filter((e) => (e.tag ?? '').startsWith('dsh-notify-sent-')).length
record('每轮完成只通知一次(去重)', doneCount === 1, `done 出现 ${doneCount} 次`)
record('不产生发送回执', sentCount === 0, `sent 出现 ${sentCount} 次`)
record('不注入旧浮层或 toast', await evaluate(`document.querySelector('.dsh-notify-badge,.dsh-notify-toast') === null`) === true)

// 8) 全程 console 无与插件相关的错误
const pluginErrors = consoleErrors.filter((e) => /client-notify|ModuleLoader/i.test(e))
record('console 无插件相关错误', pluginErrors.length === 0, pluginErrors.slice(0, 3).join(' | '))
const allErrors = consoleErrors.length
console.log(`(console 错误总数: ${allErrors}${allErrors > 0 ? ' — ' + consoleErrors.slice(0, 3).join(' | ') : ''})`)

const failed = results.filter((r) => !r.pass).length
console.log(`\n== 结果: ${results.length - failed}/${results.length} PASS ==`)
cleanup()
process.exit(failed === 0 ? 0 : 1)
