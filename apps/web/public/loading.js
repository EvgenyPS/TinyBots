/**
 * FILE: apps/web/public/loading.js
 * НАЗНАЧЕНИЕ: перелёт знака после data-state=ready.
 * Сети нет, eval нет, хранилища нет. Координаты цели читаются из CSS.
 * data-dest=wizard — шапка мастера и уход на /setup.html, иначе рейл пульта.
 * Режим full/short выбирается в момент старта: клик до старта оставляет short.
 */
'use strict'

const INTRO = 5000
const HOLD = 40    // финальный кадр перед уходом
const SKIP = 120   // пропуск во время full: остаток сжимается до SKIP
const FULL = {
  tile: { delay: 0,   dur: 860, ease: [0.42, 0, 0.28, 1], bump: 0.12, rot: -7,  c1: [0.25, -0.12], c2: [-0.3, -0.16], sway: 0.035 },
  lead: { delay: 60,  dur: 910, ease: [0.55, 0, 0.25, 1], bump: 0.18, rot: -14, c1: [0.1, 0.28],   c2: [-0.2, 0.2],   sway: 0 },
  mint: { delay: 20,  dur: 950, ease: [0.35, 0, 0.2, 1],  bump: 0.15, rot: -20, c1: [0.45, 0.06],  c2: [-0.1, 0.3],   sway: 0 },
  yel:  { delay: 140, dur: 730, ease: [0.5, -0.12, 0.3, 1], bump: 0.2, rot: 24, c1: [-0.05, -0.3], c2: [-0.35, -0.06], sway: 0 },
}
const SHORT = {
  tile: { delay: 0,  dur: 195, ease: [0.4, 0, 0.2, 1],  bump: 0.04, rot: -2, c1: [0.3, -0.04], c2: [-0.3, -0.04], sway: 0 },
  lead: { delay: 15, dur: 185, ease: [0.45, 0, 0.2, 1], bump: 0.04, rot: -4, c1: [0.3, 0.06],  c2: [-0.3, 0.05],  sway: 0 },
  mint: { delay: 5,  dur: 190, ease: [0.4, 0, 0.25, 1], bump: 0.04, rot: -5, c1: [0.3, 0.03],  c2: [-0.3, 0.07],  sway: 0 },
  yel:  { delay: 30, dur: 170, ease: [0.45, 0, 0.2, 1], bump: 0.04, rot: 5,  c1: [0.3, -0.06], c2: [-0.3, -0.03], sway: 0 },
}
const MODES = { full: { cfg: FULL, paper: true, ex: [2, 1.5, 1, 0.7, 0.5] }, short: { cfg: SHORT, paper: false, ex: [1, 0.7, 0.5] } }
const modeOf = (el, key) => (el.dataset[key] === 'full' && !el.dataset.hurry ? 'full' : 'short')

const PARTS = [
  { key: 'tile', sel: '.d-tile', fc: '.dd-fc-tile', center: [128, 128], half: [128, 128] },
  { key: 'lead', sel: '.f-lead', fc: '.dd-fc-lead', center: [112.28, 107.04], half: [78, 96] },
  { key: 'mint', sel: '.d-cut2', fc: '.dd-fc-mint', center: [181.17, 212.58], half: [40, 36] },
  { key: 'yel', sel: '.d-cut1', fc: '.dd-fc-yel', center: [139.24, 172.39], half: [48, 44] },
]

const root = document.documentElement
let failed = false
let started = false
let running = []
let skipping = false

function pxVar(name) {
  return parseFloat(getComputedStyle(root).getPropertyValue(name)) || 0
}

