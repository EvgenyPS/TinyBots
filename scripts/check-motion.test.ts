/**
 * FILE: scripts/check-motion.test.ts
 * НАЗНАЧЕНИЕ: D7. Живой CSS пульта и заведомо плохой фрагмент.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { checkHandoffJs, checkMotion } from './check-motion.mjs'

const root = process.cwd()

test('D7: App.css двигает только transform и opacity за 150–300 мс', () => {
  const css = readFileSync(path.join(root, 'apps/web/src/App.css'), 'utf8')
  expect(checkMotion(css, 'App.css')).toEqual([])
  const bad = ':root { --dur: 200ms; } .a { transition: color var(--dur); }'
  expect(checkMotion(bad, 'bad.css').length).toBeGreaterThan(0)
  const slow = '.a { transition: transform 400ms; }'
  expect(checkMotion(slow, 'slow.css').length).toBeGreaterThan(0)
  const zero = '@media (prefers-reduced-motion: reduce) { * { transition-duration: 0s !important; } }'
  expect(checkMotion(zero, 'zero.css')).toEqual([])
  const curve = ':root { --dur: 200ms; } .a { transition: transform var(--dur) cubic-bezier(.2, .8, .2, 1); }'
  expect(checkMotion(curve, 'curve.css')).toEqual([])
})

const introOk = `
@keyframes tb-intro-a {
  0% { opacity: 0; transform: scale(0); d: path("M0 0"); rx: 128; animation-timing-function: cubic-bezier(.34, 1.56, .64, 1); }
  100% { opacity: 1; transform: none; rx: 58; }
}
@keyframes tb-loop-dp-x {
  0%, 100% { transform: none; }
  50% { transform: translateX(9px); }
}
.a { animation: tb-intro-a 3800ms linear both; }
svg[data-run] .b { animation: tb-loop-dp-x 1000ms linear 4300ms infinite; }
`

test('интро tb-intro только в loading.html и без infinite', () => {
  expect(checkMotion(introOk, 'loading.html', { intro: true })).toEqual([])
  expect(checkMotion(introOk, 'App.css').length).toBeGreaterThan(0)
  const endless = introOk.replace('3800ms linear both', '3800ms linear infinite both')
  expect(checkMotion(endless, 'loading.html', { intro: true }).length).toBeGreaterThan(0)
  const live = readFileSync(path.join(root, 'apps/web/public/loading.html'), 'utf8')
  expect(checkMotion(live, 'apps/web/public/loading.html', { intro: true })).toEqual([])
})

const handoffOk = `
const INTRO = 5000
const HOLD = 40
const SKIP = 120
const FULL = {
  tile: { delay: 0, dur: 860 },
  lead: { delay: 60, dur: 910 },
  mint: { delay: 20, dur: 950 },
  yel: { delay: 140, dur: 730 },
}
const SHORT = {
  tile: { delay: 0, dur: 195 },
  lead: { delay: 15, dur: 185 },
  mint: { delay: 5, dur: 190 },
  yel: { delay: 30, dur: 170 },
}
function skip(an, left) { an.updatePlaybackRate(left / SKIP) }
const dest = root.dataset.dest === 'wizard' ? 'wizard' : 'rail'
node.animate([{ transform: 'none', opacity: 1, offset: 0 }, { d: 'path("M0 0")', offset: 1 }], { duration: 195, fill: 'both', easing: 'linear' })
`

test('checkHandoffJs принимает контракт и ловит потолки', () => {
  expect(checkHandoffJs(handoffOk, 'loading.js')).toEqual([])
  expect(checkHandoffJs(handoffOk.replace('const SKIP = 120', 'const SKIP = 170'), 'loading.js').length).toBeGreaterThan(0)
  expect(checkHandoffJs(handoffOk.replace('dur: 195', 'dur: 270'), 'loading.js').length).toBeGreaterThan(0)
  expect(checkHandoffJs(handoffOk.replace('dur: 950', 'dur: 1100'), 'loading.js').length).toBeGreaterThan(0)
  expect(checkHandoffJs(handoffOk.replace('const HOLD = 40\n', ''), 'loading.js').length).toBeGreaterThan(0)
  const live = readFileSync(path.join(root, 'apps/web/public/loading.js'), 'utf8')
  expect(checkHandoffJs(live, 'apps/web/public/loading.js')).toEqual([])
})
