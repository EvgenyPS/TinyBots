/**
 * FILE: scripts/check-motion.mjs
 * НАЗНАЧЕНИЕ: D7 и интро 0.3.7. В App.css движение только transform/opacity, 150–300 мс.
 * Исключение интро — только с { intro: true } и только для loading.html.
 * loading.js проверяет checkHandoffJs: константы перелёта, один прогон, без сети.
 * ВХОД: текст CSS или JS. ВЫХОД: список ошибок. Пустой список — файл годится.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PROPS = new Set([
  'transition',
  'animation',
  'transition-duration',
  'animation-duration',
  'transition-property',
  'animation-name',
])

const INTRO_FRAME = new Set(['transform', 'opacity', 'd', 'rx', 'animation-timing-function'])
const LOOP_FRAME = new Set(['transform'])
const HANDOFF_FRAME = new Set(['transform', 'opacity', 'd', 'offset'])
const BANNED_JS = [
  'fetch(',
  'XMLHttpRequest',
  'WebSocket',
  'eval(',
  'new Function',
  'innerHTML',
  'import(',
  'localStorage',
  'postMessage',
  '__TAURI',
  'iterations',
  'Infinity',
]

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function extractStyle(text) {
  if (!text.includes('<style')) return text
  const parts = []
  for (const match of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) parts.push(match[1])
  return parts.join('\n')
}

function stripBezier(value) {
  return value.replace(/cubic-bezier\([^)]*\)/g, ' ')
}

function endOfBlock(text, openIndex) {
  let depth = 0
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return i + 1
    }
  }
  return text.length
}

function stripReduced(css) {
  const needle = 'prefers-reduced-motion: reduce'
  let out = ''
  let index = 0
  while (index < css.length) {
    const at = css.indexOf('@media', index)
    if (at === -1) {
      out += css.slice(index)
      break
    }
    out += css.slice(index, at)
    const open = css.indexOf('{', at)
    if (open === -1) {
      out += css.slice(at)
      break
    }
    const header = css.slice(at, open)
    const end = endOfBlock(css, open)
    if (!header.includes(needle)) out += css.slice(at, end)
    index = end
  }
  return out
}

function variables(css) {
  const vars = new Map()
  const root = css.match(/:root\s*\{([^}]*)\}/)
  if (!root) return vars
  for (const match of root[1].matchAll(/--([A-Za-z0-9_-]+)\s*:\s*([^;]+);/g)) {
    vars.set(match[1], match[2].trim())
  }
  return vars
}

function resolveVars(value, vars) {
  return value.replace(/var\(\s*--([A-Za-z0-9_-]+)\s*\)/g, (_, name) => vars.get(name) ?? `var(--${name})`)
}

function durationsMs(value) {
  const found = []
  const clean = stripBezier(value)
  for (const match of clean.matchAll(/(\d+(?:\.\d+)?)(ms|s)\b/g)) {
    const amount = Number(match[1])
    found.push(match[2] === 'ms' ? amount : amount * 1000)
  }
  return found
}

function durationOk(ms) {
  return ms === 0 || (ms >= 150 && ms <= 300)
}

function propertiesOf(chunk) {
  const word = chunk.trim().split(/\s+/)[0] ?? ''
  return word.replace(/!important$/, '')
}

function splitTop(value) {
  const parts = []
  let start = 0
  let depth = 0
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]
    if (char === '(') depth += 1
    else if (char === ')') depth = Math.max(0, depth - 1)
    else if (char === ',' && depth === 0) {
      parts.push(value.slice(start, i))
      start = i + 1
    }
  }
  parts.push(value.slice(start))
  return parts
}

function iterationCount(text) {
  const bare = stripBezier(text)
    .replace(/(\d+(?:\.\d+)?)(ms|s)\b/g, ' ')
    .replace(/tb-(?:intro|loop)-[\w-]+/g, ' ')
  let max = 1
  for (const match of bare.matchAll(/\d+(?:\.\d+)?/g)) {
    const value = Number(match[0])
    if (value > max) max = value
  }
  return max
}

function walk(css, onRule) {
  let i = 0
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i += 1
    if (i >= css.length) break
    if (css.startsWith('@keyframes', i)) {
      const open = css.indexOf('{', i)
      if (open === -1) break
      i = endOfBlock(css, open)
      continue
    }
    const open = css.indexOf('{', i)
    if (open === -1) break
    const prelude = css.slice(i, open).trim()
    const end = endOfBlock(css, open)
    const body = css.slice(open + 1, end - 1)
    if (prelude.startsWith('@')) walk(body, onRule)
    else if (prelude) onRule(prelude, body)
    i = end
  }
}

function frameProps(body) {
  const names = []
  for (const match of body.matchAll(/(?:^|[{};])\s*([a-zA-Z-]+)\s*:/g)) names.push(match[1])
  return names
}

function checkIntroPiece(piece, selector, filename, errors) {
  const text = stripBezier(piece).replace(/!important/g, '').trim()
  if (text === 'none' || text === '') return
  const name = text.split(/\s+/)[0] ?? ''
  const times = durationsMs(text)
  const dur = times[0]
  if (name.startsWith('tb-intro-')) {
    if (/\binfinite\b/.test(text)) errors.push(`${filename}: ${name} только один прогон, сейчас infinite`)
    if (dur == null || dur < 1 || dur > 5000) errors.push(`${filename}: ${name} длительность вне 1–5000 мс`)
    if (iterationCount(piece) > 1) errors.push(`${filename}: ${name} только один прогон`)
    return
  }
  if (name.startsWith('tb-loop-')) {
    if (!selector.includes('[data-run]')) errors.push(`${filename}: ${name} только в селекторе с [data-run]`)
    if (dur == null || dur < 600 || dur > 1000) errors.push(`${filename}: ${name} длительность вне 600–1000 мс`)
    return
  }
  errors.push(`${filename}: animation только tb-intro-* или tb-loop-*, сейчас ${name}`)
}

function checkIntro(css, filename, vars) {
  const errors = []
  walk(css, (selector, body) => {
    const decl = /(?:^|[;{}])\s*(animation(?:-name)?)\s*:\s*([^;{}]+)/g
    for (const match of body.matchAll(decl)) {
      const value = stripBezier(resolveVars(match[2], vars))
      for (const piece of splitTop(value)) checkIntroPiece(piece, selector, filename, errors)
    }
  })
  const keyRe = /@keyframes\s+([\w-]+)\s*\{/g
  for (const match of css.matchAll(keyRe)) {
    const name = match[1]
    const open = match.index + match[0].length - 1
    const body = css.slice(open + 1, endOfBlock(css, open) - 1)
    const allowed = name.startsWith('tb-intro-') ? INTRO_FRAME : name.startsWith('tb-loop-') ? LOOP_FRAME : null
    if (!allowed) continue
    for (const prop of frameProps(body)) {
      if (!allowed.has(prop)) errors.push(`${filename}: @keyframes ${name} только ${[...allowed].join('/')} , сейчас ${prop}`)
    }
  }
  return errors
}

export function checkMotion(css, filename = 'css', options = {}) {
  const intro = options.intro === true
  const errors = []
  const cleaned = stripReduced(stripComments(extractStyle(css)))
  if (!intro && cleaned.includes('tb-intro-')) {
    errors.push(`${filename}: tb-intro-* только в loading.html`)
  }
  const vars = variables(cleaned)
  const decl = /(?:^|[;{}])\s*(transition(?:-duration|-property)?|animation(?:-duration|-name)?)\s*:\s*([^;{}]+)/g
  for (const match of cleaned.matchAll(decl)) {
    const prop = match[1]
    if (!PROPS.has(prop)) continue
    if (intro && (prop === 'animation' || prop === 'animation-name')) continue
    const raw = match[2].trim()
    const resolved = resolveVars(raw, vars)
    if (resolved.includes('var(')) {
      errors.push(`${filename}: ${prop} ссылается на неизвестную длительность (${raw})`)
      continue
    }
    const value = stripBezier(resolved)
    if (prop === 'animation' || prop === 'animation-name') {
      if (value.replace(/\s*!important\s*$/, '').trim() === 'none') continue
      errors.push(`${filename}: animation только none, сейчас ${raw}`)
      continue
    }
    if (prop === 'animation-duration' || prop === 'transition-duration') {
      const times = durationsMs(value)
      if (times.length === 0 || times.some((ms) => !durationOk(ms))) {
        errors.push(`${filename}: длительность ${raw} вне 0 или 150–300 мс`)
      }
      continue
    }
    if (prop === 'transition-property') {
      const names = value.split(',').map((item) => item.trim().replace(/\s*!important$/, ''))
      if (names.some((name) => name !== 'transform' && name !== 'opacity' && name !== 'none')) {
        errors.push(`${filename}: transition-property только transform и opacity (${raw})`)
      }
      continue
    }
    if (value === 'none' || value === 'none !important') continue
    for (const chunk of splitTop(value)) {
      const name = propertiesOf(chunk)
      if (name !== 'transform' && name !== 'opacity' && name !== 'none') {
        errors.push(`${filename}: переход только transform/opacity, сейчас ${chunk.trim()}`)
      }
      const times = durationsMs(chunk)
      if (times.length === 0 || times.some((ms) => !durationOk(ms))) {
        errors.push(`${filename}: длительность ${chunk.trim()} вне 150–300 мс`)
      }
    }
  }
  if (intro) errors.push(...checkIntro(cleaned, filename, vars))
  return errors
}

function constBlock(src, name) {
  const re = new RegExp(`const\\s+${name}\\s*=\\s*`)
  const found = re.exec(src)
  if (!found) return null
  if (name === 'HOLD' || name === 'SKIP') {
    const num = src.slice(found.index).match(/=\s*(\d+(?:\.\d+)?)/)
    return num ? Number(num[1]) : null
  }
  const open = src.indexOf('{', found.index)
  if (open === -1) return null
  return src.slice(open, endOfBlock(src, open))
}

function maxDelayDur(block) {
  let max = 0
  if (!block) return max
  for (const match of block.matchAll(/delay:\s*(\d+(?:\.\d+)?)[^}]*?dur:\s*(\d+(?:\.\d+)?)/g)) {
    max = Math.max(max, Number(match[1]) + Number(match[2]))
  }
  return max
}

function animateCalls(src) {
  const calls = []
  let from = 0
  while (from < src.length) {
    const at = src.indexOf('.animate(', from)
    if (at === -1) break
    const open = src.indexOf('(', at)
    let depth = 0
    let end = open
    for (let i = open; i < src.length; i += 1) {
      if (src[i] === '(') depth += 1
      else if (src[i] === ')') {
        depth -= 1
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    calls.push(src.slice(open + 1, end))
    from = end + 1
  }
  return calls
}

function objectKeys(text) {
  const keys = []
  for (const match of text.matchAll(/(?:^|[{,])\s*([A-Za-z_][\w-]*)\s*:/g)) keys.push(match[1])
  return keys
}

/**
 * Контракт loading.js: HOLD/SKIP/FULL/SHORT, потолок full 1100 / short 300 / skip 200,
 * пропуск через updatePlaybackRate(остаток / SKIP), ключи animate только transform/opacity/d.
 */
