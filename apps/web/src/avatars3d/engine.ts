// @ts-nocheck
/**
 * FILE: apps/web/src/avatars3d/engine.ts
 * НАЗНАЧЕНИЕ: модели, глаза, сквош и предметы 3D-аватаров. Формы и тайминги совпадают с референсом.
 * ВХОД: canvas. Модель собирается при первом слоте с этим id.
 * ВЫХОД: createEngine или null, если WebGL не поднялся.
 * Один контекст на все слоты: viewport и ножницы. Рисуются только видимые. DPR не выше 2.
 * Обводка выключена. plum — ромб референса, robo собран из тех же примитивов (коробка, антенна, руки).
 */
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

const AV = {
  EYE_W: 7,
  EYE_H: 14,
  EYE_GAP: 16,
  EYE_Y: -1,
  ARC_W: 4.8,
  ARC_W_SAD: 4.4,
  arcD(cx, cy, up, k) {
    k = k == null ? 1 : k
    const ey = cy + (up ? 2.2 : -1.6) * k
    const dx = (up ? 5.4 : 5.2) * k
    const dy = (up ? -7.2 : 6.4) * k
    return 'M' + (cx - dx) + ' ' + ey + ' Q' + cx + ' ' + (ey + dy) + ' ' + (cx + dx) + ' ' + ey
  },
}

function sdHex(x, y, r) {
  let px = Math.abs(y), py = Math.abs(x)
  const kx = -0.866025404, ky = 0.5, kz = 0.577350269
  const d = 2 * Math.min(kx * px + ky * py, 0)
  px -= d * kx
  py -= d * ky
  px -= Math.min(kz * r, Math.max(-kz * r, px))
  py -= r
  return Math.hypot(px, py) * Math.sign(py)
}

const A3 = {
  K: {
    sunny: { c: '#fad162', name: 'Солнышко' },
    ocean: { c: '#62d2ea', name: 'Антенна', sd: (x, y) => sdHex(x, y, 18) - 4 },
  },
}

const EYE_COL = '#1b1640'
const clamp = (x, a, b) => Math.min(b, Math.max(a, x))

// ───────────────────────── 2D → контур (SDF + лучи из центра) ─────────────────────────
const sdRR = (x, y, hw, hh, r) => { const qx = Math.abs(x) - hw + r, qy = Math.abs(y) - hh + r; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r }
function polySD(v) {
  const n = v.length
  return (x, y) => {
    let d = 1e9, s = 1
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ex = v[j][0] - v[i][0], ey = v[j][1] - v[i][1], wx = x - v[i][0], wy = y - v[i][1]
      const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey || 1e-9), 0, 1), bx = wx - ex * t, by = wy - ey * t
      d = Math.min(d, bx * bx + by * by)
      const c1 = y >= v[i][1], c2 = y < v[j][1], c3 = ex * wy > ey * wx
      if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s
    }
    return s * Math.sqrt(d)
  }
}
// контур «звёздчатой» формы: N точек (в координатах SVG, y вниз)
function outline(sd, cx, cy, N, rmax) {
  const pts = []
  for (let j = 0; j < N; j++) {
    const a = -Math.PI / 2 + j * 2 * Math.PI / N, ca = Math.cos(a), sa = Math.sin(a)
    let lo = 0, hi = rmax
    for (let k = 0; k < 28; k++) { const m = (lo + hi) / 2; if (sd(cx + m * ca, cy + m * sa) < 0) lo = m; else hi = m }
    const r = (lo + hi) / 2
    pts.push([cx + r * ca, cy + r * sa])
  }
  return pts
}
const centroid = pts => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length]
function quad(p0, p1, p2, n) { const o = []; for (let i = 1; i <= n; i++) { const t = i / n, u = 1 - t; o.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]) } return o }
function cubic(p0, p1, p2, p3, n) { const o = []; for (let i = 1; i <= n; i++) { const t = i / n, u = 1 - t; o.push([u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]) } return o }
function ngon(cx, cy, R, n, rIn) { const o = [], m = rIn ? n * 2 : n; for (let k = 0; k < m; k++) { const rr = (!rIn || k % 2 === 0) ? R : rIn, a = (-90 + 360 / m * k) * Math.PI / 180; o.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]) } return o }

// ───────────────────────── материалы ─────────────────────────
const OUTLINE_W = 1.4            // толщина контура (ед. модели, опорная ширина тела = 46)
const outlineMats = []           // материалы контура: цвет меняется вместе с фоном
// деформация тела (растекание, изгиб, скрутка, сужение, волна, надувание) в координатах головы аватара
const DEFU = { uDH: { value: new THREE.Matrix4() }, uDHI: { value: new THREE.Matrix4() }, uDA: { value: new THREE.Vector4() }, uDW: { value: new THREE.Vector4() }, uDY: { value: new THREE.Vector4(-20, 20, 0, 0) } }
const DEF_GLSL = `uniform mat4 uDH; uniform mat4 uDHI; uniform vec4 uDA; uniform vec4 uDW; uniform vec4 uDY; uniform float uDefOn;
vec3 defo(vec3 p){ float H = max(1.0, uDY.y - uDY.x); float h = clamp((p.y - uDY.x) / H, 0.0, 1.0); float lo = (1.0 - h) * (1.0 - h);
  p.x *= 1.0 + uDA.x * 0.6 * lo; p.z *= 1.0 + uDA.x * 0.3 * lo; p.y = uDY.x + (p.y - uDY.x) * (1.0 - 0.3 * uDA.x * h);
  float b = uDY.z * sin(3.14159 * h); p.x *= 1.0 + b; p.z *= 1.0 + 0.7 * b;
  p.x *= 1.0 + uDA.w * (h - 0.5); p.z *= 1.0 + 0.5 * uDA.w * (h - 0.5);
  float a = uDA.z * (h - 0.35); float c = cos(a), s = sin(a); p.xz = vec2(c * p.x + s * p.z, -s * p.x + c * p.z);
  p.x += uDA.y * h * h * H + uDW.x * sin(h * uDW.y + uDW.z) * H * 0.08;
  return p; }
vec4 defW(vec4 wp){ if (uDefOn < 0.5) return wp; vec4 hp = uDHI * wp; hp.xyz = defo(hp.xyz); return uDH * hp; }
`
function defBasic(mat, on) {
  mat.userData.defOn = { value: on ? 1 : 0 }
  mat.onBeforeCompile = function (sh) {
    Object.assign(sh.uniforms, DEFU, { uDefOn: this.userData.defOn })
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + DEF_GLSL)
      .replace('#include <project_vertex>', 'vec4 mvPosition = viewMatrix * defW(modelMatrix * vec4(transformed, 1.0));\ngl_Position = projectionMatrix * mvPosition;')
  }
  return mat
}
const hullU = { uColor: { value: new THREE.Color('#1b1640') }, uW: { value: OUTLINE_W } }
const mkHullPush = on => new THREE.ShaderMaterial({
  side: THREE.BackSide, uniforms: Object.assign({}, DEFU, hullU, { uDefOn: { value: on ? 1 : 0 } }),
  vertexShader: 'uniform float uW; ' + DEF_GLSL + ' void main(){ vec3 p = position + normalize(normal) * uW; gl_Position = projectionMatrix * viewMatrix * defW(modelMatrix * vec4(p, 1.0)); }',
  fragmentShader: 'uniform vec3 uColor; void main(){ gl_FragColor = vec4(uColor, 1.0); \n#include <colorspace_fragment>\n }'
})
const hullPush = mkHullPush(1), hullPushP = mkHullPush(0)
const hullFlat = defBasic(new THREE.MeshBasicMaterial({ color: '#1b1640', side: THREE.BackSide }), 1)
function setOutlineColor(hex) { hullU.uColor.value.set(hex); hullFlat.color.set(hex) }

const TOON_V = 'varying vec3 vN; ' + DEF_GLSL + ' void main(){ vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * viewMatrix * defW(modelMatrix * vec4(position, 1.0)); }'
const TOON_F = 'uniform vec3 uColor; varying vec3 vN; void main(){ float d = dot(normalize(vN), normalize(vec3(-0.45, 0.62, 0.64))); float k = d > 0.28 ? 1.0 : 0.76; gl_FragColor = vec4(uColor * k, 1.0); \n#include <colorspace_fragment>\n }'
const eyeMat = defBasic(new THREE.MeshBasicMaterial({ color: EYE_COL, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 }), 1)

const state = { toon: false, outline: false, theme: 'light', reduced: false, anim: 'idle', freeze: null, cycle: false }
const parts = []                 // все цветные детали (для переключения стиля и перекраски)

// деталь: меш + контур; flat=false — гладкие нормали (примитивы)
function addPart(group, geo, color, o) {
  o = o || {}
  const on = !o.prop
  const basic = defBasic(new THREE.MeshBasicMaterial({ color }), on)
  const toon = new THREE.ShaderMaterial({ uniforms: Object.assign({}, DEFU, { uColor: { value: new THREE.Color(color) }, uDefOn: { value: on ? 1 : 0 } }), vertexShader: TOON_V, fragmentShader: TOON_F })
  const mesh = new THREE.Mesh(geo, basic)
  const hull = new THREE.Mesh(o.hullGeo || geo, !on ? hullPushP : o.hullGeo && !o.hullPush ? hullFlat : hullPush)
  hull.renderOrder = -1
  const holder = new THREE.Group(); holder.add(hull, mesh)
  if (o.pos) holder.position.set(o.pos[0], o.pos[1], o.pos[2] || 0)
  if (o.rot) holder.rotation.set(o.rot[0], o.rot[1], o.rot[2])
  group.add(holder)
  const p = { mesh, hull, basic, toon, tint: o.tint || null, color, noHull: !!o.noHull }
  parts.push(p)
  return p
}
function paint(p, hex) { p.color = hex; p.basic.color.set(hex); p.toon.uniforms.uColor.value.set(hex) }
// затемнение «стебелька»: то же отношение светлоты, что у #6b4cff к #aa8dff
const STEM_L = 0.64902 / 0.77647
function shadeOf(hex) {
  const c = new THREE.Color(hex), hsl = { h: 0, s: 0, l: 0 }
  c.getHSL(hsl)
  return '#' + c.setHSL(hsl.h, hsl.s, Math.max(0.08, hsl.l * STEM_L)).getHexString()
}
function paintTinted(av, hex) {
  const base = hex === '#reset' ? av.color : hex
  av.baseHex = base; av.tk = -1
  for (const p of av.tinted) paint(p, p.tint === 'dim' ? shadeOf(base) : base)
}
function applyStyle() { for (const p of parts) { p.mesh.material = state.toon ? p.toon : p.basic; p.hull.visible = state.outline && !p.noHull } }

// плоская деталь по контуру: экструзия со скруглённой фаской; контур-оболочка — экструзия раздутой формы
function extrudeFromPts(pts, c, T, bevel, flipY) {
  const sh = new THREE.Shape(pts.map(p => new THREE.Vector2(p[0] - c[0], -(p[1] - c[1]))))
  const depth = Math.max(0.01, T - 2 * bevel)
  const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 5, curveSegments: 1 })
  g.translate(0, 0, -depth / 2); g.computeVertexNormals()
  return g
}
// center — точка начала координат модели (SVG-координаты); pivot задаёт позицию детали
function sdPart(group, sd, c, o) {
  const N = o.N || 200, rmax = o.rmax || 60
  const pts = outline(sd, c[0], c[1], N, rmax)
  const hullPts = outline((x, y) => sd(x, y) - OUTLINE_W, c[0], c[1], N, rmax + 4)
  const T = o.T, b = o.bevel
  const geo = extrudeFromPts(pts, o.origin || c, T, b)
  const hullGeo = extrudeFromPts(hullPts, o.origin || c, T + 2 * OUTLINE_W, b)
  return addPart(group, geo, o.color, { hullGeo, tint: o.tint, pos: [0, 0, o.z || 0] })
}
const flipV = p => new THREE.Vector3(p[0], -p[1], 0)
function tubeAlong(group, pts2d, r, color, tint) {
  const curve = new THREE.CatmullRomCurve3(pts2d.map(flipV))
  const geo = new THREE.TubeGeometry(curve, Math.max(8, pts2d.length * 2), r, 10, false)
  const p = addPart(group, geo, color, { tint })
  // скругление концов
  for (const q of [pts2d[0], pts2d[pts2d.length - 1]]) addPart(group, new THREE.SphereGeometry(r, 14, 10), color, { tint, pos: [q[0], -q[1], 0] })
}