function reduced() {
  return root.dataset.motion === 'off' || window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function leaveUrl() {
  const dest = root.dataset.dest === 'wizard' ? 'wizard' : 'rail'
  if (dest === 'wizard') return '/setup.html'
  const next = root.dataset.next
  return next && next.charAt(0) === '/' ? next : '/index.html'
}

function autoNext() {
  return leaveUrl().charAt(0) === '/'
}

function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function frame() {
  return new Promise((resolve) => { requestAnimationFrame(() => resolve()) })
}

function done() {
  if (location.protocol === 'file:' || !autoNext()) return
  location.replace(leaveUrl())
}

function sample(u, a, b) {
  const v = 1 - u
  return (3 * v * v * u * a) + (3 * v * u * u * b) + (u * u * u)
}

function slope(u, a, b) {
  const v = 1 - u
  return (3 * v * v * a) + (6 * v * u * (b - a)) + (3 * u * u * (1 - b))
}

/** Прогресс кривой: на входе доля времени, на выходе e. Восемь шагов Ньютона. */
function ease(points, t) {
  const x1 = points[0]
  const y1 = points[1]
  const x2 = points[2]
  const y2 = points[3]
  let u = t
  for (let step = 0; step < 8; step += 1) {
    const diff = sample(u, x1, x2) - t
    const d = slope(u, x1, x2)
    if (Math.abs(diff) < 1e-5 || Math.abs(d) < 1e-6) break
    u -= diff / d
    if (u < 0) u = 0
    if (u > 1) u = 1
  }
  return sample(u, y1, y2)
}

function introLeft() {
  let max = 0
  const list = document.getAnimations()
  for (const an of list) {
    if (!an.animationName || an.animationName.indexOf('tb-intro') !== 0) continue
    if (typeof an.currentTime !== 'number' || !an.effect) continue
    // Подписи на 7 и 12 с тоже называются tb-intro, но длятся 0–200 мс.
    // Ждём только ролик знака, иначе reduced-motion сидел бы ещё 5 с после ready.
    const timing = an.effect.getComputedTiming()
    if (typeof timing.duration !== 'number') continue
    if (timing.duration < INTRO - 1 || timing.duration > INTRO + 1) continue
    const left = INTRO - an.currentTime
    if (left > max) max = left
  }
  return max
}

function readPose(el, cx, cy) {
  const ctm = el.getScreenCTM()
  if (!ctm) return null
  const origin = new DOMPoint(0, 0).matrixTransform(ctm)
  const axis = new DOMPoint(1, 0).matrixTransform(ctm)
  const center = new DOMPoint(cx, cy).matrixTransform(ctm)
  return {
    s0: Math.hypot(axis.x - origin.x, axis.y - origin.y),
    r0: Math.atan2(axis.y - origin.y, axis.x - origin.x),
    start: { x: center.x, y: center.y },
    ctm,
  }
}

function perpOf(dx, dy) {
  const len = Math.hypot(dx, dy) || 1
  const dirx = dx / len
  const diry = dy / len
  let x = diry
  let y = -dirx
  if (x - y < 0) {
    x = -x
    y = -y
  }
  return { x, y, len }
}

function cubic(p0, p1, p2, p3, t) {
  const u = 1 - t
  const w0 = u * u * u
  const w1 = 3 * u * u * t
  const w2 = 3 * u * t * t
  const w3 = t * t * t
  return {
    x: (w0 * p0.x) + (w1 * p1.x) + (w2 * p2.x) + (w3 * p3.x),
    y: (w0 * p0.y) + (w1 * p1.y) + (w2 * p2.y) + (w3 * p3.y),
  }
}

function poseAt(part, pose, cfg, e, ex, f, logo) {
  const end = {
    x: logo.x + (part.center[0] * logo.k),
    y: logo.y + (part.center[1] * logo.k),
  }
  const deltaX = end.x - pose.start.x
  const deltaY = end.y - pose.start.y
  const perp = perpOf(deltaX, deltaY)
  const p1 = {
    x: pose.start.x + (cfg.c1[0] * deltaX) + (f * cfg.c1[1] * perp.len * perp.x),
    y: pose.start.y + (cfg.c1[0] * deltaY) + (f * cfg.c1[1] * perp.len * perp.y),
  }
  const p2 = {
    x: end.x + (cfg.c2[0] * deltaX) + (f * cfg.c2[1] * perp.len * perp.x),
    y: end.y + (cfg.c2[0] * deltaY) + (f * cfg.c2[1] * perp.len * perp.y),
  }
  const pos = cubic(pose.start, p1, p2, end, e)
  const sway = cfg.sway * Math.sin(Math.PI * e) * perp.len * f
  pos.x += perp.x * sway
  pos.y += perp.y * sway
  const grow = logo.k / pose.s0
  const s = pose.s0 * (grow ** (e ** ex)) * (1 + (cfg.bump * Math.sin(Math.PI * e)))
  const r = (pose.r0 * (1 - e)) + ((cfg.rot * Math.PI / 180) * Math.sin(Math.PI * e))
  return { x: pos.x, y: pos.y, s, r }
}

function inside(part, pose, cfg, ex, f, logo, w, h) {
  for (let i = 0; i < 36; i += 1) {
    const e = ease(cfg.ease, i / 35)
    const at = poseAt(part, pose, cfg, e, ex, f, logo)
    const cos = Math.abs(Math.cos(at.r))
    const sin = Math.abs(Math.sin(at.r))
    const hx = ((part.half[0] * cos) + (part.half[1] * sin)) * at.s
    const hy = ((part.half[0] * sin) + (part.half[1] * cos)) * at.s
    if (at.x - hx < 6 || at.y - hy < 6 || at.x + hx > w - 6 || at.y + hy > h - 6) return false
  }
  return true
}

function chooseFit(mode, poses, logo) {
  const opt = MODES[mode]
  const w = window.innerWidth
  const h = window.innerHeight
  for (const ex of opt.ex) {
    let ok = true
    for (const part of PARTS) {
      if (!poses[part.key]) continue
      if (!inside(part, poses[part.key], opt.cfg[part.key], ex, 1, logo, w, h)) ok = false
    }
    if (ok) return { ex, f: 1 }
  }
  const small = opt.ex[opt.ex.length - 1]
  for (let step = 0; step <= 8; step += 1) {
    const f = 1 - (step / 8)
    let ok = true
    for (const part of PARTS) {
      if (!poses[part.key]) continue
      if (!inside(part, poses[part.key], opt.cfg[part.key], small, f, logo, w, h)) ok = false
    }
    if (ok) return { ex: small, f }
  }
  return { ex: small, f: 0 }
}

/**
 * Тот же старт, что у matrix(), но WAAPI крутит угол и масштаб по отдельности.
 * matrix() между 36 кадрами смешивает компоненты и при повороте до 24° даёт сдвиг.
 * Первый кадр — поза getScreenCTM, кривые стартуют с нулевой скоростью.
 */
function transformOf(part, at) {
  const deg = Math.round((at.r * 180000) / Math.PI) / 1000
  const x = Math.round(at.x * 1000) / 1000
  const y = Math.round(at.y * 1000) / 1000
  const s = Math.round(at.s * 1000) / 1000
  return `translate(${x}px, ${y}px) rotate(${deg}deg) scale(${s}) translate(${-part.center[0]}px, ${-part.center[1]}px)`
}

function tilePath(e) {
  const b = Math.sin(Math.PI * e)
  const flutter = (phi) => 4 * Math.sin((8 * Math.PI * e) + phi) * b
  const bends = [14 * b + flutter(0), 8 * b + flutter(1), -10 * b + flutter(2), 6 * b + flutter(3.1)]
  const r = 58
  const pull = [
    [r + bends[0], bends[0] * 0.15],
    [256 - r + bends[1], bends[1] * 0.15],
    [256 - r - (bends[2] * 0.2), 256 + (bends[2] * 0.15)],
    [r + bends[3], 256 - (bends[3] * 0.1)],
  ]
  return `M${pull[0][0]} 0H${pull[1][0]}C${pull[1][0] + 32} ${pull[1][1]} 256 ${r - 32 + pull[1][1]} 256 ${r}V${256 - r}C256 ${256 - r + 32 + (bends[2] * 0.2)} ${256 - r + 32 - (bends[2] * 0.15)} 256 ${pull[2][0]} 256H${pull[3][0]}C${r - 32 + (bends[3] * 0.1)} 256 0 ${256 - r + 32} 0 ${256 - r}V${r}C0 ${r - 32 + (bends[0] * 0.1)} ${r - 32} ${pull[0][1]} ${pull[0][0]} 0Z`
}

function lookShift() {
  const look = document.querySelector('.lw-look')
  if (!look) return 0
  const raw = getComputedStyle(look).transform
  if (!raw || raw === 'none') return 0
  const matched = raw.match(/matrix\(([^)]+)\)/)
  if (!matched) return 0
  const parts = matched[1].split(',')
  return parts.length === 6 ? parseFloat(parts[4]) || 0 : 0
}

