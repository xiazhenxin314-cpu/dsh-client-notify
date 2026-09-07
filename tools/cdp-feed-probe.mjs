#!/usr/bin/env node
// dsh-client-notify — (b) 信号源诊断:当前会话 binding.session.eventSource 结构。
// 用法: node tools/cdp-feed-probe.mjs <dshPort> <token> [cdpPort]
import { execFile } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [dshPort, token, cdpPort = '9346'] = process.argv.slice(2)
if (!dshPort || !token) { console.error('用法: node cdp-feed-probe.mjs <dshPort> <token> [cdpPort]'); process.exit(2) }

const userDataDir = mkdtempSync(join(tmpdir(), 'chrome-feed-probe-'))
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
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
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
  if (r.result?.exceptionDetails !== undefined) return { __error: String(r.result.exceptionDetails.exception?.description ?? 'evaluate failed').slice(0, 300) }
  return r.result?.result?.value
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

await send('Page.navigate', { url: `http://127.0.0.1:${dshPort}/?token=${token}` })
for (let i = 0; i < 60; i++) {
  if (await evaluate(`!!document.querySelector('[data-shell-overlay]')`) === true) break
  await sleep(1000)
}
await sleep(2000)

// 一次性钩住:记录每次 reconcile 时 current 对应的 binding 链路形态
const hook = await evaluate(`(() => {
  window.__feedDiag = []
  const seen = new Set()
  window.__feedDiagTimer = setInterval(() => {
    try {
      const rootAny = window.__cordisRootCtx
      // 从插件侧不可达 ctx,改走全局会话服务:官方 store 不可直接进;改为只记录 DOM 侧事实
    } catch {}
  }, 500)
  return 'hooked-noctx'
})()`)
console.log('hook:', hook)

// 直接发一条消息,并在发送后立刻高频采样事件窗口尾部(从轨迹 DOM 侧观察)
const typed = await evaluate(`(() => {
  const input = document.querySelector('[contenteditable="true"]')
  if (input === null) return 'no-input'
  input.focus()
  document.execCommand('insertText', false, 'feed 诊断：请只回复数字 2。')
  const btn = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Send message')
  btn?.click()
  return 'sent'
})()`)
console.log('send:', typed)

for (let i = 0; i < 40; i++) {
  const state = await evaluate(`(() => {
    const badge = document.querySelector('.dsh-notify-badge')?.dataset?.state
    const convRows = document.querySelectorAll('[class*="conversation"] [class*="row"], [class*="bubble"], [class*="message"]').length
    const bodyTail = document.body.innerText.replace(/\\s+/g, ' ').slice(-80)
    return badge + ' | rows=' + convRows + ' | …' + bodyTail
  })()`)
  console.log(`t+${i}s`, state)
  if (String(state).includes('idle') && i > 3) break
  await sleep(1000)
}
cleanup()
process.exit(0)