// ───────────────────────── геометрия из примитивов ─────────────────────────
const Zv = new THREE.Vector3(0, 0, 1)
function smooth(g) { g.deleteAttribute('uv'); g.deleteAttribute('normal'); const m = mergeVertices(g, 1e-4); m.computeVertexNormals(); return m }
const sphereG = (r, sx, sy, sz) => { const g = new THREE.SphereGeometry(r, 36, 24); g.scale(sx || 1, sy || 1, sz || 1); return smooth(g) }
const boxG = (w, h, d, r) => smooth(new RoundedBoxGeometry(w, h, d, 7, r))
const capsG = (r, len) => smooth(r > 10 ? new THREE.CapsuleGeometry(r, len, 14, 48) : new THREE.CapsuleGeometry(r, len, 6, 14))
const torusG = (R, tube, arc) => smooth(new THREE.TorusGeometry(R, tube, 12, 56, arc || Math.PI * 2))
function latheG(profile, seg) { return smooth(new THREE.LatheGeometry(profile.map(p => new THREE.Vector2(p[0], p[1])), seg || 48)) }
// скруглённый цилиндр с вертикальной осью
function roundCylG(r, h, e) {
  const pr = [[0, -h / 2]]; const arc = (cx, cy, a0, a1) => { for (let i = 0; i <= 8; i++) { const a = a0 + (a1 - a0) * i / 8; pr.push([cx + e * Math.cos(a), cy + e * Math.sin(a)]) } }
  arc(r - e, -h / 2 + e, -Math.PI / 2, 0); arc(r - e, h / 2 - e, 0, Math.PI / 2); pr.push([0, h / 2]); return latheG(pr)
}
// конус с сильно скруглённой вершиной; ось +Y, основание в y=0
function roundConeG(rb, hc, rt, seg) {
  const d = Math.hypot(rb, hc), phi = Math.atan2(hc, -rb), beta = Math.asin(rt / d), L = Math.sqrt(d * d - rt * rt)
  const T = [rb + L * Math.cos(phi - beta), L * Math.sin(phi - beta)], a0 = Math.atan2(T[1] - hc, T[0])
  const pr = [[0, 0], [rb, 0], T]
  for (let i = 1; i <= 10; i++) { const a = a0 + (Math.PI / 2 - a0) * i / 10; pr.push([rt * Math.cos(a), hc + rt * Math.sin(a)]) }
  return latheG(pr, seg)
}
// лист: линза длиной len вдоль +X, шириной wid, толщиной th
function leafG(len, wid, th) {
  const pr = []; for (let i = 0; i <= 16; i++) { const t = i / 16; pr.push([wid / 2 * Math.pow(Math.sin(Math.PI * t), 0.75), len * t]) }
  const g = new THREE.LatheGeometry(pr.map(p => new THREE.Vector2(p[0], p[1])), 24); g.rotateZ(-Math.PI / 2); g.scale(1, 1, th / wid); return smooth(g)
}
// сужающаяся трубка вдоль плоской кривой (языки пламени): r(t) → 0 со скруглённым кончиком
function taperG(pts, r0, rEnd) {
  const curve = new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(p[0], p[1], 0))), S = 36, RS = 18, pos = [], idx = [], rad = []
  for (let i = 0; i <= S; i++) {
    const u = i / S, t = 1 - Math.pow(1 - u, 1.7), P = curve.getPointAt(t), Tg = curve.getTangentAt(t)
    const N = new THREE.Vector3(-Tg.y, Tg.x, 0), r = Math.max(0.4, r0 * (1 - (1 - (rEnd || 0.25)) * t) * Math.sqrt(1 - Math.pow(t, 7)))
    for (let j = 0; j < RS; j++) { const a = j / RS * Math.PI * 2, c = Math.cos(a) * r, s = Math.sin(a) * r; pos.push(P.x + N.x * c, P.y + N.y * c, s); rad.push(N.x * Math.cos(a), N.y * Math.cos(a), Math.sin(a)) }
  }
  for (let i = 0; i < S; i++) for (let j = 0; j < RS; j++) { const a = i * RS + j, b = i * RS + (j + 1) % RS, c = (i + 1) * RS + (j + 1) % RS, d = (i + 1) * RS + j; idx.push(a, b, d, b, c, d) }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals()
  // для контура сдвиг идёт по радиусу кольца (на изгибах трубки вычисленные нормали складываются и дают «заусенцы»)
  const hg = new THREE.BufferGeometry(); hg.setAttribute('position', g.attributes.position); hg.setIndex(idx); hg.setAttribute('normal', new THREE.Float32BufferAttribute(rad, 3))
  g.userData.hull = hg
  return g
}
// «надутая» фигура: контур по SDF (модельные координаты, y вверх), профиль высоты z = T·√(1−(1−d/D)²) — выпуклая, к краю закругляется
function inflateG(sd, c, rmax, T, D, N, M) {
  N = N || 128; M = M || 18
  const B = outline(sd, c[0], c[1], N, rmax), pos = [], idx = []
  const h = d => T * Math.sqrt(Math.max(0, 1 - Math.pow(1 - Math.min(Math.max(d, 0) / D, 1), 2)))
  const fr = [], bk = []
  const zc = h(-sd(c[0], c[1])); fr.push([pos.length / 3]); pos.push(c[0], c[1], zc); bk.push([pos.length / 3]); pos.push(c[0], c[1], -zc)
  for (let i = 1; i <= M; i++) {
    const t = 1 - Math.pow(1 - i / M, 2), f = [], b = []
    for (let j = 0; j < N; j++) {
      const x = c[0] + t * (B[j][0] - c[0]), y = c[1] + t * (B[j][1] - c[1]), z = i === M ? 0 : h(-sd(x, y))
      f.push(pos.length / 3); pos.push(x, y, z)
      if (i === M) b.push(f[j]); else { b.push(pos.length / 3); pos.push(x, y, -z) }
    }
    fr.push(f); bk.push(b)
  }
  for (let j = 0; j < N; j++) { const j2 = (j + 1) % N; idx.push(fr[0][0], fr[1][j], fr[1][j2]); idx.push(bk[0][0], bk[1][j2], bk[1][j]) }
  for (let i = 1; i < M; i++) for (let j = 0; j < N; j++) {
    const j2 = (j + 1) % N
    idx.push(fr[i][j], fr[i + 1][j], fr[i + 1][j2], fr[i][j], fr[i + 1][j2], fr[i][j2])
    idx.push(bk[i][j], bk[i + 1][j2], bk[i + 1][j], bk[i][j], bk[i][j2], bk[i + 1][j2])
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g
}

// ───────────────────────── глаза: общие для всех моделей (AVATAR из avatar-rules.js) ─────────────────────────
const capCache = {}, arcCache = {}
const EYE = { w: AV.EYE_W, h: AV.EYE_H, gap: AV.EYE_GAP, y: -AV.EYE_Y }       // y вверх
const EYE_EMBED = 0.9                                                         // глубина посадки в поверхность
function pillGeo() { return capCache.p || (capCache.p = (() => { const g = new THREE.CapsuleGeometry(EYE.w / 2, Math.max(0.01, EYE.h - EYE.w), 6, 16); g.scale(1, 1, 0.45); return g })()) }
function arcGeo(up) {
  const key = up ? 'u' : 'd'
  if (arcCache[key]) return arcCache[key]
  const m = AV.arcD(0, 0, up, 1).match(/M(-?[\d.]+) (-?[\d.]+) Q(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)/).slice(1).map(Number)
  const r = (up ? AV.ARC_W : AV.ARC_W_SAD) / 2
  const c = new THREE.QuadraticBezierCurve3(new THREE.Vector3(m[0], -m[1], 0), new THREE.Vector3(m[2], -m[3], 0), new THREE.Vector3(m[4], -m[5], 0))
  const tube = new THREE.TubeGeometry(c, 24, r, 10, false)
  const s0 = new THREE.SphereGeometry(r, 12, 8).translate(m[0], -m[1], 0), s1 = new THREE.SphereGeometry(r, 12, 8).translate(m[4], -m[5], 0)
  const g = mergeGeos([tube, s0, s1]); g.scale(1, 1, 0.45)
  return arcCache[key] = g
}
function mergeGeos(list) {
  const pos = [], idx = []; let off = 0
  for (const g of list) { const p = g.attributes.position; for (let i = 0; i < p.count; i++) pos.push(p.getX(i), p.getY(i), p.getZ(i)); const ix = g.index; for (let i = 0; i < ix.count; i++) idx.push(ix.getX(i) + off); off += p.count }
  const m = new THREE.BufferGeometry(); m.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); m.setIndex(idx); return m
}
// карта высот лица: лучи вдоль -Z по поверхности модели (только «лицевые» меши)
const FG = { x0: -17, nx: 28, st: 1.25, y0r: -11, ny: 18 }
const EYE_LIFT = 0.3
function buildFace(av) {
  av.head.updateMatrixWorld(true)
  { const bb = new THREE.Box3().setFromObject(av.head); av.anc = { R: bb.max.x, L: bb.min.x, T: bb.max.y, B: bb.min.y, F: bb.max.z, sx: Math.min(bb.max.x + 13, 41), lx: Math.max(bb.min.x - 13, -41), top: Math.min(bb.max.y + 2, 34) } }
  const rc = new THREE.Raycaster(), ey = av.eyeY, nx = FG.nx, ny = FG.ny, z = new Float32Array(nx * ny).fill(NaN)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    rc.set(new THREE.Vector3(FG.x0 + i * FG.st, ey + FG.y0r + j * FG.st, 300), new THREE.Vector3(0, 0, -1))
    const hit = rc.intersectObjects(av.face, false)[0]; if (hit) z[j * nx + i] = hit.point.z
  }
  let fill = NaN; for (let k = 0; k < z.length; k++) if (!isNaN(z[k])) { fill = Math.min(isNaN(fill) ? 1e9 : fill, z[k]) }
  for (let k = 0; k < z.length; k++) if (isNaN(z[k])) z[k] = isNaN(fill) ? 0 : fill - 3
  av.fz = z
  // глаза: геометрия каждого глаза проецируется вдоль -Z на поверхность (по вершинам), поэтому в анфас форма не искажается, а на повороте повторяет кривизну
  av.eyes = { items: [] }
  const mkEyeDyn = () => { const g = discG(PN, PM); const m = new THREE.Mesh(g, eyeMat); m.frustumCulled = false; av.head.add(m); return { mesh: m, base: null } }
  const mkEye = (geo) => { const g = geo.clone(); const m = new THREE.Mesh(g, eyeMat); m.frustumCulled = false; av.head.add(m); return { mesh: m, base: Float32Array.from(g.attributes.position.array) } }
  for (const sx of [-1, 1]) av.eyes.items.push({ sx, pill: mkEyeDyn(), hap: mkEye(arcGeo(true)), sad: mkEye(arcGeo(false)) })
}
function faceZ(av, x, y) {
  const fx = clamp((x - FG.x0) / FG.st, 0, FG.nx - 1.001), fy = clamp((y - av.eyeY - FG.y0r) / FG.st, 0, FG.ny - 1.001), i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, z = av.fz, n = FG.nx
  return (z[j * n + i] * (1 - u) + z[j * n + i + 1] * u) * (1 - v) + (z[(j + 1) * n + i] * (1 - u) + z[(j + 1) * n + i + 1] * u) * v
}

// диск-«веер» с кольцами: центр + M колец по N точек (CCW); вершины задаются позже
const PN = 40, PM = 4
function discG(N, M) {
  const g = new THREE.BufferGeometry(), idx = []
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array((1 + N * M) * 3), 3))
  for (let j = 0; j < N; j++) idx.push(0, 1 + j, 1 + (j + 1) % N)
  for (let i = 1; i < M; i++) for (let j = 0; j < N; j++) { const a = 1 + (i - 1) * N + j, b = 1 + (i - 1) * N + (j + 1) % N, c = a + N, d = b + N; idx.push(a, c, d, a, d, b) }
  g.setIndex(idx); return g
}
// глаз-пилюля как процедурный контур: капсула (радиус = половина ширины) ∩ полуплоскости-«веки», стык скруглён.
// высота < ширины — горизонтальная «чёрточка» с полукруглыми концами (в пределе круг), острых краёв нет
function layoutPill(av, it, ex, ey, sxy, sy, lid) {
  const pos = it.pill.mesh.geometry.attributes.position
  const W = EYE.w * sxy, H = Math.max(1.6, EYE.h * sy), hh = H / 2, planes = []
  const cx0 = it.sx * EYE.gap / 2 + ex, cy0 = av.eyeY - ey
  if (lid) {
    const add = (w, y0, k) => { if (w > 0.01) planes.push({ y0: Math.max(y0, -hh + 1.7), k, n: Math.sqrt(1 + k * k) }) }
    add(lid.a, hh * (1 - 0.54 * lid.a), 0.18 * hh * lid.a * it.sx)
    add(lid.s, hh * (1 - 0.54 * lid.s), -0.18 * hh * lid.s * it.sx)
    add(lid.f, hh * (1 - 0.88 * lid.f), 0)
  }
  const rc = planes.length ? Math.min(1.35, Math.min(W, H) * 0.45) : 0
  const vert = H >= W, aa = Math.abs(H - W) / 2, rw = Math.min(W, H) / 2
  const sd = (x, y) => {
    const dx = vert ? x : x - clamp(x, -aa, aa), dy = vert ? y - clamp(y, -aa, aa) : y
    let d = Math.hypot(dx, dy) - rw + rc
    for (const p of planes) d = Math.max(d, (y - p.y0 - p.k * x) / p.n + rc)
    return d - rc
  }
  let sx = 0, sy2 = 0, cnt = 0
  for (let i = -3; i <= 3; i++) for (let j = -6; j <= 6; j++) { const x = i * W / 7, y = j * H / 12; if (sd(x, y) < 0) { sx += x; sy2 += y; cnt++ } }
  const cx = cnt ? sx / cnt : 0, cy = cnt ? sy2 / cnt : -hh, D = Math.max(0.5, Math.min(W, H) / 2), Zm = 0.45 * Math.min(W, H) / 2
  const O = cnt ? outline(sd, cx, cy, PN, Math.max(W, H)) : null
  const put1 = (i, x, y) => { const d = cnt ? Math.max(0, -sd(x, y)) : 0, t = Math.min(1, d / D); pos.setXYZ(i, cx0 + x, cy0 + y, faceZ(av, cx0 + x, cy0 + y) + EYE_LIFT + Zm * Math.sqrt(1 - (1 - t) * (1 - t))) }
  put1(0, cx, cy)
  for (let i = 1; i <= PM; i++) for (let j = 0; j < PN; j++) { const t = i / PM, x = O ? cx + t * (O[j][0] - cx) : cx, y = O ? cy + t * (O[j][1] - cy) : cy; put1(1 + (i - 1) * PN + j, x, y) }
  pos.needsUpdate = true
}
// ex, ey — сдвиг зрачков по лицу; sy, sz — масштабы формы (моргание, появление дуг)
function layoutEye(av, it, kind, ex, ey, sxy, sy, sz, lid) {
  if (kind === 'pill') return layoutPill(av, it, ex, ey, sxy, sy, lid)
  const m = it[kind], pos = m.mesh.geometry.attributes.position, b = m.base, cx = it.sx * EYE.gap / 2 + ex, cy = av.eyeY - ey
  const hh = EYE.h / 2 * sy
  for (let i = 0, n = pos.count; i < n; i++) {
    const lx = b[3 * i] * sxy
    let ly = b[3 * i + 1] * sy
    if (lid) {   // веко: злость — срез к носу, грусть — срез наружу, скука — ровный срез сверху
      const u = b[3 * i] * -it.sx, cut = Math.max(lid.a * (0.27 + 0.09 * u), lid.s * (0.27 - 0.09 * u), lid.f * 0.44, 0)
      ly = Math.min(ly, Math.max(hh - cut * 2 * hh, -hh + 0.9 * sy))
    }
    const x = cx + lx, y = cy + ly
    pos.setXYZ(i, x, y, faceZ(av, x, y) + EYE_LIFT + Math.max(0, b[3 * i + 2]) * sz)
  }
  pos.needsUpdate = true
}