function track(an) {
  running.push(an)
  return an
}

function flyPart(part, pose, cfg, ex, f, logo, paper) {
  const node = document.querySelector(part.fc)
  const frames = []
  for (let i = 0; i < 36; i += 1) {
    const e = ease(cfg.ease, i / 35)
    const at = poseAt(part, pose, cfg, e, ex, f, logo)
    frames.push({ transform: transformOf(part, at), offset: i / 35 })
  }
  track(node.animate(frames, {
    delay: cfg.delay,
    duration: cfg.dur,
    easing: 'linear',
    fill: 'both',
  }))
  if (paper && part.key === 'tile') {
    const paperNode = node.querySelector('.dd-paper')
    const morph = []
    const tumble = []
    for (let i = 0; i < 36; i += 1) {
      const e = ease(cfg.ease, i / 35)
      const bend = Math.sin(Math.PI * e)
      const rx = (18 * bend) + (5 * Math.sin(4 * Math.PI * e) * bend)
      const ry = (-24 * bend) + (4 * Math.sin((6 * Math.PI * e) + 1) * bend)
      morph.push({ d: `path("${tilePath(e)}")`, offset: i / 35 })
      tumble.push({
        transform: `perspective(600px) rotateX(${rx}deg) rotateY(${ry}deg)`,
        offset: i / 35,
      })
    }
    track(node.querySelector('.dd-tp').animate(morph, {
      delay: cfg.delay,
      duration: cfg.dur,
      easing: 'linear',
      fill: 'both',
    }))
    track(paperNode.animate(tumble, {
      delay: cfg.delay,
      duration: cfg.dur,
      easing: 'linear',
      fill: 'both',
    }))
  }
  const cut = node.querySelector('.dd-cut')
  if (cut) {
    const out = Math.min(120, cfg.dur * 0.25) / cfg.dur
    const back = Math.min(140, cfg.dur * 0.3) / cfg.dur
    track(cut.animate([
      { opacity: 1, offset: 0 },
      { opacity: 0, offset: out },
      { opacity: 0, offset: Math.max(out, 1 - back) },
      { opacity: 1, offset: 1 },
    ], { delay: cfg.delay, duration: cfg.dur, easing: 'linear', fill: 'both' }))
  }
  if (part.key === 'lead') {
    const eyes = node.querySelector('.dd-eyes')
    const shift = lookShift()
    const eyeDur = Math.min(240, cfg.dur)
    track(eyes.animate([
      { transform: `translateX(${shift}px)`, offset: 0 },
      { transform: 'translateX(0px)', offset: 1 },
    ], { delay: cfg.delay, duration: eyeDur, easing: 'linear', fill: 'both' }))
  }
}

