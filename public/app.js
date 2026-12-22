// Córtex — interface do mapa orbital
const TYPES = {
  ideia:   { label: "Ideias",   one: "Ideia" },
  plano:   { label: "Planos",   one: "Plano" },
  projeto: { label: "Projetos", one: "Projeto" }
};
const STATUS = { semente: "Semente", ativo: "Ativo", pausado: "Pausado", feito: "Feito" };
/* uma cor por área, todas com brilho parecido. O laranja fica de fora: é do CLAUDE.md. */
const PALETTE = ["#9b7bff", "#ffc04d", "#3cc9a7", "#ff82ba", "#6aa0ff", "#c3e06d", "#d77df2", "#5fd3e6"];
const BG = "#0d0b13", EMBER = "#ff8a4a";
const $ = s => document.querySelector(s);
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

let nodes = new Map(), selected = null, selectedArea = null, coreOpen = false, hovered = null, query = "", typeFilter = "", status = { apiKey: false };

/* ---------- API ---------- */
async function api(p, opts = {}) {
  const r = await fetch("/api/" + p, { method: opts.method || "GET", headers: { "content-type": "application/json" }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || "Erro " + r.status), { code: d.code, status: r.status });
  return d;
}
async function load() {
  const list = await api("nodes");
  nodes = new Map(list.map(n => [n.id, n]));
  if (selected && !nodes.has(selected)) selected = null;
  counts(); renderPanel();
}
const live = new EventSource("/api/events");
let liveT;
live.onmessage = e => { if (e.data === "changed") { clearTimeout(liveT); liveT = setTimeout(() => load().catch(() => {}), 120); } };
live.onerror = () => $("#conn").textContent = "servidor offline";

async function save(id, patch) {
  try { const n = await api("nodes/" + id, { method: "PUT", body: patch }); nodes.set(id, n); }
  catch { toast("Não consegui salvar. O servidor está rodando?"); }
}
async function link(a, b, on = true) {
  await api("link", { method: "POST", body: { a, b, on } }).catch(() => toast("Não consegui conectar."));
  await load();
}

/* ---------- geometria ---------- */
const cv = $("#cv"), ctx = cv.getContext("2d");
let W = 0, H = 0, dpr = 1, pos = new Map(), areaPos = new Map(), t0 = performance.now();
/* altura real do topo: no celular ele quebra em três linhas e cobriria o alto do cérebro */
let hudH = 70;
function resize() { hudH = $(".hud-top").offsetHeight; const r = $("#stage").getBoundingClientRect(); dpr = Math.min(devicePixelRatio || 1, 2); W = r.width; H = r.height; cv.width = W * dpr; cv.height = H * dpr; }
new ResizeObserver(resize).observe($("#stage"));

const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; };
const areaColor = a => a === "Inbox" ? "#d8d3e6" : PALETTE[Math.max(areasList().filter(x => x !== "Inbox").indexOf(a), 0) % PALETTE.length];
const areasList = () => [...new Set([...nodes.values()].map(n => n.area))].sort((a, b) => a.localeCompare(b, "pt-BR"));

function geometry() {
  const top = Math.max(70, hudH - 8);
  const cx = W / 2;
  const cy = top + (H - top - 90) / 2;
  const R = Math.min(W - 40, H - top - 100) / 2;
  return { cx, cy, R: Math.max(R, 140) };
}
const filtering = () => !!(query || typeFilter);
const matches = n => (!typeFilter || n.type === typeFilter) && (!query || (n.title + " " + n.area + " " + n.notes).toLowerCase().includes(query.toLowerCase()));

/* ---------- o cérebro ----------
   Um cérebro de perfil feito de triângulos vazados, em 3D. Coordenadas em
   unidades do próprio cérebro: x vai da testa (−) à nuca (+), y pra cima,
   z pra fora da tela. Cada quadro gira, projeta em perspectiva e converte
   pra pixels com S. As posições saem de um gerador com semente fixa: o
   cérebro tem sempre o mesmo desenho, só o movimento muda. */
function seeded(a) { return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const rnd = seeded(20261022);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(6.2832 * rnd());

/* o cérebro em repouso é luz de lua: brancos e cinzas-lilás, com faíscas âmbar
   na borda. Cor de verdade só onde há anotações (veja lightRegions). */
const COLORS = ["#f4f1fb", "#d3cee0", "#b4adc6", "#8c83a6", "#a59cbd", "#ffcf70", "#ece8f4", "#c8c2d6", "#8d86a0", "#9aa3c4"];
const pickFrom = weights => { let r = rnd() * weights.reduce((s, w) => s + w[1], 0); for (const [c, w] of weights) { if ((r -= w) <= 0) return c; } return weights[0][0]; };
const RIM = [[0, 30], [1, 22], [2, 18], [3, 14], [4, 8], [5, 8]];
const FACE = [[6, 34], [7, 20], [8, 15], [4, 13], [9, 8], [2, 10]];

/* contorno do córtex numa direção: elipsoide com testa mais alta, base
   achatada e o lobo temporal estufando embaixo */
const RX_FRONT = 1.08, RX_BACK = 1.02, RZ = .66;
function cortexRadius(dx, dy, dz) {
  const rx = dx < 0 ? RX_FRONT : RX_BACK;
  const ry = dy > 0 ? .74 * (1 - .07 * dx) : .4 + .2 * Math.exp(-(((dx + .15) / .45) ** 2));
  return 1 / Math.sqrt((dx / rx) ** 2 + (dy / ry) ** 2 + (dz / RZ) ** 2);
}
/* giros: faixas curvas e contínuas, como minhocas. Um seno sobre um campo
   torcido; os pontos ficam nas cristas e os vales (sulcos) ficam vazios. */
const gyri = (x, y, z) => Math.sin(9.5 * (x + .32 * Math.sin(3.1 * y + 1.7 * z) + .22 * Math.sin(4.3 * z - 2.2 * x))
  + 6.2 * (y + .28 * Math.sin(3.7 * x - 1.3 * z)) * .55 + 2.6 * Math.sin(2.3 * z + 1.1 * y));
const fold = gyri;
/* as fendas que fazem um cérebro parecer um cérebro: a lateral (separa o
   lobo temporal) e a central (frontal × parietal). A do meio, entre os
   hemisférios, fica de fora: vista de lado ela abriria um buraco no contorno. */
const segDist = (px, py, ax, ay, bx, by) => { const vx = bx - ax, vy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy))); return Math.hypot(px - ax - vx * t, py - ay - vy * t); };
const inFissure = (x, y, z) =>
  segDist(x, y, -.42, -.12, .5, .1) < .028 ||
  segDist(x, y, .02, .74, -.16, .06) < .02;

function particle(x, y, z, nx, ny, nz, inner) {
  const nl = Math.hypot(nx, ny, nz) || 1, far = 2.4 + rnd() * 1.6, d = [gauss(), gauss(), gauss()], dl = Math.hypot(...d) || 1;
  return {
    x, y, z, nx: nx / nl, ny: ny / nl, nz: nz / nl, inner,
    rim: pickFrom(RIM), face: pickFrom(FACE), edge: .42 + rnd() * .2,
    size: 1.7 + rnd() * 1.4, rot: rnd() * 6.283, spin: (rnd() - .5) * .0012, tw: rnd() * 6.283,
    // de onde vem na montagem inicial
    sx: d[0] / dl * far, sy: d[1] / dl * far, sz: d[2] / dl * far, delay: rnd() * 420
  };
}
const brain = [];
// córtex: casca com sulcos
while (brain.length < 7400) {
  const g = [gauss(), gauss(), gauss()], l = Math.hypot(...g), dx = g[0] / l, dy = g[1] / l, dz = g[2] / l;
  const r = cortexRadius(dx, dy, dz), x = dx * r, y = dy * r, z = dz * r, f = fold(x, y, z);
  if (inFissure(x, y, z) || (f < -.35 && rnd() < .6)) continue;
  // a crista do giro fica um pouco pra fora, o sulco um pouco pra dentro
  const k = (1 + .03 * f) * (.98 + rnd() * .02), rx = dx < 0 ? RX_FRONT : RX_BACK;
  const q = particle(x * k, y * k, z * k, x / rx ** 2, y / .55, z / RZ ** 2, false);
  q.sulcus = f < -.1; // no fundo do sulco o ponto acende menos: é isso que desenha as dobras
  brain.push(q);
}
// miolo esparso: dá volume quando o cérebro gira
for (let i = 0; i < 160; i++) {
  const g = [gauss(), gauss(), gauss()], l = Math.hypot(...g), dx = g[0] / l, dy = g[1] / l, dz = g[2] / l, r = cortexRadius(dx, dy, dz) * Math.cbrt(rnd()) * .8;
  brain.push(particle(dx * r, dy * r, dz * r, dx, dy, dz, true));
}
// cerebelo: atrás e embaixo, com estrias horizontais
// cerebelo: lâminas finas e paralelas (as folhas), bem marcadas
const CEREBELO = brain.length + 1100;
while (brain.length < CEREBELO) {
  const g = [gauss(), gauss(), gauss()], l = Math.hypot(...g), dx = g[0] / l, dy = g[1] / l, dz = g[2] / l;
  const x = .55 + dx * .3, y = -.36 + dy * .2, z = dz * .46;
  if (Math.sin(46 * (y + .08 * dx)) < -.35) continue;
  brain.push(particle(x, y, z, dx / .36, dy / .22, dz / .5, false));
}
// tronco: um cilindro que afina descendo
for (let i = 0; i < 300; i++) {
  const s = rnd(), y = -.32 - s * .6, a = rnd() * 6.283, r = .12 - s * .035;
  brain.push(particle(.28 + s * .08 + Math.cos(a) * r, y, Math.sin(a) * r, Math.cos(a), 0, Math.sin(a), false));
}
const STEM_BASE = { x: .36, y: -.98, z: 0 };

