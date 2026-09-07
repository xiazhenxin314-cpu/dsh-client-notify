#!/usr/bin/env node
// dsh-client-notify — CDP 探针：加载 3182 页面，dump composer 候选与插件注入证据。
// 用法: node tools/cdp-probe.mjs <dshPort> <token> [cdpPort]
import { execFile } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [dshPort, token, cdpPort = '9344'] = process.argv.slice(2)
if (!dshPort || !token) { console.error('用法: node cdp-probe.mjs <dshPort> <token> [cdpPort]'); process.exit(2) }

const userDataDir = mkdtempSync(join(tmpdir(), 'chrome-probe-'))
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
const consoleMsgs = []
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
  if (msg.method === 'Runtime.consoleAPICalled' && (msg.params?.type === 'error' || msg.params?.type === 'warning')) {
    consoleMsgs.push(`[${msg.params.type}] ` + (msg.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200))
  }
  if (msg.method === 'Runtime.exceptionThrown') consoleMsgs.push('[exception] ' + String(msg.params?.exceptionDetails?.exception?.description ?? msg.params?.exceptionDetails?.text ?? '').slice(0, 200))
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
  return r.result?.result?.value ?? r.result?.error?.message ?? JSON.stringify(r.result)
}

await send('Page.navigate', { url: `http://127.0.0.1:${dshPort}/?token=${token}` })
await new Promise((r) => setTimeout(r, 2000))

// 等 boot（shell overlay 出现）
for (let i = 0; i < 60; i++) {
  const ready = await evaluate(`!!document.querySelector('[data-shell-overlay]')`)
  if (ready === true) break
  if (i % 10 === 9) console.log(`wait#${i}: ` + await evaluate(`document.title + ' | ' + location.pathname + ' | ' + document.body.innerText.replace(/\\s+/g, ' ').slice(0, 120)`))
  await new Promise((r) => setTimeout(r, 1000))
}
await new Promise((r) => setTimeout(r, 3000))

console.log('=== page state ===')
console.log(await evaluate(`JSON.stringify({
  title: document.title,
  path: location.pathname + location.search,
  cookies: document.cookie.split(';').map((c) => c.trim().split('=')[0]),
  bodyHead: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 200),
  rootChildren: document.getElementById('root')?.children.length ?? -1,
  overlay: !!document.querySelector('[data-shell-overlay]'),
  frame: !!document.querySelector('[class*="frame"]'),
  scripts: document.scripts.length,
})`))

console.log('=== plugin evidence ===')
console.log(await evaluate(`JSON.stringify({
  badgeRoot: !!document.getElementById('@xiaoxia/dsh-client-notify/badge-root'),
  badgeState: document.querySelector('.dsh-notify-badge')?.dataset?.state ?? null,
  badgeStyle: !!document.querySelector('style[data-plugin="@xiaoxia/dsh-client-notify"]'),
  badgeHost: document.getElementById('@xiaoxia/dsh-client-notify/badge-root')?.parentElement?.tagName + '/' + (document.getElementById('@xiaoxia/dsh-client-notify/badge-root')?.parentElement?.hasAttribute('data-shell-overlay') ? 'shell-overlay' : 'body'),
  notifPerm: typeof Notification !== 'undefined' ? Notification.permission : 'no-api',
})`))

console.log('=== composer candidates ===')
console.log(await evaluate(`JSON.stringify({
  textareas: [...document.querySelectorAll('textarea')].map((el) => ({ ph: el.placeholder, cls: (el.className || '').slice(0, 60) })),
  editables: [...document.querySelectorAll('[contenteditable="true"]')].map((el) => ({ tag: el.tagName, cls: (el.className || '').slice(0, 60), ph: el.getAttribute('data-placeholder') ?? el.getAttribute('aria-label') })).slice(0, 5),
  buttons: [...document.querySelectorAll('button')].map((el) => ({ label: el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 20), type: el.type })).filter((b) => /send|发送|提交|submit/i.test(String(b.label) + b.type)).slice(0, 5),
}, null, 1)`))

console.log('=== console errors (first 10) ===')
console.log(consoleMsgs.slice(0, 10).join('\n') || '(none)')
cleanup()
process.exit(0)
