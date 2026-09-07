#!/usr/bin/env node
/**
 * dsh-client-notify — client bundle 静态闸门（tsdown 形态，适配自
 * dsh-recall-unread/tools/check-client-bundle.mjs）。
 *
 * 与零构建样板的差异：本插件 client bundle 由 tsdown 产出，自带
 * `var module = { exports: {} }` 前导（factory 只注入 require，bundle 自垫
 * module 脚手架后 return module.exports，bounce 同款）——因此「禁止引用
 * module/exports」检查不适用，改为：
 *   1) vm.Script 解析 client bundle（CJS 语法闸，等价 node --check）；
 *   2) host 入口禁止 default 导出（cordis-plugin-loader unwrapExports 会吞
 *      named 的 inject，闸门 2）；
 *   3) client bundle 禁止 @deepseek-ai 运行时 value import（组合面零依赖：
 *      类型 import 已被 tsdown 擦除，出现真 import 即 tsdown 配置回归）。
 *
 * 用法：node tools/check-client-bundle.mjs
 * 退出码：0 = 通过；1 = 不通过。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const client = join(root, 'lib', 'client.js')
const hostJs = join(root, 'lib', 'index.js')

let failed = false
const fail = (message) => { console.error(`FAIL: ${message}`); failed = true }

// 1) client bundle 语法闸（CJS 语义，坏语法会让浏览器加载即失败并锁死启动）
try {
  new vm.Script(readFileSync(client, 'utf8'), { filename: 'client.js' })
} catch (error) {
  fail(`client.js 语法错误: ${error?.message ?? error}`)
}

// 2) host 入口禁止 default 导出
const host = readFileSync(hostJs, 'utf8')
if (/\bexport\s+default\b/.test(host) || /as default/.test(host)) {
  fail(`${hostJs} 使用了 default 导出（宿主入口必须纯 named 导出，否则 inject 被吞）`)
}

// 3) client bundle 禁止 @deepseek-ai 运行时 value import
const clientCode = readFileSync(client, 'utf8')
const runtimeImport = /(?:^|[^\w$.])(?:require\(\s*['"]|from\s*['"]|import\s*\(\s*['"])@deepseek-ai\//
const lines = clientCode.split(/\r?\n/)
lines.forEach((line, index) => {
  const trimmed = line.trimStart()
  if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*/')) return
  if (runtimeImport.test(line)) {
    fail(`${client} 第 ${index + 1} 行出现 @deepseek-ai 运行时 import（client bundle 必须零运行时包依赖）: ${trimmed}`)
  }
})

if (failed) {
  console.error('')
  console.error('check-client-bundle: 不通过 —— 修复后再构建/提交。')
  process.exit(1)
}

console.log('check-client-bundle: OK')