// ───────────────────────── модели ─────────────────────────
const AVATARS = []
function newAvatar(id, name, kind, color, eyeY) {
  const root = new THREE.Group(), pose = new THREE.Group(), head = new THREE.Group()
  root.add(pose); pose.add(head)
  return { id, name, kind, root, pose, head, color, tinted: [], eyes: null, face: [], eyeY: eyeY == null ? EYE.y : eyeY, phase: Math.random() * 6.28, sp: null, anim: 'idle' }
}
const rad = d => d * Math.PI / 180
// деталь модели: o.face — часть поверхности лица (для посадки глаз), o.tint — перекрашивается вместе с телом
function put(av, geo, color, o) {
  o = o || {}
  const p = addPart(o.parent || av.head, geo, color, { tint: o.tint, pos: o.pos, rot: o.rot, noHull: o.noHull, hullGeo: geo.userData.hull, hullPush: !!geo.userData.hull })
  if (o.face) av.face.push(p.mesh)
  if (o.tint) av.tinted.push(p)
  return p
}
const GREEN = '#3f9a63', LEAF = '#4fb870'
function grp(av, pos, rot) { const g = new THREE.Group(); g.position.set(pos[0], pos[1], pos[2] || 0); g.rotation.set(rot[0], rot[1], rot[2]); av.head.add(g); return g }
const smoothScale = (g, sx, sy, sz) => { const c = g.clone(); c.scale(sx, sy, sz); return smooth(c) }