/* triângulos soltos no espaço em volta; alguns perto da câmera, grandes */
const ambient = Array.from({ length: 130 }, () => {
  const near = rnd() < .12;
  return { x: (rnd() - .5) * 4.6, y: (rnd() - .5) * 2.9, z: near ? 1.2 + rnd() * .9 : (rnd() - .5) * 2, c: pickFrom([[1, 30], [3, 30], [8, 20], [5, 10], [6, 10]]),
    size: near ? 9 + rnd() * 10 : 1.6 + rnd() * 2.2, rot: rnd() * 6.283, spin: (rnd() - .5) * .0006, drift: rnd() * 6.283, a: near ? .3 : .25 + rnd() * .35 };
});

/* giro: balança ±26° num ciclo de ~12s. Para devagar quando o ponteiro
   está sobre algo, pra o alvo não fugir do mouse; para na hora quando
   algo é escolhido, pra a câmera centralizar no lugar certo. */
let swayPhase = 0, swaySpeed = 1, lastT = performance.now();
const assembly = { start: performance.now() };
let corePos = { x: 0, y: 0 }, brainCenter = { x: 0, y: 0, S: 1 };

function project(p, rot, S, bx, by) {
  const x1 = p.x * rot.cy + p.z * rot.sy, z1 = -p.x * rot.sy + p.z * rot.cy;
  const y2 = p.y * rot.cp - z1 * rot.sp, z2 = p.y * rot.sp + z1 * rot.cp, f = 3.4 / (3.4 - z2);
  return { x: bx + x1 * S * f, y: by - y2 * S * f, z: z2, f };
}

/* lugar dos nós: cada área ganha uma região na superfície voltada pra
   tela, num arco por cima do cérebro; os nós da área se espalham em
   espiral em volta dela, projetos no meio. */
const TYPE_ORDER = ["projeto", "plano", "ideia"];
function surfaceZ(x, y) {
  const rx = x < 0 ? RX_FRONT : RX_BACK, ry = y > 0 ? .74 * (1 - .07 * x) : .4 + .2 * Math.exp(-(((x + .15) / .45) ** 2));
  return RZ * Math.sqrt(Math.max(0, 1 - (x / rx) ** 2 - (y / ry) ** 2)) * .96 + .04;
}
let layoutKey = "", layout = null;
function nodeLayout() {
  const key = [...nodes.values()].map(n => [n.id, n.area, n.type, n.created].join("|")).join("\n");
  if (layout && key === layoutKey) return layout;
  layoutKey = key;
  const areas = areasList(), regions = new Map(), base = new Map(), span = 1.2 * Math.PI;
  areas.forEach((a, i) => {
    const th = 1.1 * Math.PI - (i + .5) * span / Math.max(areas.length, 1);
    const c = { x: Math.cos(th) * .62, y: Math.sin(th) * .36 + .04 };
    regions.set(a, { c, out: { x: Math.cos(th) * 1.18, y: Math.sin(th) * .86 + .1, z: .1 }, th });
    const group = [...nodes.values()].filter(n => n.area === a).sort((p, q) => TYPE_ORDER.indexOf(p.type) - TYPE_ORDER.indexOf(q.type) || p.created.localeCompare(q.created));
    group.forEach((n, j) => {
      const ang = j * 2.39996 + hash(a) * 6.283, rad = j ? .1 + .1 * Math.sqrt(j - 1) : 0;
      let x = c.x + Math.cos(ang) * rad * 1.15, y = c.y + Math.sin(ang) * rad * .85;
      const lim = .9 / Math.hypot(x / RX_FRONT, y / .74); if (lim < 1) { x *= lim; y *= lim; }
      base.set(n.id, { x, y, z: surfaceZ(x, y), rx: c.x, ry: c.y, first: !j });
    });
  });
  /* áreas vizinhas se encostam: afasta os nós uns dos outros até nenhum
     cobrir o outro, sem deixar ninguém sair do cérebro */
  const pts = [...base.entries()].map(([id, b]) => ({ b, r: nodes.get(id).type === "projeto" ? .1 : .068 }));
  for (let step = 0; step < 80; step++) {
    let moved = false;
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
      const p = pts[i], q = pts[j], dx = q.b.x - p.b.x || .001 * (j - i), dy = q.b.y - p.b.y || .001, d = Math.hypot(dx, dy), gap = p.r + q.r - d;
      if (gap <= .001) continue;
      const k = gap / d / 2; moved = true;
      p.b.x -= dx * k; p.b.y -= dy * k; q.b.x += dx * k; q.b.y += dy * k;
    }
    pts.forEach(({ b }) => { const lim = .86 / Math.hypot(b.x / (b.x < 0 ? RX_FRONT : RX_BACK), b.y / (b.y > 0 ? .7 : .42)); if (lim < 1) { b.x *= lim; b.y *= lim; } });
    if (!moved) break;
  }
  base.forEach(b => b.z = surfaceZ(b.x, b.y));
  // a região (luz, linha de chamada e leque de nomes) acompanha onde os nós ficaram
  regions.forEach((g, a) => {
    const own = [...base].filter(([id]) => nodes.get(id).area === a).map(([, b]) => b), mean = k => own.reduce((t, b) => t + b[k], 0) / own.length;
    g.c = { x: mean("x"), y: mean("y") };
    own.forEach(b => { b.rx = g.c.x; b.ry = g.c.y; });
  });
  return layout = { regions, base };
}

/* cada área acende a própria região do cérebro, e a região cresce com o
   número de nós: dá pra ver de longe onde a pessoa mais pensa. A borda se
   desfaz aos poucos (p.tw é o sorteio fixo de cada ponto). */
let litKey = "", iconScale = 1;
function lightRegions(regions) {
  const areas = [...regions.keys()], count = a => [...nodes.values()].filter(n => n.area === a).length;
  const spots = areas.map(a => ({ ...regions.get(a).c, r: Math.min(.52, .25 + .06 * Math.sqrt(count(a))) }));
  const key = JSON.stringify(spots);
  if (key === litKey) return;
  litKey = key;
  for (const p of brain) {
    p.area = -1;
    if (p.z < -.1) continue;
    let best = 1;
    spots.forEach((c, i) => { const d = Math.hypot(p.x - c.x, p.y - c.y) / c.r; if (d < best) { best = d; p.area = i; } });
    if (p.area >= 0 && best ** 2.5 > p.tw / 6.283) p.area = -1;
  }
}

/* ---------- desenho ---------- */
function circle(x, y, r) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); }
/* rótulo sobre uma placa da cor do fundo: o texto passa por cima de
   milhares de triângulos e precisa continuar legível */