function shellTiming(mode) {
  if (mode === 'full') return { delay: 250, duration: 300 }
  const raw = getComputedStyle(root).getPropertyValue('--dur-fast')
  const n = parseFloat(raw)
  const duration = raw.trim().endsWith('ms') ? n : n * 1000
  return { delay: 0, duration }
}

function fadeAround(mode) {
  const timing = shellTiming(mode)
  const shell = document.querySelector('.dd-shell')
  const glow = document.querySelector('.dd-glow')
  const text = document.querySelector('.ld-text')
  track(shell.animate([
    { opacity: 0, offset: 0 },
    { opacity: 1, offset: 1 },
  ], { delay: timing.delay, duration: timing.duration, easing: 'linear', fill: 'both' }))
  track(glow.animate([
    { opacity: 1, offset: 0 },
    { opacity: 0, offset: 1 },
  ], { delay: timing.delay, duration: timing.duration, easing: 'linear', fill: 'both' }))
  track(text.animate([
    { opacity: 1, transform: 'none', offset: 0 },
    { opacity: 0, transform: 'translateY(6px)', offset: 1 },
  ], { delay: timing.delay, duration: timing.duration, easing: 'linear', fill: 'both' }))
}

function showFinal() {
  for (const node of document.querySelectorAll('.dd-fc')) node.style.visibility = 'hidden'
  const fin = document.querySelector('.dd-final')
  fin.style.opacity = '1'
}