function buildSunny() {
  const k = A3.K.sunny, av = newAvatar('sunny', k.name, 'bot', k.c), c = k.c
  put(av, sphereG(19.5), c, { tint: 1, face: 1 })
  const cone = roundConeG(6.4, 7.6, 3.5)
  // лучи чуть наклонены вперёд/назад вразнобой: сбоку кольцо не похоже на шестерёнку
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4, q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, a - Math.PI / 2)).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler((i % 2 ? 1 : -1) * rad(16), 0, 0)))
    const e = new THREE.Euler().setFromQuaternion(q, 'XYZ')
    put(av, cone, c, { tint: 1, pos: [15.2 * Math.cos(a), 15.2 * Math.sin(a), (i % 2 ? 1 : -1) * 2.2], rot: [e.x, e.y, e.z] })
  }
  return av
}
function buildPillow() {
  const av = newAvatar('pillow', 'Подушечка', 'bot', '#fad162'), c = '#fad162'
  put(av, inflateG((x, y) => sdRR(x, y, 22, 20, 10), [0, 0], 40, 14, 15), c, { tint: 1, face: 1 })
  return av
}
function buildMint() {
  const av = newAvatar('mint', 'Мятный', 'bot', '#68d094')
  put(av, capsG(19, 14), av.color, { tint: 1, face: 1 })          // таблетка: вертикальная капсула 38×48
  put(av, capsG(1.2, 3.5), GREEN, { pos: [0, 28, 0] })
  put(av, leafG(13, 5, 2.6), LEAF, { pos: [0.4, 29.6, 0], rot: [0.15, 0, rad(24)] })
  put(av, leafG(11.5, 4.6, 2.6), '#5cc07e', { pos: [-0.4, 29.2, 0], rot: [0.15, 0, rad(180 - 40)] })
  return av
}
function buildOcean() {
  const k = A3.K.ocean, av = newAvatar('ocean', k.name, 'bot', k.c), T = 20
  const p = sdPart(av.head, k.sd, [0, 0], { N: 240, rmax: 70, T, bevel: 5, color: k.c, tint: 'body' })
  av.face.push(p.mesh); av.tinted.push(p)
  put(av, new THREE.CylinderGeometry(1.5, 1.5, 11, 12), k.c, { tint: 1, pos: [0, 26.5, 0] })
  put(av, new THREE.SphereGeometry(3.6, 20, 14), k.c, { tint: 1, pos: [0, 34, 0] })
  return av
}
function buildBerry() {
  const av = newAvatar('berry', 'Ягодка', 'bot', '#f57abb')
  put(av, sphereG(21), av.color, { tint: 1, face: 1 })
  const stem = new THREE.CatmullRomCurve3([[0, 18.5], [0.5, 22.5], [2.4, 26.2]].map(p => new THREE.Vector3(p[0], p[1], 0)))
  put(av, smooth(new THREE.TubeGeometry(stem, 12, 1.3, 8, false)), GREEN)
  put(av, sphereG(1.3), GREEN, { pos: [2.4, 26.2, 0] })
  put(av, leafG(14, 5.4, 2.8), LEAF, { pos: [2.4, 26.2, 0], rot: [0.1, 0, rad(22)] })
  return av
}
// параметры сечения клина уха (общие для тела и розовой накладки)
function earLoft(bin, bout, tip, zHalf, tipR) {
  zHalf = zHalf || 3.4; tipR = tipR || 0.65
  const lerp2 = (p, q, t) => [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]
  const mid = [(bin[0] + bout[0]) / 2, (bin[1] + bout[1]) / 2]
  const ax = tip[0] - mid[0], ay = tip[1] - mid[1], aL = Math.hypot(ax, ay) || 1
  const at = t => {
    const pI = lerp2(bin, tip, t), pO = lerp2(bout, tip, t)
    const cx = (pI[0] + pO[0]) / 2, cy = (pI[1] + pO[1]) / 2
    const dx = pO[0] - pI[0], dy = pO[1] - pI[1], w = Math.hypot(dx, dy) / 2
    const ux = w > 1e-5 ? dx / (2 * w) : -ay / aL, uy = w > 1e-5 ? dy / (2 * w) : ax / aL
    return { cx, cy, w, ux, uy, t }
  }
  // стык скругления: ширина сечения ≈ tipR (или запас до кончика)
  let tJoin = 0.82
  for (let k = 0; k < 14; k++) { const e = at(tJoin); tJoin += ((e.w - tipR) / (aL || 1)) * 0.6; tJoin = clamp(tJoin, 0.45, 0.97) }
  const tEnd = Math.min(tJoin, 1 - tipR / aL)
  return { mid, ax, ay, aL, tEnd, tipR, zHalf, at, tip }
}
function earRz(L, t, tEnd) { return L.zHalf * Math.max(0, 1 - t / Math.max(tEnd, 1e-3)) + L.tipR * Math.min(1, t / Math.max(tEnd, 1e-3)) }
// клиновидное ухо со скруглённым (не игольчатым) кончиком
function wedgeEarG(bin, bout, tip, zHalf, tipR) {
  const L = earLoft(bin, bout, tip, zHalf, tipR), S = 20, CAP = 8, RS = 20, pos = [], idx = []
  const ring = (cx, cy, ux, uy, rx, rz) => { for (let j = 0; j < RS; j++) { const a = j / RS * Math.PI * 2; pos.push(cx + Math.cos(a) * rx * ux, cy + Math.cos(a) * rx * uy, Math.sin(a) * rz) } }
  for (let i = 0; i <= S; i++) {
    const t = L.tEnd * i / S, e = L.at(t), rz = earRz(L, t, L.tEnd)
    ring(e.cx, e.cy, e.ux, e.uy, e.w, rz)
  }
  const eJ = L.at(L.tEnd), rCap = Math.max(L.tipR, 0.4), jx = eJ.cx, jy = eJ.cy, ux = eJ.ux, uy = eJ.uy
  const dx = L.ax / L.aL, dy = L.ay / L.aL
  for (let k = 1; k <= CAP; k++) {
    const ph = k / CAP * Math.PI / 2, rad = rCap * Math.cos(ph), off = rCap * Math.sin(ph)
    ring(jx + dx * off, jy + dy * off, ux, uy, rad, rad)
  }
  const capI = pos.length / 3
  pos.push(jx + dx * rCap, jy + dy * rCap, 0)
  const rings = S + 1 + CAP
  for (let i = 0; i < rings - 1; i++) for (let j = 0; j < RS; j++) {
    const a = i * RS + j, b = i * RS + (j + 1) % RS, c = (i + 1) * RS + (j + 1) % RS, d = (i + 1) * RS + j
    idx.push(a, b, d, b, c, d)
  }
  const last = (rings - 1) * RS
  for (let j = 0; j < RS; j++) idx.push(last + j, last + (j + 1) % RS, capI)
  for (let j = 1; j < RS - 1; j++) idx.push(0, j + 1, j)
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx)
  return smooth(g)
}
// розовая середина: тонкая пластина на лицевой поверхности того же уха (без зазора, внутри контура)
function wedgeEarFrontG(bin, bout, tip, zHalf, tipR, t0, t1, uIn, lift, thick) {
  const L = earLoft(bin, bout, tip, zHalf, tipR)
  t0 = t0 || 0.16; t1 = Math.min(t1 || 0.68, L.tEnd * 0.92); uIn = uIn == null ? 0.24 : uIn
  lift = lift == null ? 0.14 : lift; thick = thick || 0.22
  const ST = 14, SU = 10, pos = [], idx = []
  const putV = (t, u, zadd) => {
    const e = L.at(t), rz = earRz(L, t, L.tEnd), um = Math.max(-1, Math.min(1, u * (1 - uIn)))
    const zf = rz * Math.sqrt(Math.max(0, 1 - um * um))
    pos.push(e.cx + um * e.w * e.ux, e.cy + um * e.w * e.uy, zf + zadd)
  }
  for (let i = 0; i <= ST; i++) {
    const t = t0 + (t1 - t0) * i / ST
    for (let j = 0; j <= SU; j++) { const u = -1 + 2 * j / SU; putV(t, u, lift); putV(t, u, lift - thick) }
  }
  const cols = (SU + 1) * 2
  for (let i = 0; i < ST; i++) for (let j = 0; j < SU; j++) {
    const a = i * cols + 2 * j, b = a + 2, c = (i + 1) * cols + 2 * j, d = c + 2
    idx.push(a, c, b, b, c, d)           // лицевая
    idx.push(a + 1, b + 1, c + 1, b + 1, d + 1, c + 1) // тыльная
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx)
  return smooth(g)
}
// розовая середина уха: меньший треугольник со скруглёнными вершинами, лежит на лицевой поверхности уха (проекция лучами)
function earInnerG(earGeo, A, B, C, k, r, lift) {
  // k = отступ внутрь от краёв уха: треугольник сжимается к инцентру на (k + r), затем скругляется на r
  const la = Math.hypot(B[0] - C[0], B[1] - C[1]), lb = Math.hypot(A[0] - C[0], A[1] - C[1]), lc = Math.hypot(A[0] - B[0], A[1] - B[1]), per = la + lb + lc
  const I = [(la * A[0] + lb * B[0] + lc * C[0]) / per, (la * A[1] + lb * B[1] + lc * C[1]) / per]
  const area = Math.abs((B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1])) / 2, rho = 2 * area / per
  const t = Math.max(0.15, (rho - k - r) / rho), sh = p => [I[0] + (p[0] - I[0]) * t, I[1] + (p[1] - I[1]) * t]
  const tri = [sh(A), sh(B), sh(C)], sd0 = polySD(tri), sd = (x, y) => sd0(x, y) - r
  const c0 = centroid(tri), N = 84, M = 10, O = outline(sd, c0[0], c0[1], N, 40)
  const mesh = new THREE.Mesh(earGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })), rc = new THREE.Raycaster()
  let zl = 0
  const zAt = (x, y) => { rc.set(new THREE.Vector3(x, y, 60), new THREE.Vector3(0, 0, -1)); const h = rc.intersectObject(mesh, false)[0]; if (h) zl = h.point.z; return zl + lift }
  const pos = [c0[0], c0[1], zAt(c0[0], c0[1])], idx = []
  for (let i = 1; i <= M; i++) { const t = i / M; for (let j = 0; j < N; j++) { const x = c0[0] + t * (O[j][0] - c0[0]), y = c0[1] + t * (O[j][1] - c0[1]); pos.push(x, y, zAt(x, y)) } }
  for (let j = 0; j < N; j++) idx.push(0, 1 + j, 1 + (j + 1) % N)
  for (let i = 1; i < M; i++) for (let j = 0; j < N; j++) { const a = 1 + (i - 1) * N + j, b = 1 + (i - 1) * N + (j + 1) % N; idx.push(a, a + N, b, b, a + N, b + N) }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g
}
function buildKitty() {
  const av = newAvatar('kitty', 'Котик', 'bot', '#ffb286', 2), c = av.color
  // пятиугольник вершиной вверх, вершины сильно скруглены; глубина чуть меньше прежней
  const off = 9.5, R = 22.5 + 1.8 - off
  const pent = polySD(ngon(0, 0, R, 5).map(p => [p[0], -p[1]])), sd = (x, y) => pent(x, y) - off
  put(av, inflateG(sd, [0, 1], 40, 12.5, 9, 160, 24), c, { tint: 1, face: 1 })
  // уши на 60 % шире и чуть больше, кончик скруглён; розовая середина лежит на лицевой грани
  const P0 = [0, R], P1 = [R * Math.sin(Math.PI * 2 / 5), R * Math.cos(Math.PI * 2 / 5)]
  const ux = P1[0] - P0[0], uy = P1[1] - P0[1], Ln = Math.hypot(ux, uy)
  const nx = -uy / Ln, ny = ux / Ln
  const sink = 3.0
  const onSlope = (t, sk) => [P0[0] + t * ux + (off - sk) * nx, P0[1] + t * uy + (off - sk) * ny]
  const Bout = onSlope(0.90, sink), Bin = onSlope(0.10, sink)
  const Q = onSlope(0.75, 0)
  const Tip = [Q[0] + 0.15, Q[1] + 18.8]
  const mid = [(Bin[0] + Bout[0]) / 2, (Bin[1] + Bout[1]) / 2]
  const loc = (p, sx) => [sx * p[0] - sx * mid[0], p[1] - mid[1]]
  const zH = 4.0, tR = 2.5
  for (const sx of [-1, 1]) {
    const A = loc(Tip, sx), B = loc(Bout, sx), C = loc(Bin, sx)
    const eg = grp(av, [sx * mid[0], mid[1], 0], [0.28, 0, 0])
    const earGeo = wedgeEarG(C, B, A, zH, tR)
    put(av, earGeo, c, { tint: 1, parent: eg })
    // розовый треугольник — только в видимой (выступающей над головой) части уха, целиком
    const up = (p, t) => [p[0] + (A[0] - p[0]) * t, p[1] + (A[1] - p[1]) * t]
    const pk = put(av, earInnerG(earGeo, A, up(B, -0.08), up(C, -0.08), 1.75, 1.2, 0.1), '#ffc7e2', { parent: eg, noHull: true })
    for (const mt of [pk.basic, pk.toon]) { mt.polygonOffset = true; mt.polygonOffsetFactor = -2; mt.polygonOffsetUnits = -4 }
  }
  return av
}
function ghostG(R, yb, yd, A, n) {
  const rows = []   // [r, y, вес волны]
  const sm = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }
  rows.push([0, yb, 0])
  for (let i = 1; i <= 6; i++) rows.push([(R - 3) * i / 6, yb, i / 6])
  for (let i = 1; i <= 6; i++) { const a = -Math.PI / 2 + i / 6 * Math.PI / 2; rows.push([R - 3 + 3 * Math.cos(a), yb + 3 + 3 * Math.sin(a), 1]) }
  for (let i = 1; i <= 10; i++) { const y = yb + 3 + (yd - yb - 3) * i / 10; rows.push([R, y, 1 - sm(yb + 3, yb + 14, y)]) }
  for (let i = 1; i <= 14; i++) { const a = i / 14 * Math.PI / 2; rows.push([R * Math.cos(a), yd + R * Math.sin(a), 0]) }
  const SEG = 144, P = rows.length, pos = [], idx = []
  for (let j = 0; j <= SEG; j++) {
    const phi = j / SEG * Math.PI * 2, f = (n * phi / (2 * Math.PI)) % 1, sx = f * 2 - 1, lobe = A * Math.sqrt(Math.max(0, 1 - sx * sx))
    for (const [r, y, w] of rows) pos.push(r * Math.sin(phi), y - lobe * w, r * Math.cos(phi))
  }
  for (let j = 0; j < SEG; j++) for (let i = 0; i < P - 1; i++) { const a = i + j * P, b = i + (j + 1) * P, c = b + 1, d = a + 1; idx.push(a, b, d, c, d, b) }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx)
  return smooth(g)
}
function buildGhost() {
  const av = newAvatar('ghost', 'Призрак', 'bot', '#e3dbff', 3)
  // половина цилиндра с куполом; подол — одно тело с 9 одинаковыми «хвостиками»-лепестками (без отдельных деталей, контур чистый)
  put(av, ghostG(21, -17, 3, 6.5, 9), av.color, { tint: 1, face: 1 })
  return av
}
function buildSky() {
  const av = newAvatar('sky', 'Наушники', 'bot', '#8fb0ff'), cup = '#5d74c9'
  put(av, boxG(44, 38, 30, 12), av.color, { tint: 1, face: 1 })
  put(av, torusG(27.4, 1.7, Math.PI), cup)                                 // дуга: зазор от головы, концы уходят в чашки
  for (const sx of [-1, 1]) {                                                // чашки-диски шире и круглые: стык дуги закрыт целиком
    put(av, roundCylG(9.4, 8.5, 2.2), cup, { pos: [sx * 25.6, 0, 0], rot: [0, 0, Math.PI / 2] })
    put(av, roundCylG(5.2, 9.6, 1.2), '#7f95e0', { pos: [sx * 25.6, 0, 0], rot: [0, 0, Math.PI / 2], noHull: true })   // светлая накладка на внешней стороне
  }
  return av
}
function buildLime() {
  const av = newAvatar('lime', 'Корона', 'bot', '#bfe36d'), c = av.color
  put(av, roundCylG(21, 40, 3), c, { tint: 1, face: 1 })                   // тело — цилиндр
  const sp = roundConeG(3.7, 6.8, 1.6, 5)                                  // пятигранная пирамида со скруглённой вершиной
  for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; put(av, sp, c, { tint: 1, pos: [11.5 * Math.cos(a), 19.4, 11.5 * Math.sin(a)], rot: [0, Math.PI / 2 - a + Math.PI / 5, 0] }) }
  return av
}
// лист-ухо: заострённая линза вдоль +Y (от y=0 до len), почти не скруглена на конце
function earG(len, wid, th) {
  const tipR = Math.max(1.6, wid * 0.22), body = Math.max(len - tipR, len * 0.75), pr = []
  for (let i = 0; i <= 18; i++) {
    const t = i / 18, y = body * t, r = wid / 2 * Math.pow(Math.sin(Math.PI * y / len), 0.55)
    pr.push([Math.max(r, i === 18 ? tipR * 0.85 : r), y])
  }
  const rJ = pr[pr.length - 1][0], yJ = pr[pr.length - 1][1]
  for (let i = 1; i <= 10; i++) { const a = i / 10 * Math.PI / 2; pr.push([rJ * Math.cos(a), yJ + rJ * Math.sin(a)]) }
  pr.push([0, yJ + rJ])
  const g = new THREE.LatheGeometry(pr.map(p => new THREE.Vector2(p[0], p[1])), 32); g.scale(1, 1, th / wid); return smooth(g)
}
function buildBunny() {
  const av = newAvatar('bunny', 'Зайка', 'bot', '#d4bfff'), c = av.color
  put(av, sphereG(21), c, { tint: 1, face: 1 })
  for (const sx of [-1, 1]) {
    const eg = grp(av, [sx * 8.4, 13.5, -2], [0.2, 0, -sx * rad(11)])
    put(av, earG(24, 10.4, 6.4), c, { tint: 1, parent: eg })
    // розовая полоска: от верха уха вниз, до шара и чуть глубже (внутрь головы)
    put(av, earG(22.5, 4.4, 2.8), '#ffc7e2', { parent: eg, pos: [0, -5, 2.9], noHull: true })
  }
  return av
}
// Огонёк: «надутый» контур из SVG-референса (путь: M32 12 C39 21 52 27 52 39 A20 20 0 0 1 12 39 C12 31 18 27 22 22 C23 27 26 29 28 29 C27 22 29 16 32 12 Z)
const EMB_S = 1.15, EMB_O = [32, 38]
const embPts = (() => {
  // капля: язычки пламени только в верхней части, выше уровня глаз; на уровне глаз выемки нет
  let pts = [[32, 8]].concat(cubic([32, 8], [39, 19], [52, 27], [52, 39], 18))
  for (let i = 1; i <= 36; i++) { const a = i / 36 * Math.PI; pts.push([32 + 20 * Math.cos(a), 39 + 20 * Math.sin(a)]) }
  pts = pts.concat(cubic([12, 39], [12, 32], [17, 25], [20.2, 18.6], 14))
  // скруглённый кончик левого язычка (без острого стыка двух кубик, дававшего артефакты)
  pts = pts.concat(cubic([20.2, 18.6], [20.4, 16.8], [22.2, 16.4], [23.2, 18.4], 12))
  pts = pts.concat(cubic([23.2, 18.4], [24, 21], [25.5, 23], [27, 23], 8), cubic([27, 23], [27, 17], [29, 12], [32, 8], 14).slice(0, -1))
  return pts.map(p => [(p[0] - EMB_O[0]) * EMB_S, (EMB_O[1] - p[1]) * EMB_S])
})()
// сглаживание поля расстояний (усреднение по кольцу): убирает острый «гребень» у выемки, поверхность под глазами остаётся плавной
const blurSD = (sd, r) => (x, y) => { let t = sd(x, y); for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; t += sd(x + r * Math.cos(a), y + r * Math.sin(a)) } return t / 9 }
function buildEmber() {
  const av = newAvatar('ember', 'Огонёк', 'bot', '#ffb286', 0.6)
  const c0 = [(29 - EMB_O[0]) * EMB_S, (EMB_O[1] - 44) * EMB_S]
  put(av, inflateG((x, y) => polySD(embPts)(x, y) - 0.7, c0, 60, 15, 17, 280, 28), av.color, { tint: 1, face: 1 })
  return av
}
function buildGrape() {
  const av = newAvatar('grape', 'Виноград', 'bot', '#aa8dff')
  put(av, boxG(44, 40, 28, 13), av.color, { tint: 1, face: 1 })
  put(av, capsG(1.3, 7), shadeOf(av.color), { tint: 'dim', pos: [0, 24, 0] })
  put(av, sphereG(4.6), av.color, { tint: 1, pos: [0, 31.5, 0] })
  put(av, torusG(4.6, 1.2), shadeOf(av.color), { tint: 'dim', pos: [0, 31.5, 0] })
  return av
}

// геометрические фигуры: шаблон 64×64 (shapes.py), центр (32,34), масштаб SC; sd — в модельных координатах (y вверх)
const SC = 1.25
const toSvg = (x, y) => [32 + x / SC, 34 - y / SC]
const mkSd = sdSvg => (x, y) => sdSvg(...toSvg(x, y)) * SC
const SHAPES = {
  circle:   { name: 'Кружок',      c: '#6fc3ff' },
  square:   { name: 'Квадратик',   c: '#7b8cff' },
  diamond:  { name: 'Ромбик',      c: '#3fd6c4', sd: (() => { const s = polySD([[32, 11], [55, 34], [32, 57], [9, 34]]); return mkSd((x, y) => s(x, y) - 0.8) })(), ctr: [32, 34], T: 12, D: 5.5, N: 200 },
  hexagon:  { name: 'Шестиугольник', c: '#b6d95a', sd: (() => { const s = polySD(Array.from({ length: 6 }, (_, k) => { const a = k * Math.PI / 3; return [32 + 16.5 * Math.cos(a), 34 + 16.5 * Math.sin(a)] })); return mkSd((x, y) => s(x, y) - 5.3) })(), ctr: [32, 34], T: 12, D: 6, N: 200 },
  star:     { name: 'Звёздочка',   c: '#e49bff', dy: 3, sd: (() => { const s = polySD(ngon(32, 37, 23, 5, 12.5)); return mkSd((x, y) => s(x, y) - 2.5) })(), ctr: [32, 37], T: 11, D: 12, N: 200 },
  heart:    { name: 'Сердечко',    c: '#ff6b80', sd: (() => {
      const p0 = [32, 54], pts = [p0].concat(cubic(p0, [14, 42], [9, 31], [12.5, 23.5], 14), cubic([12.5, 23.5], [16, 16], [26, 15.5], [32, 23.5], 14), cubic([32, 23.5], [38, 15.5], [48, 16], [51.5, 23.5], 14), cubic([51.5, 23.5], [55, 31], [50, 42], [32, 54], 14).slice(0, -1))
      const s = polySD(pts); return mkSd((x, y) => s(x, y) - 1.5) })(), ctr: [32, 35], T: 15, D: 20, N: 200 },
  triangle: { name: 'Треугольник', c: '#ff9a3c', dy: 8, sd: (() => { const ic = [32, 38.24], k = 0.762, s = polySD([[32, 14], [52, 50], [12, 50]].map(v => [ic[0] + k * (v[0] - ic[0]), ic[1] + k * (v[1] - ic[1])])); return mkSd((x, y) => s(x, y) - 4) })(), ctr: [32, 38], T: 11, D: 6, N: 200 }
}
const SHAPE_ORDER = ['circle', 'square', 'diamond', 'hexagon', 'star', 'heart', 'triangle']
function buildShape(id) {
  const s = SHAPES[id], av = newAvatar(id, s.name, 'shape', s.c, EYE.y - (s.dy || 0) * SC * 0.8)
  if (id === 'circle') put(av, sphereG(21), s.c, { tint: 1, face: 1 })
  else if (id === 'square') put(av, boxG(40, 40, 40, 3.5), s.c, { tint: 1, face: 1 })
  else { const c = [(s.ctr[0] - 32) * SC, -(s.ctr[1] - 34) * SC]; put(av, inflateG(s.sd, c, 60, s.T, s.D, s.N || 128, 26), s.c, { tint: 1, face: 1 }) }
  return av
}
const BOT_BUILDERS = [buildSunny, buildPillow, buildMint, buildOcean, buildBerry, buildKitty, buildGhost, buildSky, buildLime, buildBunny, buildEmber, buildGrape]