const FONT = "Geist, system-ui, sans-serif";
function label(text, x, y, align, color, weight = 500, size = 12, plate = true) {
  ctx.font = `${weight} ${size}px ${FONT}`; ctx.textAlign = align;
  if (plate) {
    const w = ctx.measureText(text).width, px = size * .45, x0 = align === "left" ? x : align === "right" ? x - w : x - w / 2;
    ctx.beginPath(); ctx.roundRect(x0 - px, y - size * 1.08, w + px * 2, size * 1.5, size * .4); ctx.fillStyle = "rgba(13,11,19,.78)"; ctx.fill();
  }
  ctx.fillStyle = color; ctx.fillText(text, x, y);
}
// mistura uma cor com o fundo: t = 1 é a cor pura
const mix = (hex, t) => "#" + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * t + parseInt(BG.slice(i, i + 2), 16) * (1 - t)).toString(16).padStart(2, "0")).join("");
const short = (s, n) => s.length > n ? s.slice(0, n - 1) + "…" : s;
const tri = (path, x, y, s, r) => { path.moveTo(x + Math.cos(r) * s, y + Math.sin(r) * s); path.lineTo(x + Math.cos(r + 2.094) * s, y + Math.sin(r + 2.094) * s); path.lineTo(x + Math.cos(r + 4.189) * s, y + Math.sin(r + 4.189) * s); path.closePath(); };
const ALPHAS = [.13, .27, .46], RIM_ALPHAS = [.24, .44, .7], LIT_ALPHAS = [.34, .62, .95];