function remainWall(an) {
  const timing = an.effect.getComputedTiming()
  const end = typeof timing.endTime === 'number' ? timing.endTime : 0
  const now = typeof an.currentTime === 'number' ? an.currentTime : 0
  const rate = an.playbackRate || 1
  return Math.max(0, (end - now) / rate)
}

function speedUp() {
  for (const an of running) {
    const left = remainWall(an)
    if (left > 1) an.updatePlaybackRate(left / SKIP)
  }
}

function onSkip(ev) {
  if (ev.type === 'keydown' && ev.key !== 'Escape' && ev.key !== 'Enter' && ev.key !== ' ') return
  if (root.dataset.fly === 'on' && root.dataset.flyMode === 'full') {
    if (skipping || root.dataset.skip === '1') return
    skipping = true
    root.dataset.skip = '1'
    speedUp()
    return
  }
  if (root.dataset.fly === 'on') return
  root.dataset.hurry = '1'
}

async function reducedExit() {
  root.dataset.fly = 'rm'
  const fly = document.querySelector('.dd-fly')
  fly.hidden = false
  for (const node of fly.querySelectorAll('.dd-fc')) node.style.visibility = 'hidden'
  const rub = document.querySelector('.dd-rub')
  const shell = document.querySelector('.dd-shell')
  const fin = document.querySelector('.dd-final')
  const a1 = rub.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'linear', fill: 'both' })
  const a2 = shell.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'linear', fill: 'both' })
  const a3 = fin.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'linear', fill: 'both' })
  await Promise.all([a1.finished, a2.finished, a3.finished])
  if (!failed) done()
}

async function runFlight(mode) {
  const opt = MODES[mode]
  const logo = { x: pxVar('--logo-x'), y: pxVar('--logo-y'), size: pxVar('--logo-size'), k: 0 }
  logo.k = logo.size / 256
  const poses = {}
  let usable = 0
  for (const part of PARTS) {
    const el = document.querySelector(part.sel)
    const pose = readPose(el, part.center[0], part.center[1])
    // В середине интро плитка ещё scale 0. Такую фигуру не везём, остальные летят.
    if (!pose || !(pose.s0 > 0)) {
      poses[part.key] = null
      continue
    }
    poses[part.key] = pose
    usable += 1
  }
  if (!usable) return false
  const fit = chooseFit(mode, poses, logo)
  const rub = document.querySelector('.dd-rub')
  const fly = document.querySelector('.dd-fly')
  for (const part of PARTS) {
    if (!poses[part.key]) {
      const hidden = fly.querySelector(part.fc)
      if (hidden) hidden.style.visibility = 'hidden'
      continue
    }
    flyPart(part, poses[part.key], opt.cfg[part.key], fit.ex, fit.f, logo, opt.paper)
  }
  fadeAround(mode)
  rub.style.visibility = 'hidden'
  fly.hidden = false
  await Promise.all(running.map((an) => an.finished))
  return true
}

async function handoff() {
  if (started || failed || !autoNext()) return
  started = true
  // short не доигрывает интро: от ready до ухода должно остаться не больше 300 мс.
  // full ждёт остаток 5 с, и режим перечитываем уже после паузы. Перелёт не растягиваем.
  if (modeOf(root, 'handoff') !== 'short') {
    const left = introLeft()
    if (left > 0) await sleep(left)
  }
  await frame()
  if (failed || root.dataset.state === 'fail') return
  if (reduced()) {
    await reducedExit()
    return
  }
  const mode = modeOf(root, 'handoff')
  root.dataset.fly = 'on'
  root.dataset.flyMode = mode
  const flew = await runFlight(mode)
  if (failed) return
  if (!flew) {
    done()
    return
  }
  showFinal()
  await sleep(HOLD)
  if (!failed) done()
}

function arm() {
  root.addEventListener('pointerdown', onSkip)
  root.addEventListener('keydown', onSkip)
  const obs = new MutationObserver(() => {
    if (root.dataset.state === 'fail') {
      failed = true
      return
    }
    if (root.dataset.state === 'ready') handoff()
  })
  obs.observe(root, { attributes: true, attributeFilter: ['data-state'] })
  if (root.dataset.state === 'fail') {
    failed = true
    return
  }
  if (root.dataset.state === 'ready') handoff()
}

root.dataset.js = '1'
arm()