// ───────────────────────── пружины и анимации ─────────────────────────
class Spring {
  constructor(x, k, c) { this.x = x; this.v = 0; this.t = x; this.k = k || 150; this.c = c || 13 }
  step(dt, snap) { if (snap) { this.x = this.t; this.v = 0; return } const n = Math.max(1, Math.ceil(dt / 0.006)), h = dt / n; for (let i = 0; i < n; i++) { this.v += (this.k * (this.t - this.x) - this.c * this.v) * h; this.x += this.v * h } }
  set(v) { this.x = v; this.v = 0; this.t = v }
}
// ───────────────────────── пропсы для состояний (процедурные, плоская заливка) ─────────────────────────
const PC = { ink: '#6b4cff', dark: '#3b2f86', yel: '#ffc93c', blue: '#4aa8ff', blue2: '#2f7fd6', green: '#35c27a', red: '#ff5d6c', paper: '#fff1cc', grey: '#b8b0d9', lilac: '#d6ccff', glass: '#cfe8ff', wood: '#d9944f', cloud: '#c3cbe6', feather: '#a993ff', screen: '#bff0d8' }
const PROPS = {}
const fr = x => x - Math.floor(x)
const ease = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x) }
const pop = x => { x = clamp(x, 0, 1); const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2) }
const bump = (x, a, b) => (x > a && x < b) ? Math.sin(Math.PI * (x - a) / (b - a)) : 0
function pgrp(name) { const g = new THREE.Group(); g.visible = false; g.userData.n = {}; PROPS[name] = g; return g }
function pp(g, geo, col, o) { o = o || {}; const p = addPart(o.parent || g, geo, col, { pos: o.pos, rot: o.rot, noHull: o.thin, prop: !!o.free }); if (o.name) g.userData.n[o.name] = p.mesh.parent; return p }
function seg(g, a, b, r, col, o) { const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy); return pp(g, capsG(r, Math.max(0.01, L)), col, Object.assign({ pos: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0], rot: [0, 0, -Math.atan2(dx, dy)] }, o)) }
const hcapL = (len, r) => { const g = capsG(r, len); g.rotateZ(Math.PI / 2); g.translate(len / 2 + r, 0, 0); return g }   // горизонтальная «строка», левый край в 0
const flat = (r, k) => sphereG(r, 1, 1, k || 0.35)
function symG(g, kind, col, parent, r) {   // + − × =
  r = r || 0.85; const L = 2.6, o = { parent }
  if (kind === '+' || kind === 'x') { const q = kind === 'x' ? Math.PI / 4 : 0, c = Math.cos(q) * L, s = Math.sin(q) * L; seg(g, [-c, -s], [c, s], r, col, o); seg(g, [s, -c], [-s, c], r, col, o) }
  if (kind === '-') seg(g, [-L, 0], [L, 0], r, col, o)
  if (kind === '=') { seg(g, [-L, 1.3], [L, 1.3], r, col, o); seg(g, [-L, -1.3], [L, -1.3], r, col, o) }
}
function buildProps() {
  let g, n
  // три точки для «печатаю» — это сам аватар, перекрашиваются в его цвет
  g = pgrp('dots'); g.userData.d = []; for (let i = 0; i < 3; i++) g.userData.d.push(pp(g, sphereG(6.4), '#999999', { free: true }))
  // два орбитальных кольца («ищу в интернете»): толщина чуть меньше дужки наушников
  for (let i = 0; i < 2; i++) { g = pgrp('ring' + i); pp(g, smooth(new THREE.TorusGeometry(30, 1.05, 10, 140)), i ? PC.blue : PC.ink, { thin: 1, free: 1 }) }
  // значок «e»: кольцо с разрывом + перекладина + орбитальная дужка
  g = pgrp('ie')
  { const e = new THREE.TorusGeometry(4.2, 1.35, 12, 48, Math.PI * 2 - 0.78); e.rotateZ(-0.22); pp(g, smooth(e), PC.blue, { free: 1 })
    pp(g, capsG(1.15, 6.4), PC.blue, { pos: [0, 0.25, 0], rot: [0, 0, Math.PI / 2], free: 1 })
    // жёлтая орбита-дужка как у IE: объёмный тор под наклоном, часть уходит за букву
    pp(g, smooth(new THREE.TorusGeometry(7.6, 1.05, 10, 64)), '#f5c518', { rot: [1.12, 0.18, 0.4], free: 1 }) }
  // спутник: корпус + 2 панели + штырь
  g = pgrp('sat')
  pp(g, boxG(4.2, 4.2, 4.2, 1.2), PC.grey, { free: 1 })
  for (const sx of [-1, 1]) pp(g, boxG(6.4, 3.2, 1.0, 0.45), PC.blue, { pos: [sx * 5.9, 0, 0], free: 1 })
  pp(g, capsG(0.55, 1.8), PC.dark, { pos: [0, 3.6, 0], free: 1 })
  // жук: овальное тело, голова, глазки, усики, лапки-капсулы
  g = pgrp('bug'); n = g.userData.n
  pp(g, sphereG(2.4, 1, 1.3, 0.75), PC.red, { pos: [0, -0.6, 0] })
  pp(g, sphereG(1.5, 1, 1, 0.85), PC.dark, { pos: [0, 2.5, 0.2] })
  for (const sx of [-1, 1]) { pp(g, sphereG(0.42), PC.paper, { pos: [sx * 0.62, 2.9, 1.15] }); pp(g, capsG(0.32, 1.4), PC.dark, { pos: [sx * 0.95, 4.2, 0], rot: [0, 0, -sx * 0.5] }) }
  for (let i = 0; i < 6; i++) { const sx = i < 3 ? -1 : 1, k = i % 3, lg = new THREE.Group(); lg.position.set(sx * 2.0, -1.9 + k * 1.5, -0.1); g.add(lg); n['g' + i] = lg; pp(g, capsG(0.46, 1.5), PC.dark, { parent: lg, pos: [sx * 1.2, 0, 0], rot: [0, 0, Math.PI / 2] }) }
  // кисть: кончик в нуле, обойма, ручка вдоль +Y
  g = pgrp('brush'); n = g.userData.n
  n.tip = pp(g, sphereG(1.5, 1, 1.5, 1), PC.yel, { pos: [0, 1.0, 0], thin: 1 })
  pp(g, capsG(1.45, 2.2), PC.grey, { pos: [0, 4.2, 0], thin: 1 })
  pp(g, capsG(1.0, 8.5), PC.wood, { pos: [0, 11.6, 0], thin: 1 })
  // кляксы: плоские пятна, укладываются на поверхность модели в update()
  const bcol = [PC.yel, PC.blue, PC.red]
  for (let i = 0; i < 3; i++) {
    g = pgrp('blob' + i); n = g.userData.n; n.geo = discG(28, 3)
    n.p = pp(g, n.geo, bcol[i], { thin: 1 }); for (const mt of [n.p.basic, n.p.toon]) { mt.polygonOffset = true; mt.polygonOffsetFactor = -1; mt.polygonOffsetUnits = -2 }
  }
  // ноты
  const noteHead = () => sphereG(2.0, 1.25, 0.9, 0.75)
  g = pgrp('note0')
  pp(g, noteHead(), PC.ink, { pos: [0, 0, 0], rot: [0, 0, 0.45] }); pp(g, capsG(0.55, 7), PC.ink, { pos: [2.3, 4.2, 0] }); pp(g, capsG(0.55, 3.4), PC.ink, { pos: [4.3, 7.0, 0], rot: [0, 0, 1.0] })
  g = pgrp('note1')
  pp(g, noteHead(), PC.blue, { rot: [0, 0, 0.45] }); pp(g, capsG(0.55, 7.2), PC.blue, { pos: [2.3, 4.3, 0] })
  g = pgrp('note2')
  pp(g, noteHead(), PC.green, { rot: [0, 0, 0.45] }); pp(g, capsG(0.55, 7), PC.green, { pos: [2.3, 4.2, 0] }); pp(g, capsG(0.55, 3.4), PC.green, { pos: [4.3, 7.0, 0], rot: [0, 0, 1.0] })
  // камера: корпус, наружный тубус, выдвижной объектив, огонёк записи
  g = pgrp('cam'); n = g.userData.n
  pp(g, boxG(11.5, 8.2, 8, 2.0), PC.dark)
  { const o = new THREE.Group(); o.position.set(0, -0.3, 4.0); g.add(o); const ob = roundCylG(3.7, 3.2, 1.0); ob.rotateX(Math.PI / 2); pp(g, ob, PC.grey, { parent: o }) }
  n.inner = new THREE.Group(); g.add(n.inner); { const ib = roundCylG(2.9, 3.6, 1.0); ib.rotateX(Math.PI / 2); pp(g, ib, PC.blue, { parent: n.inner }) }
  n.rec = pp(g, sphereG(1.0), PC.red, { pos: [3.9, 3.6, 3.8] }).mesh.parent
}
const PROP_K = 1
const ROOTP = new Set(['dots', 'ring0', 'ring1', 'ie', 'sat'])
function showProp(av, name, x, y, z, s, rz) {
  const g = PROPS[name]; (ROOTP.has(name) ? av.root : av.head).add(g); g.visible = true
  g.position.set(x, y, z || 0); g.scale.setScalar(Math.max(0.001, (s == null ? 1 : s) * PROP_K)); g.rotation.set(0, 0, rz || 0)
  return g.userData.n
}

// ───────────────────────── состояния: только сам аватар (глаза, форма, движение, оттенок) ─────────────────────────
const STATES = [
  ['Базовые', [['idle', 'Покой'], ['blink', 'Моргание'], ['look', 'Взгляд за курсором'], ['talk', 'Говорю'], ['done', 'Готово'], ['error', 'Ошибка']]],
  ['Эмоции', [['joy', 'Радость'], ['anger', 'Злость'], ['sad', 'Грусть'], ['insight', 'Озарение'], ['dance', 'Танцую']]],
  ['Действия', [['read', 'Читаю'], ['type', 'Печатаю'], ['seek', 'Ищу информацию'], ['think', 'Думаю'], ['bored', 'Простаиваю'], ['wait', 'Жду ответ'], ['listen', 'Слушаю'], ['web', 'Ищу в интернете']]],
  ['Работа', [['code', 'Пишу код'], ['draw', 'Рисую'], ['music', 'Сочиняю музыку'], ['write', 'Пишу текст'], ['calc', 'Вычисляю'], ['review', 'Проверяю код'], ['bug', 'Нашёл баг'], ['mcp', 'Работаю по MCP'], ['video', 'Снимаю видео']]]
]
const STATE_LIST = STATES.flatMap(g => g[1].map(s => s[0]))
// характерная фаза каждого состояния: кадр для «Без анимации» и превью
const STILL = { idle: 0, blink: 0, look: 0, talk: 0.3, done: 0.5, error: 0.5, joy: 0.3, anger: 0.6, sad: 1.0, insight: 0.48, dance: 0.42, read: 1.0, type: 0.22, seek: 0.55, think: 1.0, bored: 3.9, wait: 0.35, listen: 0.12, web: 0.75, code: 0.06, draw: 4.9, music: 1.05, write: 1.6, calc: 0.5, review: 0.7, bug: 3.0, mcp: 1.0, video: 1.6 }
const BLINKY = new Set(['blink', 'look', 'think', 'talk', 'anger', 'read', 'seek', 'wait', 'listen', 'web', 'code', 'draw', 'write', 'review', 'mcp', 'video', 'calc'])
function initAvatar(av) {
  const S = (v, k, c) => new Spring(v, k, c)
  av.sp = { yaw: S(0, 120, 11), pitch: S(0, 120, 11), roll: S(0, 110, 10), px: S(0, 140, 12), py: S(0, 170, 11), pz: S(0, 60, 12),
    sx: S(1, 200, 12), sy: S(1, 200, 12), ex: S(0, 220, 18), ey: S(0, 220, 18), open: S(1, 700, 38), happy: S(0, 260, 17), sad: S(0, 260, 17),
    lidA: S(0, 260, 20), lidS: S(0, 260, 20), lidF: S(0, 200, 20), esz: S(1, 320, 15), morph: S(0, 34, 11.7),
    melt: S(0, 40, 10), bend: S(0, 90, 12), twist: S(0, 90, 12), taper: S(0, 120, 14), wamp: S(0, 120, 14), bulge: S(0, 160, 12),
    hot: S(0, 60, 12), flash: S(0, 260, 22), cold: S(0, 40, 11), eL: S(1, 260, 18), eR: S(1, 260, 18), oL: S(1, 400, 26), oR: S(1, 400, 26), piv: S(0, 80, 14) }
  av.nextBlink = 1 + Math.random() * 3; av.blinkAt = -9; av.t0 = 0; av.tk = -1; av.anim = 'idle'
}
const ptr = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.4, moved: false, last: -99 }
const TAU = Math.PI * 2, cA = new THREE.Color(), cRed = new THREE.Color('#ff4057'), cWhite = new THREE.Color('#ffffff')