function frame() {
  const now = performance.now(), t = reduce ? 0 : now - t0, dt = Math.min(now - lastT, 64); lastT = now;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!W) return;
  stepAnim();
  ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * view.x, dpr * view.y);

  /* o cérebro com as áreas em volta ocupa ~3,3 S de largura e ~2,3 S de
     altura, mais os nomes: em tela estreita, quem manda é o espaço livre,
     senão as áreas saem do palco e o CLAUDE.MD some atrás da captura */
  const { cx, cy, R } = geometry(), S = Math.min(R, W / 2.95, (H - Math.max(70, hudH - 8) - 150) / 2.12), bx = cx - S * .04, by = cy + 4 - S * .02;
  brainCenter = { x: bx, y: by, S };
  if (!reduce) {
    const target = hovered ? 0 : (selected || selectedArea || coreOpen) ? 0 : 1;
    swaySpeed += (target - swaySpeed) * Math.min(1, dt / 350);
    swayPhase += dt * swaySpeed * .0005;
  }
  const yaw = reduce ? -.2 : Math.sin(swayPhase) * .46 - .12, pitch = -.1;
  const rot = { cy: Math.cos(yaw), sy: Math.sin(yaw), cp: Math.cos(pitch), sp: Math.sin(pitch) };
  const focus = hovered && nodes.get(hovered) ? hovered : selected;
  const near = new Set(focus && nodes.get(focus) ? [focus, ...nodes.get(focus).links] : []);
  const dimmed = n => (filtering() && !matches(n)) || (focus && !near.has(n.id)) || (selectedArea && !focus && n.area !== selectedArea);
  const quiet = focus || selectedArea || filtering() ? .5 : 1;
  /* ao aproximar, traços, ícones e nomes crescem menos que o mapa: sobra
     espaço entre eles e aparecem os nomes que não cabiam de longe */
  const thin = 1 / Math.sqrt(view.k), small = Math.min(1, Math.max(.66, S / 290));
  const u = iconScale = thin * small, text = thin * Math.max(.94, Math.sqrt(small)); // os nomes encolhem menos que os ícones
  const { regions, base } = nodeLayout(), areas = [...regions.keys()];
  lightRegions(regions);
  const hotArea = areas.indexOf(focus && nodes.get(focus) ? nodes.get(focus).area : selectedArea);

  // halo: um respiro violeta atrás do cérebro, quase imperceptível
  const g = ctx.createRadialGradient(bx, by, 0, bx, by, S * 1.5); g.addColorStop(0, "rgba(122,85,240,.13)"); g.addColorStop(1, "rgba(122,85,240,0)");
  ctx.fillStyle = g; ctx.fillRect(bx - S * 1.6, by - S * 1.6, S * 3.2, S * 3.2);

  // triângulos soltos, com paralaxe de metade do giro
  const half = { cy: Math.cos(yaw * .5), sy: Math.sin(yaw * .5), cp: rot.cp, sp: rot.sp };
  ctx.lineWidth = thin;
  ambient.forEach(p => {
    const q = project({ x: p.x + Math.sin(t * .00009 + p.drift) * .05, y: p.y + Math.cos(t * .00007 + p.drift) * .04, z: p.z }, half, S, bx, by);
    const path = new Path2D(); tri(path, q.x, q.y, p.size * q.f * thin * small, p.rot + t * p.spin);
    ctx.globalAlpha = p.a * quiet; ctx.strokeStyle = COLORS[p.c]; ctx.stroke(path);
  });

  // o cérebro, em lotes por cor e profundidade: ~30 traços por quadro em vez de 3 mil
  const NC = COLORS.length + areas.length, tint = [...COLORS, ...areas.map(areaColor)];
  const buckets = Array.from({ length: NC * 6 }, () => null);
  const introAge = now - assembly.start;
  for (const p of brain) {
    let { x, y, z } = p;
    if (!reduce && introAge < 1400) {
      const e = EASE_OUT(Math.min(1, Math.max(0, (introAge - p.delay) / 900)));
      x = p.sx + (x - p.sx) * e; y = p.sy + (y - p.sy) * e; z = p.sz + (z - p.sz) * e;
    }
    const q = project({ x, y, z }, rot, S, bx, by);
    const nzs = p.ny * rot.sp + (-p.nx * rot.sy + p.nz * rot.cy) * rot.cp, nz = Math.abs(nzs);
    // a face de trás fica escondida pelo próprio cérebro: sem ela, a frente
    // mostra os giros limpos em vez de duas camadas de ruído sobrepostas
    if (!p.inner && nzs < -.12) continue;
    const onRim = !p.inner && nz < p.edge, lit = p.area >= 0, c = lit ? COLORS.length + p.area : onRim ? p.rim : p.face;
    const depth = (q.z + 1.1) / 2.2 + (reduce ? 0 : .12 * Math.sin(t * .0016 + p.tw)), lvl = depth < .38 ? 0 : depth < .66 ? 1 : 2;
    const key = ((onRim ? NC : 0) + c) * 3 + (p.inner ? Math.min(lvl, 1) : p.sulcus && !onRim ? Math.max(0, lvl - 1) : lvl);
    const path = buckets[key] || (buckets[key] = new Path2D());
    tri(path, q.x, q.y, p.size * q.f * thin * Math.min(1, Math.max(S / 260, .7)), p.rot + t * p.spin);
  }
  // cérebro pequeno junta os pontos: menos luz em cada um, senão a borda estoura no branco
  const glow = Math.min(1, Math.max(.45, S / 340));
  ctx.globalCompositeOperation = "lighter"; ctx.lineWidth = thin;
  buckets.forEach((path, key) => {
    if (!path) return;
    const ci = Math.floor(key / 3), rim = ci >= NC, c = ci % NC, area = c - COLORS.length;
    ctx.globalAlpha = area >= 0 ? LIT_ALPHAS[key % 3] * Math.sqrt(glow) * (area === hotArea ? 1 : quiet) : (rim ? RIM_ALPHAS : ALPHAS)[key % 3] * quiet * glow; ctx.strokeStyle = tint[c]; ctx.stroke(path);
  });
  ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;

  // nós, áreas e núcleo, projetados com o mesmo giro
  pos = new Map(); areaPos = new Map();
  /* o rótulo de cada nó sai pra longe do centro da região dele: num grupo,
     os nomes se abrem em leque em vez de se empilharem do mesmo lado. O
     primeiro, no meio do grupo, leva o nome embaixo. */
  base.forEach((b, id) => {
    const q = project(b, rot, S, bx, by), rc = project({ x: b.rx, y: b.ry, z: surfaceZ(b.rx, b.ry) }, rot, S, bx, by);
    pos.set(id, { x: q.x, y: q.y, a: b.first ? Math.PI / 2 : Math.atan2(q.y - rc.y, q.x - rc.x) });
  });
  regions.forEach((r, a) => {
    const o = project(r.out, rot, S, bx, by), c = project({ ...r.c, z: surfaceZ(r.c.x, r.c.y) }, rot, S, bx, by);
    areaPos.set(a, { x: o.x, y: o.y, a: Math.atan2(o.y - by, o.x - bx), cx: c.x, cy: c.y });
  });
  const cq = project(STEM_BASE, rot, S, bx, by); corePos = { x: cq.x, y: cq.y };

  // linhas de chamada: de cada área até a região dela, como num atlas
  areaPos.forEach((p, a) => {
    const dim = selectedArea && selectedArea !== a;
    ctx.globalAlpha = dim ? .15 : .7; ctx.strokeStyle = areaColor(a); ctx.lineWidth = thin;
    ctx.setLineDash([2 * thin, 4 * thin]); ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.cx, p.cy); ctx.stroke(); ctx.setLineDash([]);
  });
  ctx.globalAlpha = 1;

  // conexões entre nós, curvando pra fora do cérebro
  nodes.forEach(n => n.links.forEach(l => {
    if (l < n.id || !pos.has(l) || !pos.has(n.id)) return;
    const a = pos.get(n.id), b = pos.get(l), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const bend = .35 * Math.min(1, Math.hypot(a.x - b.x, a.y - b.y) / S); // perto quase reta, longe em arco
    const hot = focus && (n.id === focus || l === focus);
    ctx.strokeStyle = "#f4f1fb"; ctx.globalAlpha = hot ? .95 : (focus || filtering() ? .12 : .5); ctx.lineWidth = (hot ? 2 : 1.2) * u;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(mx + (mx - bx) * bend, my + (my - by) * bend, b.x, b.y); ctx.stroke();
  }));
  ctx.globalAlpha = 1;

  // núcleo CLAUDE.md, na base do tronco: é por ali que o Claude entra
  const pulse = reduce ? 0 : Math.sin(t * .002) * 2.5, kx = corePos.x, ky = corePos.y, coreOn = coreOpen || hovered === "__core";
  const cr = (42 + pulse) * u, cg = ctx.createRadialGradient(kx, ky, 0, kx, ky, cr); cg.addColorStop(0, "rgba(255,138,74,.4)"); cg.addColorStop(1, "rgba(255,138,74,0)");
  circle(kx, ky, cr); ctx.fillStyle = cg; ctx.fill();
  circle(kx, ky, 17 * u); ctx.fillStyle = EMBER; ctx.fill();
  if (coreOn) { circle(kx, ky, 22 * u); ctx.strokeStyle = "#fff"; ctx.lineWidth = 2 * u; ctx.stroke(); }
  ctx.fillStyle = "#2a1006"; ctx.beginPath(); ctx.moveTo(kx, ky - 8 * u); ctx.lineTo(kx + 7.5 * u, ky + 5 * u); ctx.lineTo(kx - 7.5 * u, ky + 5 * u); ctx.closePath(); ctx.fill();
  label("CLAUDE.md", kx, ky + 38 * u, "center", "#fff", 600, 13 * text);

  // áreas: um anel pequeno fora do cérebro, com o nome
  const placedAreas = [{ x: kx - 50 * u, y: ky - 22 * u, w: 100 * u, h: 66 * u }], areaLabels = [];
  areaPos.forEach((p, a) => {
    const col = areaColor(a), on = selectedArea === a || hovered === "area:" + a, dim = selectedArea && selectedArea !== a;
    const ox = Math.cos(p.a), oy = Math.sin(p.a), align = ox > .3 ? "left" : ox < -.3 ? "right" : "center";
    ctx.globalAlpha = dim ? .35 : 1;
    // quadradinho, como a amostra de cor da lista de áreas no painel
    ctx.beginPath(); ctx.roundRect(p.x - 7 * u, p.y - 7 * u, 14 * u, 14 * u, 4 * u); ctx.fillStyle = col; ctx.fill();
    if (on) { ctx.beginPath(); ctx.roundRect(p.x - 11 * u, p.y - 11 * u, 22 * u, 22 * u, 7 * u); ctx.strokeStyle = "#fff"; ctx.lineWidth = 2 * u; ctx.stroke(); }
    const at = short(a, 24), as = 14 * text;
    let lx = p.x + ox * 20 * u, ly = p.y + oy * 20 * u + (align === "center" ? (oy < 0 ? -4 : 12) : 5) * u, al = align;
    ctx.font = `600 ${as}px ${FONT}`;
    const aw = ctx.measureText(at).width, left = al === "left" ? lx : al === "right" ? lx - aw : lx - aw / 2;
    /* sem espaço do lado (celular, ou os botões de zoom à direita): tenta
       em cima, embaixo e mais acima do anel, e fica com o primeiro lugar
       que não cobre nenhum ícone de nó */
    const minX = (12 - view.x) / view.k, maxX = (W - 12 - view.x) / view.k;
    if (left < minX || left + aw > maxX) {
      const cxl = Math.min(Math.max(p.x, minX + aw / 2), maxX - aw / 2);
      const free = y => ![...pos.entries()].some(([id, q]) => { const r = (nodes.get(id)?.type === "projeto" ? 20 : 12) * u; return q.x + r > cxl - aw / 2 - 6 * u && q.x - r < cxl + aw / 2 + 6 * u && q.y + r > y - as && q.y - r < y + 4 * u; });
      al = "center"; lx = cxl; ly = [p.y - 16 * u, p.y + 26 * u, p.y - 38 * u, p.y + 48 * u, p.y - 62 * u, p.y + 72 * u].find(free) ?? p.y - 16 * u;
    }
    // o texto vai por último, por cima dos nós: no celular ele pode subir pra cima do círculo de um projeto
    areaLabels.push({ at, as, lx, ly, al, color: on ? "#fff" : col, alpha: dim ? .35 : 1 });
    placedAreas.push({ x: al === "left" ? lx : al === "right" ? lx - aw : lx - aw / 2, y: ly - as, w: aw, h: as * 1.4 }, { x: p.x - 9 * u, y: p.y - 9 * u, w: 18 * u, h: 18 * u });
  });
  ctx.globalAlpha = 1;

  // nós: primeiro os desenhos, depois os nomes
  const glyphs = [], jobs = [];
  nodes.forEach(n => {
    const p = pos.get(n.id); if (!p) return;
    const col = areaColor(n.area), isSel = n.id === selected, isHov = n.id === hovered, on = isSel || isHov, dim = dimmed(n);
    const ox = Math.cos(p.a), oy = Math.sin(p.a), align = ox > .3 ? "left" : ox < -.3 ? "right" : "center";
    const lift = (align === "center" ? (oy < 0 ? -4 : 9) : 4) * u;
    ctx.globalAlpha = dim ? .25 : 1;
    /* a forma diz o tipo (disco com iniciais, anel com miolo, ponto) e a cor
       diz a área. Pausado perde o brilho; feito ganha um selo de visto. */
    const R0 = { projeto: 19, plano: 10, ideia: 6 }[n.type] * u, ink = n.status === "pausado" ? mix(col, .5) : col;
    circle(p.x, p.y, R0 + 4 * u); ctx.fillStyle = "rgba(13,11,19,.82)"; ctx.fill();
    circle(p.x, p.y, R0);
    if (n.type === "plano") {
      ctx.fillStyle = BG; ctx.fill(); ctx.strokeStyle = ink; ctx.lineWidth = 2.2 * u; ctx.stroke();
      circle(p.x, p.y, 3.8 * u); ctx.fillStyle = ink; ctx.fill();
    } else { ctx.fillStyle = ink; ctx.fill(); }
    if (n.type === "projeto") {
      const ini = n.title.replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase() || "•";
      label(ini, p.x, p.y + 4.6 * u, "center", BG, 600, 13 * u, false);
    }
    if (n.status === "feito") {
      const bx2 = p.x + R0 * .75, by2 = p.y - R0 * .75, b = Math.min(5.5 * u, R0 * .7);
      circle(bx2, by2, b + 1.5 * u); ctx.fillStyle = BG; ctx.fill(); circle(bx2, by2, b); ctx.fillStyle = "#fff"; ctx.fill();
      ctx.beginPath(); ctx.moveTo(bx2 - b * .45, by2); ctx.lineTo(bx2 - b * .1, by2 + b * .38); ctx.lineTo(bx2 + b * .5, by2 - b * .35); ctx.strokeStyle = BG; ctx.lineWidth = 1.6 * u; ctx.stroke();
    }
    if (on) { circle(p.x, p.y, R0 + 5 * u); ctx.strokeStyle = "#fff"; ctx.lineWidth = 2 * u; ctx.stroke(); }
    const g = R0 + 2 * u, out = R0 + 11 * u;
    glyphs.push({ id: n.id, x: p.x - g, y: p.y - g, w: g * 2, h: g * 2 });
    jobs.push({ id: n.id, rank: on ? 0 : 1 + TYPE_ORDER.indexOf(n.type), dim, text: short(n.title, on ? 44 : 26), x: p.x + ox * out, y: p.y + oy * out + lift, align,
      color: on ? "#fff" : n.status === "pausado" ? "#a9a2bb" : "#ece8f6", weight: on || n.type === "projeto" ? 600 : 400, size: (n.type === "projeto" ? 13 : 12) * text });
  });
  ctx.globalAlpha = 1;

  /* nomes: cada um só entra se não cobrir outro nome nem o desenho de outro
     nó. O que está em foco entra sempre; o resto, por ordem de importância.
     Quem ficou de fora aparece ao passar o mouse ou ao aproximar. */
  const viewL = (6 - view.x) / view.k, viewR = (W - 6 - view.x) / view.k;
  const taken = [...placedAreas], hit2 = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  jobs.sort((a, b) => (a.rank + (a.dim ? 10 : 0)) - (b.rank + (b.dim ? 10 : 0))).forEach(j => {
    if (j.rank > 0 && filtering() && j.dim) return;
    ctx.font = `${j.weight} ${j.size}px ${FONT}`;
    const w = ctx.measureText(j.text).width, x0 = j.align === "left" ? j.x : j.align === "right" ? j.x - w : j.x - w / 2;
    const box = { x: x0 - 5 * u, y: j.y - j.size * 1.08, w: w + 10 * u, h: j.size * 1.5 };
    // nome que não cabe na tela não aparece cortado; o do nó em foco é puxado pra dentro
    if (box.x < viewL || box.x + box.w > viewR) {
      if (j.rank > 0) return;
      const dx = Math.max(viewL - box.x, 0) || Math.min(viewR - box.x - box.w, 0); j.x += dx; box.x += dx;
    }
    if (j.rank > 0 && (taken.some(b => hit2(box, b)) || glyphs.some(g => g.id !== j.id && hit2(box, g)))) return;
    taken.push(box);
    ctx.globalAlpha = j.dim ? .22 : 1;
    label(j.text, j.x, j.y, j.align, j.color, j.weight, j.size);
  });
  areaLabels.forEach(l => { ctx.globalAlpha = l.alpha; label(l.at, l.lx, l.ly, l.al, l.color, 600, l.as); });
  ctx.globalAlpha = 1;
}
function loop() { frame(); requestAnimationFrame(loop); }
requestAnimationFrame(loop);