export function checkHandoffJs(js, filename = 'loading.js') {
  const errors = []
  for (const token of BANNED_JS) {
    if (js.includes(token)) errors.push(`${filename}: запрещено ${token}`)
  }
  const hold = constBlock(js, 'HOLD')
  const skip = constBlock(js, 'SKIP')
  const full = constBlock(js, 'FULL')
  const short = constBlock(js, 'SHORT')
  if (!/const INTRO = 5000\b/.test(js)) errors.push(`${filename}: интро full должно быть const INTRO = 5000`)
  if (!js.includes('dataset.dest')) errors.push(`${filename}: нет dataset.dest`)
  if (!js.includes("'wizard'") && !js.includes('"wizard"')) errors.push(`${filename}: нет цели wizard`)
  if (!js.includes("'rail'") && !js.includes('"rail"')) errors.push(`${filename}: нет цели rail`)
  if (typeof hold !== 'number') errors.push(`${filename}: нет const HOLD`)
  if (typeof skip !== 'number') errors.push(`${filename}: нет const SKIP`)
  if (!full) errors.push(`${filename}: нет const FULL`)
  if (!short) errors.push(`${filename}: нет const SHORT`)
  if (typeof hold === 'number' && full) {
    const sum = maxDelayDur(full) + hold
    if (!(sum <= 1100)) errors.push(`${filename}: FULL+HOLD ${sum} мс, потолок 1100`)
  }
  if (typeof hold === 'number' && short) {
    const sum = maxDelayDur(short) + hold
    if (!(sum <= 300)) errors.push(`${filename}: SHORT+HOLD ${sum} мс, потолок 300`)
  }
  if (typeof hold === 'number' && typeof skip === 'number' && !(skip + hold <= 200)) {
    errors.push(`${filename}: SKIP+HOLD ${skip + hold} мс, потолок 200`)
  }
  if (!/updatePlaybackRate\s*\(\s*[^)]*\/\s*SKIP\s*\)/.test(js)) {
    errors.push(`${filename}: пропуск должен звать updatePlaybackRate(остаток / SKIP)`)
  }
  for (const match of js.matchAll(/\b(delay|dur|duration)\s*:\s*(\d+(?:\.\d+)?)/g)) {
    if (Number(match[2]) > 1100) errors.push(`${filename}: ${match[1]} ${match[2]} мс больше 1100`)
  }
  for (const call of animateCalls(js)) {
    if (!/fill:\s*['"]both['"]/.test(call)) errors.push(`${filename}: у animate нет fill: 'both'`)
    const arrayStart = call.indexOf('[')
    if (arrayStart === -1) continue
    let depth = 0
    let arrayEnd = arrayStart
    for (let i = arrayStart; i < call.length; i += 1) {
      if (call[i] === '[') depth += 1
      else if (call[i] === ']') {
        depth -= 1
        if (depth === 0) {
          arrayEnd = i
          break
        }
      }
    }
    for (const key of objectKeys(call.slice(arrayStart, arrayEnd + 1))) {
      if (!HANDOFF_FRAME.has(key)) errors.push(`${filename}: ключ animate «${key}» не transform/opacity/d/offset`)
    }
  }
  for (const match of js.matchAll(/\{[^{}]*\boffset\b[^{}]*\}/g)) {
    for (const key of objectKeys(match[0])) {
      if (!HANDOFF_FRAME.has(key)) errors.push(`${filename}: ключ кадра «${key}» не transform/opacity/d/offset`)
    }
  }
  return errors
}

function main() {
  const appFile = path.resolve('apps/web/src/App.css')
  const errors = checkMotion(readFileSync(appFile, 'utf8'), 'apps/web/src/App.css')
  const loadingHtml = path.resolve('apps/web/public/loading.html')
  if (existsSync(loadingHtml)) {
    errors.push(...checkMotion(readFileSync(loadingHtml, 'utf8'), 'apps/web/public/loading.html', { intro: true }))
  }
  const loadingJs = path.resolve('apps/web/public/loading.js')
  if (existsSync(loadingJs)) {
    errors.push(...checkHandoffJs(readFileSync(loadingJs, 'utf8'), 'apps/web/public/loading.js'))
  }
  if (errors.length > 0) {
    console.error(errors.join('\n'))
    process.exit(1)
  }
  console.log('движение: пульт 150–300 мс, интро D и перелёт в пределах контракта')
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : ''
const self = fileURLToPath(import.meta.url)
if (entry && path.normalize(entry) === path.normalize(self)) main()