const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), AXZ = new THREE.Vector3(0, 0, 1), AXX = new THREE.Vector3(1, 0, 0)
// положить группу на поверхность лица в точке (x, y): вдоль нормали, с поворотом head вокруг неё
function surfPlace(av, g, x, y, lift, head, sc) {
  const e = 1.3, dzx = (faceZ(av, x + e, y) - faceZ(av, x - e, y)) / (2 * e), dzy = (faceZ(av, x, y + e) - faceZ(av, x, y - e)) / (2 * e)
  _v.set(-dzx, -dzy, 1).normalize(); _q.setFromUnitVectors(_v2.set(0, 0, 1), _v); _q2.setFromAxisAngle(AXZ, head); g.quaternion.copy(_q).multiply(_q2)
  g.position.set(x, y, faceZ(av, x, y) + lift); g.scale.setScalar(Math.max(0.001, sc))
}
function pathAt(P, u) {   // ломаная P=[[x,y]...], u∈[0,1] → [x, y, курс]
  let L = 0; const ls = []; for (let i = 1; i < P.length; i++) { const l = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); ls.push(l); L += l }
  let d = clamp(u, 0, 1) * L
  for (let i = 0; i < ls.length; i++) { if (d <= ls[i] || i === ls.length - 1) { const f = ls[i] ? clamp(d / ls[i], 0, 1) : 0, dx = P[i + 1][0] - P[i][0], dy = P[i + 1][1] - P[i][1]; return [P[i][0] + dx * f, P[i][1] + dy * f, Math.atan2(-dx, dy)] } d -= ls[i] }
}