/* ---------- interação no mapa ---------- */
/* zoom e arrastar: view = deslocamento (x, y) e escala (k) do mapa */
const view = { k: 1, x: 0, y: 0 }, K_MIN = .5, K_MAX = 4;
let anim = null;
const local = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
const toWorld = p => ({ x: (p.x - view.x) / view.k, y: (p.y - view.y) / view.k });
const clampK = k => Math.min(K_MAX, Math.max(K_MIN, k));

/* curva cúbica de Bézier como no CSS: x é o tempo, y o progresso */
function bezier(x1, y1, x2, y2) {
  const at = (t, a, b) => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;
  const slope = (t, a, b) => 3 * (1 - 3 * b + 3 * a) * t * t + 2 * (3 * b - 6 * a) * t + 3 * a;
  return x => {
    if (x <= 0 || x >= 1) return x;
    let t = x;
    for (let i = 0; i < 8; i++) { const err = at(t, x1, x2) - x, s = slope(t, x1, x2); if (Math.abs(err) < 1e-5 || Math.abs(s) < 1e-6) break; t -= err / s; }
    return at(Math.min(1, Math.max(0, t)), y1, y2);
  };
}
/* a mesma --ease-out do CSS: a câmera responde ao clique na hora e assenta devagar */
const EASE_OUT = bezier(.23, 1, .32, 1);

function zoomAt(sx, sy, factor) {
  anim = null;
  const k = clampK(view.k * factor), f = k / view.k;
  view.x = sx - (sx - view.x) * f; view.y = sy - (sy - view.y) * f; view.k = k;
}
/* quem pediu menos movimento vê a câmera chegar direto, sem viajar */
function animateTo(to, dur = 400) {
  if (reduce || !dur) { anim = null; Object.assign(view, to); return; }
  anim = { from: { ...view }, to, start: performance.now(), dur };
}
function stepAnim() {
  if (!anim) return;
  const p = Math.min(1, (performance.now() - anim.start) / anim.dur), e = EASE_OUT(p);
  ["k", "x", "y"].forEach(key => view[key] = anim.from[key] + (anim.to[key] - anim.from[key]) * e);
  if (p === 1) anim = null;
}
/* botões + e −: cliques seguidos somam a partir do destino em curso, não do quadro atual */
function zoomStep(factor) {
  const b = anim ? anim.to : view, k = clampK(b.k * factor), f = k / b.k;
  animateTo({ k, x: W / 2 - (W / 2 - b.x) * f, y: H / 2 - (H / 2 - b.y) * f }, 240);
}
const resetView = (dur = 400) => animateTo({ k: 1, x: 0, y: 0 }, dur);
/* leva o ponto clicado ao centro do mapa e aproxima. Nunca afasta: se já
   está mais perto que o alvo, só centraliza. */
const FOCUS_K = { node: 2.2, area: 1.8, core: 1.6 };
function focusOn(p, kind) {
  if (!p) return;
  /* com a gaveta aberta (janela estreita), o centro é o do pedaço de mapa
     que sobra acima dela */
  const { cx } = geometry(), covered = narrow.matches && $("#aside").classList.contains("open") ? $("#aside").offsetHeight - 60 : 0;
  const top = Math.max(70, hudH - 8), cy = covered ? top + (H - covered - top) / 2 : geometry().cy, k = clampK(Math.max(view.k, FOCUS_K[kind]));
  animateTo({ k, x: cx - p.x * k, y: cy - p.y * k });
}
function centerOn(id) { focusOn(pos.get(id), "node"); }

function hit(e) {
  const { x, y } = toWorld(local(e)), min = 12 / view.k, u = iconScale;
  let best = null, bd = Infinity;
  const test = (id, p, rad) => { const d = Math.hypot(p.x - x, p.y - y); if (d < Math.max(rad, min) && d < bd) { bd = d; best = id; } };
  pos.forEach((p, id) => test(id, p, nodes.get(id)?.type === "projeto" ? 25 * u : 17 * u));
  areaPos.forEach((p, a) => test("area:" + a, p, 22 * u));
  test("__core", corePos, 25 * u);
  return best;
}
/* zoom: false quando a escolha veio do teclado (Esc), que nunca anima */
function pick(h, zoom = true) {
  const had = selected || selectedArea || coreOpen;
  selected = null; selectedArea = null; coreOpen = false;
  if (h === "__core") coreOpen = true;
  else if (h && h.startsWith("area:")) selectedArea = h.slice(5);
  else selected = h;
  swaySpeed = 0; showTab("node"); renderPanel(true, zoom); sheet(!!h);
  // saiu de um ícone (clique no vazio ou Esc): o mapa volta ao cérebro inteiro
  if (!h) { if (had) resetView(zoom ? 400 : 0); return; }
  if (!zoom) return;
  if (h === "__core") focusOn(corePos, "core");
  else if (selectedArea) focusOn(areaPos.get(selectedArea), "area");
  else centerOn(h);
}

