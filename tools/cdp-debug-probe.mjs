#!/usr/bin/env node
// dsh-client-notify — (b) 链路诊断:抓全量 console + 插件诊断行 + feed 绑定状态。
// 用法: node tools/cdp-debug-probe.mjs <dshPort> <token> [cdpPort]
import { execFile } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [dshPort, token, cdpPort = '9347'] = process.argv.slice(2)
if (!dshPort || !token) { console.error('用法: node cdp-debug-probe.mjs <dshPort> <token> [cdpPort]'); process.exit(2) }

const userDataDir = mkdtempSync(join(tmpdir(), 'chrome-dbg-'))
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
const consoleAll = []
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
  if (msg.method === 'Runtime.consoleAPICalled') {
    const text = (msg.params.args ?? []).map((a) => a.value ?? a.description ?? JSON.stringify(a.preview?.properties?.map((p) => `${p.name}=${p.value}`) ?? '') ?? '').join(' ')
    consoleAll.push(`[${msg.params.type}] ${text.slice(0, 250)}`)
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    consoleAll.push('[exception] ' + String(msg.params?.exceptionDetails?.exception?.description ?? msg.params?.exceptionDetails?.text ?? '').slice(0, 250))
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
  if (r.result?.exceptionDetails !== undefined) return { __error: String(r.result.exceptionDetails.exception?.description ?? 'evaluate failed').slice(0, 200) }
  return r.result?.result?.value
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

await send('Page.navigate', { url: `http://127.0.0.1:${dshPort}/?token=${token}` })
for (let i = 0; i < 60; i++) {
  if (await evaluate(`!!document.querySelector('[data-shell-overlay]')`) === true) break
  await sleep(1000)
}
await sleep(2000)
console.log('=== plugin console lines after boot ===')
console.log(consoleAll.filter((l) => l.includes('xiaoxia-client-notify')).join('\n') || '(none)')

// 授权 + spy
await send('Browser.setPermission', { permission: { name: 'notifications' }, setting: 'granted' })
await evaluate(`(() => {
  const Orig = window.Notification
  window.__notifyLog = []
  const Wrapped = class extends Orig {
    constructor(title, options) { window.__notifyLog.push({ title, body: options?.body ?? '', tag: options?.tag ?? '' }); super(title, options) }
  }
  Object.defineProperty(Wrapped, 'permission', { get: () => Orig.permission })
  Wrapped.requestPermission = Orig.requestPermission?.bind(Orig)
  window.Notification = Wrapped
  return true
})()`)

// 发送:CDP 原生输入管线(insertText 走真实输入事件,不丢)
const focused = await evaluate(`(() => { document.querySelector('[contenteditable="true"]')?.focus(); return !!document.activeElement?.isContentEditable })()`)
console.log('focus:', focused)
await send('Input.insertText', { text: '通知链路诊断:请只回复数字 3。' })
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })

for (let i = 0; i < 20; i++) {
  const state = await evaluate(`JSON.stringify({
    badge: document.querySelector('.dsh-notify-badge')?.dataset?.state ?? null,
    inputLeft: document.querySelector('[contenteditable="true"]')?.textContent?.slice(0, 30) ?? null,
  })`)
  console.log(`t+${i * 2}s`, state)
  const parsed = JSON.parse(state ?? '{}')
  if (parsed.badge === 'idle' && i > 2) break
  await sleep(2000)
}
await sleep(1500)
console.log('=== plugin console lines after send ===')
console.log(consoleAll.filter((l) => l.includes('xiaoxia-client-notify')).join('\n') || '(none)')
console.log('=== notifyLog ===', JSON.stringify(await evaluate(`window.__notifyLog ?? []`)))
console.log('=== state dump ===')
console.log(await evaluate(`JSON.stringify({
  spyAlive: Array.isArray(window.__notifyLog),
  badgeRoot: !!document.getElementById('@xiaoxia/dsh-client-notify/badge-root'),
  badgeEl: document.querySelector('.dsh-notify-badge')?.dataset?.state ?? null,
  badgeStyle: !!document.querySelector('style[data-plugin="@xiaoxia/dsh-client-notify"]'),
  overlay: !!document.querySelector('[data-shell-overlay]'),
  toastRoot: !!document.getElementById('@xiaoxia/dsh-client-notify/toast-root'),
  badgeRootHtml: document.getElementById('@xiaoxia/dsh-client-notify/badge-root')?.innerHTML?.slice(0, 200) ?? null,
  bodyChildren: [...document.body.children].map((el) => el.id || el.tagName + '.' + String(el.className).slice(0, 30)).slice(0, 12),
})`))
console.log('=== all console (last 15) ===')
console.log(consoleAll.slice(-15).join('\n'))
cleanup()
process.exit(0)