function layoutBlob(av, geo, cx, cy, r, seed) {
  const pos = geo.attributes.position, N = 28, M = 3, set = (i, x, y) => pos.setXYZ(i, x, y, faceZ(av, x, y) + 0.14)
  set(0, cx, cy)
  for (let i = 1; i <= M; i++) for (let j = 0; j < N; j++) { const a = j / N * TAU, rr = r * (1 + 0.17 * Math.sin(2 * a + seed) + 0.1 * Math.sin(3 * a + seed * 2.3)) * (i / M); set(1 + (i - 1) * N + j, cx + rr * Math.cos(a), cy + rr * Math.sin(a)) }
  pos.needsUpdate = true; geo.computeVertexNormals()
}
function update(av, t, dt, center, reduced) {
  for (const k in PROPS) PROPS[k].visible = false
  const s = av.sp, ph = av.phase, st = av.anim || state.anim, frozen = reduced || state.freeze != null, R = frozen ? 0 : 1
  const tc = frozen ? (state.freeze != null ? state.freeze : (STILL[st] || 0)) : (t - av.t0)
  const A = av.anc, EY = av.eyeY, sgn = x => x < 0 ? -1 : 1
  let yaw = 0, pitch = 0, roll = 0, px = 0, py = 0, pz = 0, sx = 1, sy = 1, ex = 0, ey = 0, open = 1, happy = 0, sad = 0
  let lidA = 0, lidS = 0, lidF = 0, esz = 1, morph = 0, melt = 0, bend = 0, twist = 0, taper = 0, wamp = 0, bulge = 0, hot = 0, flash = 0, cold = 0
  let eL = 1, eR = 1, oL = 1, oR = 1, piv = 0, spin = 0, wfreq = 4, wph = 0, _hop = 0, _hz0 = 0
  const br = Math.sin(t * 1.7 + ph)
  yaw = Math.sin(t * 0.55 + ph) * 0.12 * R; pitch = Math.sin(t * 0.43 + ph * 2) * 0.05 * R; roll = Math.sin(t * 0.8 + ph) * 0.04 * R
  py = br * 1.0 * R; sy = 1 + 0.03 * br * R; sx = 1 - 0.015 * br * R
  switch (st) {
    case 'look': {
      const dx = (ptr.x - center[0]) / 320, dy = (ptr.y - center[1]) / 320
      let nx = clamp(dx, -1, 1), ny = clamp(dy, -1, 1)
      if (!ptr.moved && !frozen) { nx = Math.sin(t * 0.9 + ph) * 0.8; ny = Math.cos(t * 0.7 + ph) * 0.4 }
      yaw = nx * 0.55; pitch = ny * 0.33; roll = -nx * 0.05; ex = nx * 2.7; ey = ny * 2.3
    } break
    case 'talk': {
      const gate = frozen ? 0 : (Math.sin(t * 1.3 + ph) > -0.35 ? 1 : 0)
      const env = gate * Math.abs(Math.sin(t * 9.5 + ph)) * (0.55 + 0.45 * Math.abs(Math.sin(t * 3.1 + ph)))
      sy = 1 + 0.07 * env; sx = 1 - 0.035 * env; py += 1.2 * env; pitch += 0.06 * env - 0.02; yaw += Math.sin(t * 2.1 + ph) * 0.08 * R; open = 0.92
    } break
    case 'done': {
      const c = tc % 3.4; happy = c < 2.5 ? 1 : 0
      if (!frozen) { pitch = c < 0.32 ? 0.42 : 0; py = c >= 0.28 && c < 0.56 ? 6 : 0; sy = c < 0.28 ? 0.9 : 1; sx = c < 0.28 ? 1.06 : 1; yaw = 0; roll = 0 }
    } break
    case 'error': {
      const c = tc % 3.4; sad = c < 2.5 ? 1 : 0
      if (!frozen) {
        const f = clamp(1 - c / 0.85, 0, 1)
        if (c < 0.85) { const sh = Math.sin(c * 38) * f; s.yaw.set(sh * 0.5); s.px.set(Math.sin(c * 38 + 1.2) * 3 * f); yaw = sh * 0.5; px = Math.sin(c * 38 + 1.2) * 3 * f } else { yaw = 0; px = 0 }
        sy = c < 2.5 ? 0.96 : 1; pitch = c < 2.5 ? 0.1 : 0; roll = 0
      } else { sy = 0.96; pitch = 0.1 }
    } break
    // ── эмоции ──
    case 'joy': {   // прыжки со стретчем, каждый третий — пируэт
      const P = 0.86, c = tc % P, k = Math.floor(tc / P), air = bump(c, 0.12, 0.72), land = bump(c, 0, 0.12) + bump(c, 0.72, P)
      happy = 1; py = 10 * air; sy = 1 + 0.17 * air - 0.22 * land; sx = 1 - 0.08 * air + 0.17 * land; pitch = -0.1; yaw = 0
      roll = 0.12 * Math.sin(tc * 3.65) * (1 - air); taper = -0.1 * air; flash = 0.3 * air
      if (k % 3 === 2 && !frozen) spin = 1.1 * Math.sin(TAU * clamp((c - 0.1) / 0.6, 0, 1))
    } break
    case 'anger': {   // надувается, краснеет и топает
      const P = 1.2, c = tc % P, k = Math.floor(tc / P), lift = bump(c, 0, 0.5), slam = bump(c, 0.5, 0.78)
      lidA = 1; hot = 1; open = 0.85; ey = 0.6; pitch = 0.1; yaw = 0; piv = 1
      bulge = 0.09 + 0.04 * Math.abs(Math.sin(tc * 5))
      py = 3.4 * lift; sy = 1 + 0.06 * lift - 0.2 * slam; sx = 1 - 0.02 * lift + 0.13 * slam
      roll = (k % 2 ? 1 : -1) * 0.09 * lift
      px = slam * 1.1 * Math.sin(tc * 70) * R
    } break
    case 'sad': {   // оседает и растекается вниз, холодеет
      const sigh = bump(tc % 4.6, 2.8, 4.2)
      lidS = 1; ey = 2.7; ex = -0.6 * Math.sin(tc * 0.5); pitch = 0.2; yaw = -0.08 + 0.05 * Math.sin(tc * 0.4); roll = 0.07 * Math.sin(tc * 0.7)
      melt = 0.75 + 0.25 * sigh; cold = 1; sy = 0.97 - 0.04 * sigh; open = 0.9 - 0.25 * sigh; py = -1.2 * sigh
    } break
    case 'insight': {   // сжался — подпрыг, глаза крупные, тело вспыхивает светлее
      const c = tc % 2.6, ant = bump(c, 0, 0.28), jump = bump(c, 0.28, 0.7), on = c > 0.28
      sy = 1 - 0.14 * ant + 0.14 * jump; sx = 1 + 0.1 * ant - 0.07 * jump; py = 8 * jump - 1.5 * ant
      esz = on ? 1.36 : 0.9; ey = on ? -2.2 : 0.8; ex = on ? 0.8 : 0; pitch = on ? -0.16 : 0.1; open = on ? 1 : 0.3; yaw = 0.05; roll = 0
      flash = on ? Math.max(0, 1 - (c - 0.28) / 1.1) : 0; taper = -0.06 * jump
    } break
    case 'dance': {   // покачивания, пружинка, волна по телу
      const b = tc * 3.4
      happy = 0.95; roll = 0.17 * Math.sin(b); py = 2.4 * Math.abs(Math.sin(b)); sy = 1 + 0.06 * Math.abs(Math.sin(b)); sx = 1 - 0.025 * Math.abs(Math.sin(b))
      yaw = 0.25 * Math.sin(b / 2); pitch = 0; wamp = 0.5; wfreq = 4; wph = b * 2; bend = 0.07 * Math.sin(b); twist = 0.3 * Math.sin(b / 2); piv = 0.5
    } break
    // ── действия ──
    case 'read': {   // взгляд по строкам слева направо, кивок при перелистывании
      const L = 1.4, k = (tc % L) / L, row = Math.floor(tc / L) % 4, nod = bump(tc % 5.6, 4.9, 5.55)
      ex = -2.6 + 5.2 * Math.min(1, k / 0.85); ey = 1.6 + row * 0.4; pitch = 0.2 + 0.22 * nod; yaw = 0.1 * ex / 2.6 - 0.3 * nod; roll = 0.03 * ex / 2.6
      lidF = 0.18; open = 0.9; if (nod > 0.05) { ex = -2.6 * nod; ey = 2.6 }
    } break
    case 'type': morph = 1; break
    case 'seek': {   // роется (ныряет вперёд, мечется взглядом) — и находит
      const c = tc % 2.6
      if (c < 1.8) { pitch = 0.32; py = -2 - 1.2 * Math.abs(Math.sin(tc * 9)); roll = 0.14 * Math.sin(tc * 9); yaw = 0.18 * Math.sin(tc * 4.5); ex = 2.8 * sgn(Math.sin(tc * 4.5)); ey = 2.8; sy = 0.92; sx = 1.05; open = 0.85; lidF = 0.15 }
      else { const f = bump(c, 1.8, 2.4); py = 6 * f; sy = 1 + 0.12 * f; sx = 1 - 0.05 * f; esz = 1.3; ey = -1.6; ex = 0.6; pitch = -0.15; yaw = 0; roll = 0 }
    } break
    case 'think': {   // медленно вращается и качается, глаза вверх-вбок, прищур
      const w = tc * 0.55
      yaw = 0.32 * Math.sin(w); roll = 0.12 * Math.sin(w + 1); twist = 0.18 * Math.sin(w); pitch = -0.12; py = 1.0 * Math.sin(tc * 1.1)
      ex = 2.2 + 0.6 * Math.sin(tc * 0.4); ey = -2.8; lidF = 0.28; eL = 0.9
    } break
    case 'bored': {   // дышит, расплывается, засыпает — и вздрагивает
      const c = tc % 6, sag = c < 4.6 ? ease((c - 1.6) / 2.6) : 0, wake = bump(c, 4.6, 5.6)
      melt = 0.35 + 0.05 * Math.sin(tc * 0.8); sy = 1 + 0.05 * Math.sin(tc * 1.3); sx = 1 - 0.025 * Math.sin(tc * 1.3)
      lidF = wake > 0 ? 0 : 0.72 + 0.32 * sag; ey = 1.2 + 1.2 * sag; ex = 0.6 * Math.sin(tc * 0.5); pitch = 0.1 + 0.26 * sag - 0.2 * wake
      py = -2.2 * sag + 2 * wake; roll = 0.08 * Math.sin(tc * 0.6) + 0.06 * sag; yaw = 0.06 * Math.sin(tc * 0.4); esz = 1 + 0.15 * wake
    } break
    case 'wait': {   // смотрит на зрителя, переваливается с боку на бок и постукивает
      const P = 0.7, c = tc % P, k = Math.floor(tc / P), tap = bump(c, 0, 0.16), ask = bump(tc % 4.2, 3.0, 4.1)
      piv = 1; roll = (k % 2 ? 1 : -1) * 0.08 * Math.sin(Math.PI * c / P); sy = 1 - 0.06 * tap; sx = 1 + 0.03 * tap; yaw = 0
      ex = 0; ey = 0.2; pitch = -0.15 * ask; py = 1.2 * ask; eL = eR = 1 + 0.14 * ask
    } break
    case 'listen': {   // тянется боком к звуку, тело вибрирует в такт
      const beat = Math.abs(Math.sin(tc * Math.PI * 2))
      bend = 0.22; roll = -0.06; yaw = 0.25; ex = 2.6; ey = -0.2; eR = 1.14; esz = 1.04; wamp = 0.22; wfreq = 9; wph = tc * 24
      py = 0.9 * beat; pitch = 0.07 * Math.sin(tc * Math.PI * 4); sy = 1 + 0.03 * beat
    } break
    case 'web': {   // осматривается; две фиксированные орбиты разного радиуса: по большой летит «e», по малой — спутник
      yaw = 0.7 * Math.sin(tc * 1.6); roll = 0.18; ex = -2.6 * Math.sin(tc * 1.6 + 0.5); ey = -1.4 * Math.sin(tc * 3.2); twist = 0.2 * Math.sin(tc * 1.6); esz = 1.05; pitch = -0.05
      const Rw = Math.max(A.R, -A.L), R0 = Rw + 18, R1 = Rw + 6, cy0 = (A.T + A.B) / 2
      const ring = (name, phi, psi, a, icon, sc, R) => {
        _q.setFromAxisAngle(AXZ, psi); _q2.setFromAxisAngle(AXX, phi); _q.multiply(_q2)
        showProp(av, name, 0, cy0, 0, R / 30); PROPS[name].quaternion.copy(_q)
        _v.set(R * Math.cos(a), R * Math.sin(a), 0).applyQuaternion(_q)
        showProp(av, icon, _v.x, cy0 + _v.y, _v.z, sc); return PROPS[icon]
      }
      // наклоны постоянные и разные; |phi| небольшой, чтобы проекция орбиты обходила глаза
      ring('ring0', 0.40, 0.28, tc * 1.25, 'ie', 2.15, R0)
      const sat = ring('ring1', -0.50, 1.12, -tc * 1.05 + 2.2, 'sat', 1.45, R1); sat.rotation.set(0.3, 0.5 * Math.sin(tc), 0.35 * Math.sin(tc * 1.3))
    } break
    // ── работа ──
    case 'code': {   // частый ритмичный «стук», взгляд по строкам, «Enter» — сильный удар
      const f = fr(tc * 7), k = Math.floor(tc * 7), L = 1.1, ent = bump(tc % 3.3, 3.0, 3.3)
      py = 0.9 * bump(f, 0, 0.5) - 1.5 * ent; sy = 1 - 0.05 * bump(f, 0.5, 1) - 0.14 * ent; sx = 1 + 0.025 * bump(f, 0.5, 1) + 0.1 * ent; roll = (k % 2 ? 1 : -1) * 0.035
      ex = -2.4 + 4.8 * ((tc % L) / L); ey = 1.4 + (Math.floor(tc / L) % 3) * 0.5; pitch = 0.14; yaw = 0.06 * ex / 2.4; lidF = 0.42
    } break
    case 'draw': {   // плавные дуги телом; кисть рисует кляксы прямо на лице, потом они тают
      const u = tc * 1.3, vx = Math.cos(u)
      px = 6 * Math.sin(u); py = 3 * Math.sin(2 * u); bend = 0.12 * vx; roll = -0.1 * vx; twist = 0.1 * vx; yaw = 0.12 * Math.sin(u)
      const c = tc % 8, B = [[-10, EY - 9.8, 3.1, 0.3], [10, EY - 9.8, 2.9, 1.7], [-15.4, EY + 2.5, 2.3, 2.9]]
      const dirs = [[0.55, -0.83], [0.55, -0.83], [-0.75, -0.65]], fade = 1 - ease((c - 7.0) / 0.7)
      let tx = 0, ty = EY - 15, painting = -1
      const hold = 0
      for (let i = 0; i < 3; i++) {
        const t0 = 0.7 + i * 2.2, g = clamp((c - t0) / 1.5, 0, 1), sc = (c < t0 ? 0 : pop(g * 1.15)) * fade
        const n = showProp(av, 'blob' + i, 0, 0, 0, 1); PROPS['blob' + i].position.set(0, 0, 0); PROPS['blob' + i].scale.setScalar(1)
        layoutBlob(av, n.geo, B[i][0], B[i][1], B[i][2] * 1.25 * Math.max(0.001, sc), B[i][3]); PROPS['blob' + i].visible = sc > 0.01
        if (c >= t0 - 0.5 && c < t0 + 1.5) { const a = ease((c - (t0 - 0.5)) / 0.5), sw = g * 6.5; const px0 = i ? B[i - 1][0] : B[0][0] - 8, py0 = i ? B[i - 1][1] : EY - 15
          tx = px0 + (B[i][0] - px0) * a + 1.5 * Math.cos(sw) * a * (1 - g * 0.3); ty = py0 + (B[i][1] - py0) * a + 1.5 * Math.sin(sw) * a * (1 - g * 0.3); painting = i }
        else if (c >= t0 + 1.5 && i === 2 || (c >= t0 + 1.5 && c < t0 + 2.2 && i < 2)) { tx = B[i][0]; ty = B[i][1]; painting = i }
      }
      if (painting >= 0 && c < 7.7) {
        showProp(av, 'brush', 0, 0, 0, 1); const bg = PROPS.brush, d = dirs[painting]; bg.position.set(tx, ty, faceZ(av, tx, ty) + 0.9)
        bg.quaternion.setFromUnitVectors(_v2.set(0, 1, 0), _v.set(d[0], d[1], 0.75).normalize()); bg.scale.setScalar(1.4)
        paint(PROPS.brush.userData.n.tip, ['#ffc93c', '#4aa8ff', '#ff5d6c'][painting])
        ex = clamp(tx * 0.16, -2.8, 2.8); ey = clamp(-(ty - EY) * 0.22, -2.5, 2.5)
      } else { ex = 0; ey = 0.8 }
      eL = eR = 1.04
    } break
    case 'music': {   // покачивается в такт с прикрытыми глазами; из тела вылетают и тают ноты
      const fl = bump(tc % 5, 4, 5)
      roll = 0.13 * Math.sin(tc * 2.2); pitch = 0.1 * Math.max(0, Math.sin(tc * 4.4)); yaw = 0.12 * Math.sin(tc * 1.1); py = 0.8 * Math.abs(Math.sin(tc * 2.2)) + 3 * fl
      lidF = 0.58 * (1 - fl); ey = 0.5 - 1.5 * fl; wamp = 0.22; wfreq = 3; wph = tc * 2.2; sy = 1 + 0.12 * fl; esz = 1 + 0.2 * fl; twist = 0.25 * fl * Math.sin(tc * 6)
      for (let i = 0; i < 3; i++) { const f = fr(tc * 0.42 + i / 3), side = [1, -1, 1][i], x = side * (A.R - 3 + f * 8) + 1.5 * Math.sin(f * 7 + i), y = EY - 8 + f * 26
        showProp(av, 'note' + i, x, y, A.F - 2, Math.sin(Math.PI * Math.min(1, f * 1.05)) * 1.7, 0.3 * Math.sin(f * 9 + i)) }
    } break
    case 'write': {   // спокойно ведёт взгляд и тело слева направо, мелкая «пропись», паузы с взглядом вверх
      const c = tc % 4.8
      if (c < 3.6) { const k = c / 3.6; ex = -2.4 + 4.8 * k; ey = 1.6; px = -3 + 6 * k + 0.5 * Math.sin(tc * 14) * R; py = 0.4 * Math.sin(tc * 14 + 1) * R; roll = 0.04 * Math.sin(tc * 14) * R - 0.03; pitch = 0.12; lidF = 0.15; yaw = 0.08 * (k - 0.5) }
      else { ex = 1; ey = -2.2; pitch = -0.08; px = -3 * ease((c - 3.6) / 1.2); yaw = 0.1; roll = 0.05 }
    } break
    case 'calc': {   // глаза скачут, тело «тикает», в конце — результат
      const step = Math.floor(tc / 0.16), res = bump(tc % 2.4, 1.95, 2.4)
      ex = [-2.6, 2.4, -0.8, 1.6, -2, 0.6][step % 6]; ey = [-1, 0.5, 1.2, -0.6, 0.2, 1][step % 6]
      roll = (step % 2 ? 1 : -1) * 0.04; sy = 1 - 0.02 * (step % 2); lidF = 0.1; esz = 0.84; yaw = 0.05 * ex / 2.6
      if (res > 0) { esz = 1 + 0.25 * res; py = 3 * res; ex = 0; ey = -0.8; lidF = 0; roll = 0 }
    } break
    case 'review': {   // приблизился, один глаз «под лупой», ведёт по строкам сверху вниз
      const L = 1.5, k = (tc % L) / L, row = Math.floor(tc / L) % 4
      eR = 1.45; eL = 0.85; oL = 0.55; pz = 9; pitch = -0.04 + 0.08 * bump(k, 0.85, 1); ex = -2 + 4 * k; ey = -2 + row * 1.3; yaw = 0.12 * (k - 0.5); roll = -0.04
    } break
    case 'bug': {   // жук появляется справа снизу → прыгает на аватар и ползает по лицу → стряхивается; аватар боится всё время
      const P = 7.4, c = tc % P, yb = EY - 10.2, xs = 15.8
      const path = [[xs, yb], [0, yb], [0, EY + 6], [0, yb], [-xs, yb], [-xs, EY + 3]]
      const sx0 = A.R + 9, sy0 = EY - 14, ex0 = A.R + 3, ey0 = yb - 0.5, zoff = A.F - 3
      const jolt = bump(c, 0.4, 0.85), fear = c > 0.4 && c < 5.4, shk = (c > 5.4 && c < 6.4) ? 1 - (c - 5.4) / 1.0 : 0
      let bx = sx0, by = sy0, bz = zoff, bh = Math.PI / 2, bs = 0, onBody = false, crawl = false
      if (c < 1.5) { const f = ease((c - 0.2) / 1.3); bx = sx0 + (ex0 - sx0) * f; by = sy0 + (ey0 - sy0) * f; bs = pop((c - 0.1) / 0.3); crawl = c > 0.3 }
      else if (c < 1.95) { const f = (c - 1.5) / 0.45, e = ease(f); bx = ex0 + (xs - ex0) * e; by = ey0 + (yb - ey0) * e; bz = null; bs = 1; bh = Math.PI / 2; onBody = true; _hop = 9 * Math.sin(Math.PI * f); _hz0 = e }
      else if (c < 5.4) { const u = (c - 1.95) / 3.45, r = pathAt(path, u); bx = r[0]; by = r[1]; bh = r[2]; bs = 1; bz = null; onBody = true; crawl = true; _hop = 0; _hz0 = 1 }
      else { const f = clamp((c - 5.4) / 0.9, 0, 1), r = pathAt(path, 1); bx = r[0] - 30 * f; by = r[1] + 14 * f - 24 * f * f * 0.6 + 0; bz = null; bs = 1 - ease((f - 0.35) / 0.65); bh = r[2] + 6 * f; onBody = true; _hop = 6 * Math.sin(Math.PI * f); _hz0 = 1 - ease(f); crawl = false }
      esz = fear ? 1.18 : 1; py = 6 * jolt; sy = 1 + 0.14 * jolt; sx = 1 - 0.06 * jolt; pitch = -0.12 * jolt
      if (fear) { px = 0.55 * Math.sin(tc * 55) * R; wamp = 0.22; wfreq = 9; wph = tc * 50; ex = clamp(bx * 0.22, -3, 3); ey = clamp(-(by - EY) * 0.3, -3, 3); yaw = clamp(bx * 0.01, -0.2, 0.2) }
      if (shk > 0) { yaw = 0.5 * shk * Math.sin(c * 40); px = 3 * shk * Math.sin(c * 40 + 1); wamp = 0.9 * shk; wfreq = 6; wph = c * 40; esz = 1.3; ex = -2 * shk; ey = 0.5 }
      if (c >= 6.4) { esz = 1.1 + 0.1 * Math.sin(tc * 3); ey = 1.8; ex = 0; pitch = 0.1 }
      if (bs > 0.01) {
        showProp(av, 'bug', bx, by, 0, bs * 1.2)
        if (bz !== null) { PROPS.bug.position.set(bx, by, bz); PROPS.bug.quaternion.setFromAxisAngle(AXZ, bh) }
        else {
          const lift = 2.0 + _hop
          surfPlace(av, PROPS.bug, bx, by, lift, bh, bs * 1.2)
          if (_hz0 < 1) PROPS.bug.position.z = zoff * (1 - _hz0) + (faceZ(av, bx, by) + 2.0) * _hz0 + _hop
        }
        const n = PROPS.bug.userData.n; for (let i = 0; i < 6; i++) n['g' + i].rotation.z = (crawl ? 0.45 : 0.15) * Math.sin(tc * 20 + i * 2.1) * (i < 3 ? 1 : -1)
      }
    } break
    case 'mcp': {   // тянется вбок и «подключается», по телу бегут импульсы
      const c = tc % 3.2, r = ease(c / 0.9) * (1 - ease((c - 2.7) / 0.5)), on = c > 0.9 && c < 2.7, pu = fr((c - 0.9) / 0.45)
      bend = 0.24 * r; sx = 1 + 0.07 * r; px = 3.5 * r; ex = 2.8; ey = 0.4; yaw = 0.2 * r; roll = -0.05 * r
      if (on) { wamp = 0.38 * (1 - pu); wfreq = 7; wph = -pu * 14; flash = 0.55 * bump(pu, 0, 0.4); esz = 1 + 0.12 * bump(pu, 0, 0.4); sy = 1 + 0.04 * bump(pu, 0, 0.4) }
      else if (c >= 0.85 && c < 1.0) { sx -= 0.06; sy = 0.95 }
    } break
    case 'video': {   // камера прямо перед открытым (левым) глазом, объективом на зрителя; аватар смотрит в неё сзади; зум объектива сохраняется
      const c = tc % 6, seg = Math.floor(c), f = c - seg, zoom = seg % 2 === 1, zprev = ((seg + 5) % 6) % 2 === 1
      const Y = [-0.45, -0.45, 0.5, 0.5, 0.05, 0.05][seg], e = ease(f / 0.45), ext = (zprev ? 1 : 0) * (1 - e) + (zoom ? 1 : 0) * e
      yaw = Y; ex = -Y * 4.5; ey = 0.3; oR = 0.25; eL = 1.18; pz = zoom ? 18 : -8; roll = -0.05; pitch = zoom ? -0.04 : 0.03; py = 0.4 * Math.sin(tc * 2) * R
      const camS = 1.76, cx = -EYE.gap / 2, cy = EY + 0.2, cz = faceZ(av, cx, cy) + 14.4
      const n = showProp(av, 'cam', cx, cy, cz, camS); PROPS.cam.rotation.set(0.04, 0, 0)
      n.inner.position.set(0, -0.3, 6.2 + ext * 4.4); n.rec.visible = frozen || (tc % 1) < 0.6
    } break
  }
  if (BLINKY.has(st) && !frozen) {
    if (t >= av.nextBlink) { av.blinkAt = t; av.nextBlink = t + (Math.random() < 0.18 ? 0.28 : 2 + Math.random() * 4) }
    if (t - av.blinkAt < 0.13) open = 0.07
  }
  const T = { yaw, pitch, roll, px, py, pz, sx, sy, ex, ey, open, happy, sad, lidA, lidS, lidF, esz, morph, melt, bend, twist, taper, wamp, bulge, hot, flash, cold, eL, eR, oL, oR, piv }
  for (const k in T) s[k].t = T[k]
  s.open.k = 900
  for (const k in s) s[k].step(dt, frozen)
  // «печатаю»: тело расплющивается в лужицу, из неё выкатываются три точки своего цвета; при выходе — обратно
  const m = clamp(s.morph.x, 0, 1), m1 = ease(m / 0.55), hk = 1 - ease((m - 0.4) / 0.25)
  const gx = s.sx.x * (1 + 0.5 * m1) * hk, gy = s.sy.x * (1 - 0.68 * m1) * hk, pv = clamp(s.piv.x, 0, 1)
  av.root.position.x = 0
  av.pose.position.set(s.px.x + A.B * Math.sin(s.roll.x) * pv, s.py.x + A.B * (1 - gy), s.pz.x)
  av.pose.rotation.set(s.pitch.x, s.yaw.x + spin, s.roll.x, 'YXZ')
  av.pose.scale.set(Math.max(0.001, gx), Math.max(0.001, gy), Math.max(0.001, gx))
  av.pose.visible = hk > 0.005
  if (m > 0.4) {
    showProp(av, 'dots', 0, 0, 0, 1)
    const k2 = ease((m - 0.4) / 0.6), col = av.tinted[0].color, tb = frozen ? tc : t, y0 = A.B + 7 + (av.eyeY - 2 - A.B - 7) * k2
    PROPS.dots.userData.d.forEach((p, i) => {
      paint(p, col); const h = p.mesh.parent, f = fr(tb * 1.5 - i * 0.2), hop = bump(f, 0, 0.36) * k2, land = bump(f, 0.36, 0.5) * k2, sc = 0.55 + 0.45 * k2
      h.position.set((i - 1) * 15 * k2, y0 + 7.5 * hop, 0); h.scale.set(sc * (1 + 0.14 * land), sc * (1 - 0.18 * land + 0.06 * hop), sc)
    })
  }
  // временный оттенок тела: злость — краснеет, озарение/импульс — вспышка светлее, грусть — темнеет
  const hot2 = clamp(s.hot.x, 0, 1), fl2 = clamp(s.flash.x, 0, 1), cd2 = clamp(s.cold.x, 0, 1), key = hot2 * 7 + fl2 * 3 + cd2
  if (Math.abs(key - av.tk) > 0.003) {
    const base = av.baseHex || av.color
    cA.set(base).lerp(cRed, hot2 * 0.55); if (hot2 > 0) { const q = { h: 0, s: 0, l: 0 }; cA.getHSL(q); cA.setHSL(q.h, Math.max(q.s, 0.78 * hot2 + q.s * (1 - hot2)), q.l) } cA.lerp(cWhite, fl2 * 0.38); if (cd2 > 0) cA.lerp(new THREE.Color(shadeOf(base)), cd2 * 0.32)
    const hex = '#' + cA.getHexString(); for (const p of av.tinted) paint(p, p.tint === 'dim' ? shadeOf(hex) : hex); av.tk = key
  }
  const exc = clamp(s.ex.x, -3.4, 3.4), eyc = clamp(s.ey.x, -3.4, 3.4), es = clamp(s.esz.x, 0.6, 1.5)
  const hp = clamp(s.happy.x, 0, 1.15), sd = clamp(s.sad.x, 0, 1.15), pillK = Math.max(0, 1 - Math.max(hp, sd))
  const lid = { a: clamp(s.lidA.x, 0, 1.2), s: clamp(s.lidS.x, 0, 1.2), f: clamp(s.lidF.x, 0, 1.15) }
  for (const it of av.eyes.items) {
    const ek = clamp(it.sx < 0 ? s.eL.x : s.eR.x, 0.5, 1.6), eo = clamp(it.sx < 0 ? s.oL.x : s.oR.x, 0.05, 1.2), e2 = es * ek
    it.pill.mesh.visible = pillK > 0.02; it.hap.mesh.visible = hp > 0.02; it.sad.mesh.visible = sd > 0.02
    if (it.pill.mesh.visible) layoutEye(av, it, 'pill', exc, eyc, e2, (Math.max(0.05, s.open.x * eo) * pillK + 0.001) * e2, 1, lid)
    if (it.hap.mesh.visible) layoutEye(av, it, 'hap', exc, eyc, Math.max(0.001, hp * ek), Math.max(0.001, hp * ek), Math.max(0.001, hp))
    if (it.sad.mesh.visible) layoutEye(av, it, 'sad', exc, eyc, Math.max(0.001, sd * ek), Math.max(0.001, sd * ek), Math.max(0.001, sd))
  }
  // деформация тела в вершинном шейдере (общие uniforms; модели рисуются по одной)
  av.root.updateMatrixWorld(true)
  DEFU.uDH.value.copy(av.head.matrixWorld); DEFU.uDHI.value.copy(av.head.matrixWorld).invert()
  DEFU.uDA.value.set(clamp(s.melt.x, 0, 1.3), s.bend.x, s.twist.x, s.taper.x)
  DEFU.uDW.value.set(s.wamp.x, wfreq, wph, 0)
  DEFU.uDY.value.set(A.B, A.T, s.bulge.x, 0)
}