const pointers = new Map();
let drag = null;
cv.addEventListener("pointerdown", e => {
  cv.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, local(e));
  anim = null;
  const pts = [...pointers.values()];
  drag = pts.length === 1
    ? { mode: "pan", start: pts[0], vx: view.x, vy: view.y, moved: false }
    : { mode: "pinch", dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), moved: true };
});
cv.addEventListener("pointermove", e => {
  const p = local(e);
  if (!pointers.has(e.pointerId)) { hovered = hit(e); cv.style.cursor = hovered ? "pointer" : "grab"; return; }
  pointers.set(e.pointerId, p);
  const pts = [...pointers.values()];
  if (drag && drag.mode === "pan" && pts.length === 1) {
    const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    if (drag.moved) { view.x = drag.vx + dx; view.y = drag.vy + dy; cv.style.cursor = "grabbing"; hovered = null; }
  }
  if (drag && drag.mode === "pinch" && pts.length >= 2) {
    const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    zoomAt((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2, d / drag.dist);
    drag.dist = d;
  }
});
function endPointer(e) {
  const wasTap = drag && !drag.moved && pointers.size === 1 && e.type === "pointerup";
  pointers.delete(e.pointerId);
  if (wasTap) pick(hit(e));
  if (pointers.size === 0) drag = null;
  if (pointers.size === 1 && drag) { const p = [...pointers.values()][0]; drag = { mode: "pan", start: p, vx: view.x, vy: view.y, moved: true }; }
  cv.style.cursor = "grab";
}
cv.addEventListener("pointerup", endPointer);
cv.addEventListener("pointercancel", endPointer);
cv.addEventListener("pointerleave", () => { if (!pointers.size) hovered = null; });
cv.addEventListener("wheel", e => { e.preventDefault(); const p = local(e); zoomAt(p.x, p.y, Math.exp(-e.deltaY * (e.ctrlKey ? .01 : .0015))); }, { passive: false });
cv.addEventListener("dblclick", e => { const p = local(e); if (!hit(e)) { const k = clampK(view.k * 1.8), r = k / view.k; animateTo({ k, x: p.x - (p.x - view.x) * r, y: p.y - (p.y - view.y) * r }, 300); } });
$("#z-in").onclick = () => zoomStep(1.35);
$("#z-out").onclick = () => zoomStep(1 / 1.35);
$("#z-reset").onclick = () => resetView();
/* atalhos de teclado são repetidos o tempo todo: respondem sem animação */
document.addEventListener("keydown", e => {
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "") || e.metaKey || e.ctrlKey || e.altKey) return;
  const keys = { "+": () => zoomAt(W / 2, H / 2, 1.35), "=": () => zoomAt(W / 2, H / 2, 1.35), "-": () => zoomAt(W / 2, H / 2, 1 / 1.35), "0": () => resetView(0), "Escape": () => { setType(""); pick(null, false); }, "/": () => $("#search").focus() };
  if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
});
/* abre um nó a partir de qualquer lista; a busca já cumpriu o papel dela */
function openNode(id) {
  $("#search").value = query = "";
  selected = id; selectedArea = null; coreOpen = false;
  showTab("node"); renderPanel(true); sheet(true); centerOn(id);
}
/* buscar e filtrar mostram o resultado no mapa (o resto escurece) e em lista no painel */
function showResults() {
  const had = selected || selectedArea || coreOpen;
  selected = null; selectedArea = null; coreOpen = false;
  showTab("node"); renderPanel(true, false);
  if (had) resetView();
}
const found = () => [...nodes.values()].filter(matches).sort((a, b) => b.updated.localeCompare(a.updated));
$("#search").addEventListener("input", e => { query = e.target.value.trim(); showResults(); sheet(!!query); });
$("#search").addEventListener("keydown", e => {
  if (e.key === "Enter" && query && found()[0]) { e.preventDefault(); e.target.blur(); openNode(found()[0].id); }
  if (e.key === "Escape") { e.preventDefault(); e.target.value = query = ""; e.target.blur(); showResults(); sheet(false); }
});
function setType(t) {
  typeFilter = t;
  document.querySelectorAll(".kinds button").forEach(b => b.setAttribute("aria-pressed", b.dataset.type === t));
}
document.querySelectorAll(".kinds button").forEach(b => b.onclick = () => { setType(typeFilter === b.dataset.type ? "" : b.dataset.type); showResults(); });

function counts() {
  Object.keys(TYPES).forEach(k => $("#c-" + k).textContent = [...nodes.values()].filter(n => n.type === k).length);
  $("#stage-empty").hidden = nodes.size > 0;
}

/* ---------- painel ---------- */
/* em janela estreita o painel é uma gaveta; na larga, sheet() não muda nada visível */
const narrow = matchMedia("(max-width: 900px)");
function sheet(open) {
  $("#aside").classList.toggle("open", open);
  const b = $("#sheet-toggle"); b.setAttribute("aria-expanded", open); b.setAttribute("aria-label", open ? "Recolher painel" : "Abrir painel");
}
$("#sheet-toggle").onclick = () => sheet(!$("#aside").classList.contains("open"));
function showTab(which) {
  $("#tab-node").setAttribute("aria-selected", which === "node"); $("#tab-claude").setAttribute("aria-selected", which === "claude");
  $("#pane-node").hidden = which !== "node"; $("#pane-claude").hidden = which !== "claude";
}
$("#tab-node").onclick = () => { showTab("node"); sheet(true); };
$("#tab-claude").onclick = () => { showTab("claude"); sheet(true); $("#ask").focus(); };

function el(tag, props = {}, kids = []) { const e = Object.assign(document.createElement(tag), props); kids.forEach(k => k != null && e.append(k)); return e; }
const glyph = n => el("i", { className: "g-" + n.type, style: "--c:" + areaColor(n.area) });
const plural = (n, one, many) => n + " " + (n === 1 ? one : many);
function ago(iso) {
  const d = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 864e5);
  if (!(d > 0)) return "hoje";
  if (d === 1) return "ontem";
  if (d < 30) return `há ${d} dias`;
  return new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "short", year: d > 300 ? "numeric" : undefined });
}
const row = (icon, text, side, onclick) => { const b = el("button", { type: "button", className: "row", onclick }, [icon, el("span", { className: "lt", textContent: text })]); if (side) b.append(el("span", { className: "la", textContent: side })); return b; };
function nodeList(list, side = m => m.area) {
  return el("ul", { className: "list" }, list.map(m => el("li", {}, [row(glyph(m), m.title, side(m), () => openNode(m.id))])));
}

let saveTimer = null;
/* o painel troca de conteúdo num salto; um desvanecer curto mostra que é
   outro nó. Só quando a troca veio de um clique: as recargas ao vivo (a cada
   arquivo salvo) e o Esc redesenham sem animar. */
function fadeIn(pane) {
  if (reduce || !pane.animate) return;
  pane.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: "cubic-bezier(.23, 1, .32, 1)" });
}
function renderPanel(force, animate = force) {
  const pane = $("#pane-node");
  const n = selected && nodes.get(selected);
  if (!force && n && pane.dataset.id === n.id && pane.contains(document.activeElement)) { refreshLinks(n); return; }
  if (animate) fadeIn(pane);
  if (force) pane.scrollTop = 0;
  pane.dataset.id = n ? n.id : "";
  pane.replaceChildren();
  if (coreOpen) return renderCore(pane);
  if (selectedArea) return renderArea(pane, selectedArea);
  if (!n) return renderHome(pane);
  const ed = el("div", { className: "editor" });
  const crumb = el("button", { className: "crumb", type: "button" });
  const paintCrumb = m => { crumb.style.setProperty("--c", areaColor(m.area)); crumb.replaceChildren(el("i", { className: "g-" + m.type }), m.area); crumb.title = "Ver a área " + m.area; crumb.onclick = () => pick("area:" + m.area); };
  paintCrumb(n);
  const title = el("textarea", { className: "title-in", id: "f-title", rows: 1, value: n.title }); title.setAttribute("aria-label", "Título");
  const fit = f => { const y = pane.scrollTop; f.style.height = "auto"; f.style.height = f.scrollHeight + "px"; pane.scrollTop = y; };
  /* opções lado a lado: são poucas, e assim dá pra ver todas e trocar com um clique */
  const seg = (id, name, opts, val) => {
    const f = el("fieldset", { className: "seg", id }); f.setAttribute("aria-label", name);
    Object.entries(opts).forEach(([k, v]) => f.append(el("label", {}, [el("input", { type: "radio", name: id, value: k, checked: k === val }), v])));
    return { el: f, get value() { return f.querySelector(":checked").value; } };
  };
  const fType = seg("f-type", "Tipo", Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [k, v.one])), n.type);
  const fStatus = seg("f-status", "Status", STATUS, n.status);
  const dl = el("datalist", { id: "areas" }); areasList().forEach(a => dl.append(el("option", { value: a })));
  const fArea = el("input", { id: "f-area", className: "in", value: n.area }); fArea.setAttribute("list", "areas");
  const fNotes = el("textarea", { id: "f-notes", className: "notes-in", value: n.notes, placeholder: "Escreva detalhes, contexto, próximos passos" }); fNotes.setAttribute("aria-label", "Notas");
  const saved = el("span", { className: "saved", textContent: "Salvo" });
  const commit = () => {
    clearTimeout(saveTimer); saved.textContent = "Salvando…";
    saveTimer = setTimeout(async () => {
      const patch = { title: title.value.trim() || "Sem título", type: fType.value, status: fStatus.value, area: fArea.value.trim() || "Inbox", notes: fNotes.value };
      await save(n.id, patch);
      paintCrumb(patch);
      saved.textContent = "Salvo"; counts();
    }, 600);
  };
  [title, fType.el, fStatus.el, fArea, fNotes].forEach(f => f.addEventListener("input", commit));
  [title, fNotes].forEach(f => f.addEventListener("input", () => fit(f)));
  const del = el("button", { className: "ghost danger", textContent: "Apagar", type: "button" });
  del.onclick = async () => {
    if (!del.dataset.armed) { del.dataset.armed = "1"; del.textContent = "Clique de novo para apagar"; setTimeout(() => { if (del.isConnected) { del.textContent = "Apagar"; delete del.dataset.armed; } }, 3000); return; }
    await api("nodes/" + n.id, { method: "DELETE" }).catch(() => toast("Não consegui apagar."));
    selected = null; sheet(false); resetView(); await load();
  };
  const askBtn = el("button", { className: "ghost", textContent: "Perguntar ao Claude", type: "button" });
  askBtn.onclick = () => { showTab("claude"); sheet(true); const a = $("#ask"); a.value = `Sobre "${n.title}" (id ${n.id}): `; a.focus(); };
  const close = el("button", { className: "ghost", textContent: "Fechar", type: "button" });
  close.onclick = () => pick(null);
  const areaLabel = el("label", { textContent: "Área" }); areaLabel.htmlFor = "f-area";
  ed.append(el("div", {}, [crumb]), title, fNotes,
    el("div", { className: "props" }, [el("span", { textContent: "Tipo" }), fType.el, el("span", { textContent: "Status" }), fStatus.el, areaLabel, fArea]), dl,
    el("div", { id: "links-box" }),
    el("div", { className: "foot" }, [askBtn, close, del, saved]), el("p", { className: "file", textContent: "cerebro/nos/" + n.id + ".md" }));
  pane.append(ed); fit(title); fit(fNotes); refreshLinks(n);
  document.fonts?.ready.then(() => { if (title.isConnected) { fit(title); fit(fNotes); } });
}
function refreshLinks(n) {
  const box = $("#links-box"); if (!box) return;
  const linked = n.links.map(id => nodes.get(id)).filter(Boolean);
  const list = el("ul", { className: "list" }, linked.map(o => {
    const x = el("button", { className: "x", type: "button", textContent: "×", title: "Desconectar", onclick: () => link(n.id, o.id, false) }); x.setAttribute("aria-label", "Desconectar " + o.title);
    return el("li", {}, [row(glyph(o), o.title, "", () => openNode(o.id)), x]);
  }));
  const add = el("select", { id: "f-link", className: "in" }); add.setAttribute("aria-label", "Conectar a outro nó");
  add.append(el("option", { value: "", textContent: linked.length ? "Conectar a outro nó" : "Conectar a um nó" }));
  [...nodes.values()].filter(o => o.id !== n.id && !n.links.includes(o.id)).sort((a, b) => a.title.localeCompare(b.title)).forEach(o => add.append(el("option", { value: o.id, textContent: o.title + " (" + TYPES[o.type].one.toLowerCase() + ")" })));
  add.onchange = () => add.value && link(n.id, add.value, true);
  box.replaceChildren(el("h3", { className: "sub", textContent: linked.length ? plural(linked.length, "conexão", "conexões") : "Sem conexões ainda" }), list, add);
}
/* sem nada aberto: o panorama (áreas e últimas mexidas), ou o resultado da busca */
function renderHome(pane) {
  const all = found();
  if (filtering()) {
    const kind = typeFilter ? TYPES[typeFilter] : { one: "Nó", label: "nós" };
    pane.append(el("h2", { className: "big", textContent: query ? `“${query}”` : kind.label }),
      el("p", { className: "muted", textContent: all.length ? plural(all.length, kind.one.toLowerCase(), kind.label.toLowerCase()) + (all.length === 1 ? (typeFilter === "ideia" ? " encontrada" : " encontrado") : (typeFilter === "ideia" ? " encontradas" : " encontrados")) : "Nada encontrado. Tente outra palavra ou tire o filtro." }));
    if (all.length) pane.append(el("div", { style: "margin-top:16px" }, [nodeList(all)]));
    return;
  }
  const areas = areasList().map(a => [a, all.filter(n => n.area === a).length]).sort((a, b) => b[1] - a[1]);
  if (!all.length) return pane.append(el("h2", { className: "big", textContent: "Sua rede começa aqui" }), el("p", { className: "muted", textContent: "Escreva uma ideia no campo embaixo do mapa. Cada área que você criar acende uma parte do cérebro." }));
  pane.append(el("h2", { className: "big", textContent: `${plural(all.length, "nó", "nós")} em ${plural(areas.length, "área", "áreas")}` }),
    el("p", { className: "muted", textContent: "Cada área acende uma parte do cérebro. Quanto mais nós, maior a parte acesa." }),
    el("h3", { className: "sub", textContent: "Áreas" }),
    el("ul", { className: "list" }, areas.map(([a, c]) => el("li", {}, [row(el("i", { className: "swatch", style: "--c:" + areaColor(a) }), a, String(c), () => pick("area:" + a))]))),
    el("h3", { className: "sub", textContent: "Mexidos por último" }), nodeList(all.slice(0, 8), m => ago(m.updated)));
}
function renderArea(pane, a) {
  const list = [...nodes.values()].filter(n => n.area === a);
  const add = el("button", { className: "btn quiet", type: "button", textContent: "Nova ideia nesta área" });
  add.onclick = () => createAndOpen({ title: "Nova ideia", type: "ideia", area: a });
  const tally = TYPE_ORDER.map(t => [list.filter(n => n.type === t).length, t]).filter(([c]) => c).map(([c, t]) => plural(c, TYPES[t].one.toLowerCase(), TYPES[t].label.toLowerCase()));
  pane.append(el("p", { className: "crumb", style: "--c:" + areaColor(a) }, [el("i", { className: "swatch" }), "Área"]), el("h2", { className: "big", textContent: a }),
    el("p", { className: "muted", style: "margin-bottom:16px", textContent: tally.join(", ") || "Nenhum nó nesta área" }),
    nodeList(list.sort((x, y) => TYPE_ORDER.indexOf(x.type) - TYPE_ORDER.indexOf(y.type)), m => STATUS[m.status]), el("div", { style: "margin-top:20px" }, [add]));
}
let coreSeq = 0;
async function renderCore(pane) {
  const seq = ++coreSeq;
  const { text, path } = await api("claude-md").catch(() => ({ text: "", path: "" }));
  const fresh = await api("status").catch(() => null);
  if (fresh) status = fresh;
  const bk = status.backup || {};
  if (seq !== coreSeq || !coreOpen) return;
  pane.replaceChildren();
  const mcpPath = path.replace(/[\\/]cerebro[\\/]CLAUDE\.md$/, "").replace(/\\/g, "/") + "/mcp.js";
  const dirPath = path.replace(/[\\/]CLAUDE\.md$/, "");
  const step = (color, h, body) => el("div", { className: "step" }, [el("h3", {}, [el("i", { style: "background:" + color }), h]), ...body]);
  pane.append(el("p", { className: "crumb", style: "--c:" + EMBER, textContent: "CLAUDE.md" }), el("h2", { className: "big", textContent: "Como o Claude lê seu cérebro" }),
    el("p", { className: "muted", textContent: "Cada nó é um arquivo Markdown. O índice CLAUDE.md é refeito a cada mudança. São três caminhos, e qualquer edição feita pelo Claude aparece aqui no mapa na hora." }),
    el("div", { className: "steps" }, [
      step(status.apiKey ? "#3cc9a7" : "#9890ac", "Chat nesta página", [el("p", { className: "muted", textContent: status.apiKey ? `Ativo com ${status.model}. Use a aba Claude.` : "Desligado. Coloque sua chave da API no arquivo .env e reinicie o servidor:" }), status.apiKey ? null : el("pre", { className: "code", textContent: "ANTHROPIC_API_KEY=sk-ant-..." })]),
      step("#9b7bff", "Claude Desktop e Claude Code (MCP)", [el("p", { className: "muted", textContent: "Num segundo terminal, dentro da pasta do Córtex, rode uma vez e depois reinicie o Claude Desktop:" }), el("pre", { className: "code", textContent: "npm run setup-claude" }), el("p", { className: "muted", style: "margin-top:10px", textContent: "Servidor usado: " + mcpPath })]),
      step(bk.enabled ? (bk.error ? "#ff7a86" : "#3cc9a7") : "#9890ac", "Backup no Git", bk.enabled
        ? [el("p", { className: "muted", textContent: (bk.remote ? "Ativo, enviando para " + bk.remote + "." : "Ativo só no computador. Para mandar ao GitHub, rode npm run backup -- <url do repositório>.") + (bk.lastCommit ? " Último commit: " + new Date(bk.lastCommit).toLocaleString("pt-BR") + "." : "") }), bk.error ? el("p", { className: "err", textContent: "Último erro: " + bk.error }) : null]
        : [el("p", { className: "muted", textContent: "Desligado. Crie um repositório privado vazio no GitHub e rode:" }), el("pre", { className: "code", textContent: "npm run backup -- https://github.com/SEU_USUARIO/cortex-cerebro.git" })]),
      step("#ffc04d", "Abrir a pasta direto", [el("p", { className: "muted", textContent: "Abra esta pasta no Claude Code e ele lê o CLAUDE.md sozinho:" }), el("pre", { className: "code", textContent: dirPath })]),
      step(EMBER, "CLAUDE.md agora", [el("pre", { className: "code preview", textContent: text })])
    ]));
}
async function createAndOpen(d) {
  const n = await api("nodes", { method: "POST", body: d }).catch(() => null);
  if (!n) return toast("Não consegui criar. O servidor está rodando?");
  nodes.set(n.id, n); selected = n.id; selectedArea = null; coreOpen = false; counts(); showTab("node"); renderPanel(true); sheet(true);
  setTimeout(() => { const t = $("#f-title"); if (t && d.title === "Nova ideia") { t.focus(); t.select(); } }, 30);
}
$("#new-node").onclick = () => createAndOpen({ title: "Nova ideia", type: "ideia", area: selectedArea || "Inbox" });