function buildPlum() {
  const s = SHAPES.diamond
  const av = newAvatar('plum', 'Кристалл', 'bot', s.c, EYE.y - (s.dy || 0) * SC * 0.8)
  const c = [(s.ctr[0] - 32) * SC, -(s.ctr[1] - 34) * SC]
  put(av, inflateG(s.sd, c, 60, s.T, s.D, s.N || 128, 26), s.c, { tint: 1, face: 1 })
  return av
}
function buildRobo() {
  const av = newAvatar('robo', 'Робик', 'bot', '#9195a6')
  put(av, boxG(40, 34, 26, 7), av.color, { tint: 1, face: 1 })
  put(av, boxG(7, 14, 7, 2.4), av.color, { tint: 1, pos: [-23.5, -4, 0] })
  put(av, boxG(7, 14, 7, 2.4), av.color, { tint: 1, pos: [23.5, -4, 0] })
  put(av, new THREE.CylinderGeometry(1.3, 1.3, 9, 12), av.color, { tint: 1, pos: [0, 21.5, 0] })
  put(av, sphereG(3.1), '#3f9a63', { pos: [0, 28.2, 0] })
  return av
}
const BUILDERS = {
  sunny: buildSunny, pillow: buildPillow, mint: buildMint, ocean: buildOcean, berry: buildBerry,
  kitty: buildKitty, ghost: buildGhost, sky: buildSky, lime: buildLime, bunny: buildBunny,
  ember: buildEmber, grape: buildGrape, plum: buildPlum, robo: buildRobo,
  circle: () => buildShape('circle'), square: () => buildShape('square'), diamond: () => buildShape('diamond'),
  hexagon: () => buildShape('hexagon'), star: () => buildShape('star'), heart: () => buildShape('heart'),
  triangle: () => buildShape('triangle'),
}

export function createEngine(canvas) {
  if (!canvas || canvas.tagName !== 'CANVAS') return null
  let renderer = null
  try {
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' })
  } catch (e) {
    renderer = null
  }
  if (!renderer || !renderer.getContext()) {
    if (renderer) renderer.dispose()
    return null
  }
  renderer.setClearColor(0x000000, 0)
  renderer.autoClear = false
  const scene = new THREE.Scene()
  const cam = new THREE.PerspectiveCamera(28, 1, 1, 1000)
  cam.position.set(0, 4, 190)
  cam.lookAt(0, 4, 0)
  state.outline = false
  state.toon = false
  applyStyle()
  let lost = false
  canvas.addEventListener('webglcontextlost', (event) => { event.preventDefault(); lost = true })
  const byId = new Map()
  let propsOn = false
  let slots = []
  let W = 0
  let H = 0
  let ratio = 0
  let clock = 0
  let last = performance.now()
  function resize() {
    W = window.innerWidth
    H = window.innerHeight
    ratio = Math.min(window.devicePixelRatio || 1, 2)
    renderer.setPixelRatio(ratio)
    renderer.setSize(W, H, false)
  }
  resize()
  const onMove = (event) => {
    ptr.x = event.clientX
    ptr.y = event.clientY
    ptr.moved = true
    ptr.last = performance.now()
  }
  window.addEventListener('pointermove', onMove, { passive: true })
  function drawRect(r) {
    const x = Math.max(0, r.left), x2 = Math.min(W, r.right)
    const yT = Math.max(0, r.top), yB = Math.min(H, r.bottom)
    if (x2 <= x || yB <= yT) return false
    renderer.setViewport(r.left, H - r.bottom, r.width, r.height)
    renderer.setScissor(x, H - yB, x2 - x, yB - yT)
    cam.aspect = r.width / Math.max(1, r.height)
    cam.updateProjectionMatrix()
    renderer.clearDepth()
    renderer.render(scene, cam)
    return true
  }
  function ensure(id) {
    const hit = byId.get(id)
    if (hit) return hit
    const make = BUILDERS[id]
    if (!make) return null
    const av = make()
    buildFace(av)
    initAvatar(av)
    av.anim = 'idle'
    av.root.visible = false
    scene.add(av.root)
    byId.set(id, av)
    if (!propsOn) {
      buildProps()
      for (const k in PROPS) scene.add(PROPS[k])
      propsOn = true
    }
    applyStyle()
    return av
  }
  return {
    setTheme(theme) {
      state.theme = theme === 'light' ? 'light' : 'dark'
      setOutlineColor(state.theme === 'dark' ? '#f1ecff' : '#1b1640')
    },
    setSlots(next) { slots = next || [] },
    tick(now) {
      if (lost) return false
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      if (!state.reduced) clock += dt
      const nextRatio = Math.min(window.devicePixelRatio || 1, 2)
      if (window.innerWidth !== W || window.innerHeight !== H || nextRatio !== ratio) resize()
      renderer.setScissorTest(false)
      renderer.setViewport(0, 0, W, H)
      renderer.clear()
      renderer.setScissorTest(true)
      for (const av of byId.values()) av.root.visible = false
      for (const slot of slots) {
        const el = slot.element
        if (!el || !el.isConnected) continue
        const r = el.getBoundingClientRect()
        if (r.width < 2 || r.height < 2) continue
        if (r.bottom < 0 || r.top > H || r.right < 0 || r.left > W) continue
        const av = ensure(slot.id)
        if (!av) continue
        const want = slot.colorHex || av.color
        if (av.baseHex !== want) paintTinted(av, slot.colorHex || '#reset')
        if (av.anim !== slot.state) {
          av.anim = slot.state
          av.t0 = clock
          av.nextBlink = clock + 0.6 + Math.random() * 1.5
        }
        update(av, clock, dt, [r.left + r.width / 2, r.top + r.height / 2], false)
        av.root.visible = true
        drawRect(r)
        av.root.visible = false
      }
      return true
    },
    resize,
    dispose() {
      window.removeEventListener('pointermove', onMove)
      renderer.dispose()
    },
  }
}