/* ---------- captura ---------- */
$("#capture").addEventListener("submit", async e => {
  e.preventDefault();
  const inp = $("#cap-text"), text = inp.value.trim(); if (!text) return;
  inp.value = "";
  if (!status.apiKey || !$("#cap-claude").checked) return createAndOpen({ title: text.slice(0, 80), notes: text.length > 80 ? text : "", type: "ideia", area: "Inbox" });
  const btn = $("#cap-send"); btn.disabled = true; btn.textContent = "Organizando…";
  try { const n = await api("organize", { method: "POST", body: { text } }); nodes.set(n.id, n); selected = n.id; counts(); showTab("node"); renderPanel(true); sheet(true); toast("Guardado em " + n.area); }
  catch { await createAndOpen({ title: text.slice(0, 80), notes: text, type: "ideia", area: "Inbox" }); toast("O Claude não respondeu; salvei na Inbox."); }
  finally { btn.disabled = false; btn.textContent = "Guardar"; }
});

/* ---------- chat ---------- */
let turns = [], busy = false;
const msgs = $("#msgs");
function md(s) {
  const esc = s.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const inline = x => x.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
  let out = "", list = false;
  esc.split("\n").forEach(line => {
    const li = line.match(/^\s*[-*•]\s+(.*)/) || line.match(/^\s*\d+[.)]\s+(.*)/);
    if (li) { out += (list ? "" : "<ul>") + "<li>" + inline(li[1]) + "</li>"; list = true; return; }
    if (list) { out += "</ul>"; list = false; }
    const h = line.match(/^#{1,4}\s+(.*)/);
    if (h) { out += '<span class="h">' + inline(h[1]) + "</span>"; return; }
    if (line.trim()) out += "<p>" + inline(line) + "</p>";
  });
  return out + (list ? "</ul>" : "");
}
function addMsg(kind, text) { const m = el("div", { className: "msg " + kind }); if (kind === "ai") m.innerHTML = md(text); else m.textContent = text; msgs.append(m); msgs.scrollTop = msgs.scrollHeight; return m; }
function intro() {
  msgs.replaceChildren();
  addMsg("ai", status.apiKey
    ? "**Claude conectado ao seu Córtex.** Eu leio a rede inteira e posso criar, editar e conectar ideias, planos e projetos."
    : "**O chat está desligado.** Coloque `ANTHROPIC_API_KEY=...` no arquivo `.env` da pasta do Córtex e reinicie com `npm start`. Sem chave, você ainda pode usar o Claude Desktop ou o Claude Code pelo MCP (clique no núcleo CLAUDE.md do mapa).");
  if (!status.apiKey) return;
  const box = el("div", { className: "suggest" });
  ["Quais ideias combinam entre si e eu ainda não conectei?", "Monte um plano semana a semana para o projeto mais importante, com entregas concretas.", "O que está parado e qual o próximo passo de cada coisa?", "Organize as ideias soltas da Inbox nas áreas certas."]
    .forEach(q => { const b = el("button", { type: "button", textContent: q }); b.onclick = () => { $("#ask").value = q; send(); }; box.append(b); });
  msgs.append(box);
}
async function send() {
  const box = $("#ask"), text = box.value.trim(); if (!text || busy) return;
  box.value = ""; autosize(); $(".suggest")?.remove();
  addMsg("user", text); turns.push({ role: "user", content: text });
  const bubble = addMsg("think", "Pensando…"); busy = true; $("#ask-send").disabled = true;
  try {
    const r = await api("chat", { method: "POST", body: { messages: turns } });
    r.actions.forEach(a => { const c = el("div", { className: "act", textContent: a }); msgs.insertBefore(c, bubble); });
    bubble.className = "msg ai"; bubble.innerHTML = md(r.text);
    turns.push({ role: "assistant", content: r.text });
  } catch (e) {
    bubble.remove(); turns.pop();
    addMsg("err", e.code === "no_key" ? "Sem chave da API. Veja as instruções no núcleo CLAUDE.md do mapa." : e.status === 401 ? "A chave da API foi recusada. Confira o .env." : e.status === 429 ? "Limite de uso da API atingido. Espere um pouco." : "Falhou: " + e.message);
  } finally { busy = false; $("#ask-send").disabled = false; msgs.scrollTop = msgs.scrollHeight; }
}
$("#composer").addEventListener("submit", e => { e.preventDefault(); send(); });
const ask = $("#ask");
function autosize() { ask.style.height = "auto"; ask.style.height = Math.min(ask.scrollHeight, 160) + "px"; }
ask.addEventListener("input", autosize);
ask.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });

/* o aviso sobe ao entrar (@starting-style no CSS) e sai descendo pelo mesmo
   caminho; a saída é mais curta que a entrada */
let toastT, toastOutT;
function toast(s) {
  const t = $("#toast"); clearTimeout(toastT); clearTimeout(toastOutT);
  t.textContent = s; t.classList.remove("out"); t.hidden = false;
  toastT = setTimeout(() => { t.classList.add("out"); toastOutT = setTimeout(() => { t.hidden = true; t.classList.remove("out"); }, reduce ? 0 : 160); }, 3200);
}

/* ---------- início ---------- */
(async () => {
  status = await api("status").catch(() => ({ apiKey: false }));
  const c = $("#conn"); c.textContent = status.apiKey ? "Claude conectado" : "Chat desligado"; c.classList.toggle("on", !!status.apiKey);
  if (!status.apiKey) { $("#cap-claude").checked = false; $("#cap-toggle-wrap").hidden = true; }
  intro();
  await load().catch(() => toast("Servidor offline. Rode npm start."));
})();
