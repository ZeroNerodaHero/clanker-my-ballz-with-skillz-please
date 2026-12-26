#!/usr/bin/env node
// /launch-ui-evo — one local server for every topic, plus the CLI the T3 chat drives it with.
// No dependencies. The server is the only writer of the data folder; the CLI talks to it over HTTP.
//
//   node evo.mjs start                      start the server if it is not up, print the URL
//   node evo.mjs serve                      run the server in the foreground
//   node evo.mjs new --title T (--brief S | --brief-file F) [--count 16] [--models opus,sonnet,fable] [--effort high]
//   node evo.mjs open [topic]               open the page in Google Chrome
//   node evo.mjs wait [--topic T]            block until the page sends something (for T only); print it as JSON and exit
//   node evo.mjs round <topic> [--parents a,b] [--count n] [--blend m] [--note S] [--directions F] [--queue id]
//   node evo.mjs done <topic> <id> --title T --summary S [--size 480x640]
//   node evo.mjs fail <topic> <id> --error S
//   node evo.mjs rerun <topic> <id>         put a failed or timed-out card back to working (same brief)
//   node evo.mjs stop                       shut the server down
//   node evo.mjs brief <topic> --brief-file F  replace the topic's brief (next round's agents read it)
//   node evo.mjs delete <topic>             move a topic to the trash folder (nothing is destroyed)
//   node evo.mjs say <topic> <text…>        a chat message from the agent, shown on the page
//   node evo.mjs status <topic> <text…>     the one-line "what the agent is doing" under the chat
//   node evo.mjs handled <queue id>         mark a page message as dealt with
//   node evo.mjs show <topic>               the tree as text
//   node evo.mjs shot <topic> <id> <out.png> [--size WxH]
//   node evo.mjs sheet <topic> [--round n] [--cols 4]  one labeled PNG of a round, for the T3 reply
//   node evo.mjs ship <topic> <id>          write the ship pack (HTML, shot, lineage, notes) and print its folder

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.UI_EVO_PORT || 4646);
const HOME = process.env.UI_EVO_HOME || '/Users/billy/Documents/axiom/ui-evo';
const KIT = process.env.UI_EVO_KIT || '/Users/billy/Documents/axiom/ui-manager/mockups';
const AX = process.env.UI_EVO_AX_ROOT || '/Users/billy/Documents/axiom';
// Only these parts of AX are served (the kit's fonts and icons point into them).
const AX_ALLOW = ['Axiom-Frontend/public/', 'Axiom-Frontend/src/app/remixicon/'];
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHEET = process.env.UI_EVO_SHEET || '/Users/billy/Documents/axiom/ui-manager/tools/sheet.py';
const BASE = `http://127.0.0.1:${PORT}`;
const DEFAULTS = { count: 16, models: ['opus', 'sonnet', 'fable'], effort: 'high', timeoutMin: 8 };

// ---------- data ----------

const topicsDir = path.join(HOME, 'topics');
const queueFile = path.join(HOME, 'queue.json');
const now = () => new Date().toISOString();
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 2)); fs.renameSync(f + '.tmp', f); };
const topicFile = (slug) => path.join(topicsDir, slug, 'topic.json');
const variantDir = (slug, id) => path.join(topicsDir, slug, 'v', id);
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'topic';

function loadTopic(slug) {
  const t = readJson(topicFile(slug), null);
  if (!t) return null;
  // A variant past its time is marked once, so a slow agent never holds a round open.
  const limit = (t.settings.timeoutMin || DEFAULTS.timeoutMin) * 60e3;
  let changed = false;
  for (const v of Object.values(t.variants)) {
    if (v.status === 'running' && Date.now() - Date.parse(v.startedAt) > limit) { v.status = 'timeout'; changed = true; }
  }
  if (changed) writeJson(topicFile(slug), t);
  return t;
}
const saveTopic = (t) => { t.updatedAt = now(); writeJson(topicFile(t.slug), t); emit(t.slug); };
// Each topic in the list carries its latest round's progress (done/total) and whether Billy marked it done.
const listTopics = () => (fs.existsSync(topicsDir) ? fs.readdirSync(topicsDir) : [])
  .map(loadTopic).filter(Boolean)
  .map((t) => { const last = t.rounds[t.rounds.length - 1]; const lv = last ? last.ids.map((id) => t.variants[id]) : [];
    return { slug: t.slug, title: t.title, rounds: t.rounds.length, variants: Object.keys(t.variants).length,
      running: Object.values(t.variants).filter((v) => v.status === 'running').length, updatedAt: t.updatedAt,
      done: !!t.done, last: last ? { n: last.n, total: lv.length, finished: lv.filter((v) => v.status !== 'running').length } : null }; })
  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

function newTopic({ title, brief, count, models, effort }) {
  let slug = `${now().slice(0, 10)}-${slugify(title)}`;
  for (let i = 2; fs.existsSync(topicFile(slug)); i++) slug = `${now().slice(0, 10)}-${slugify(title)}-${i}`;
  const t = { slug, title, brief: brief || '', createdAt: now(), updatedAt: now(),
    settings: { ...DEFAULTS, ...(count ? { count: +count } : {}), ...(models ? { models } : {}), ...(effort ? { effort } : {}) },
    rounds: [], variants: {}, chat: [], status: '' };
  fs.mkdirSync(path.join(topicsDir, slug, 'v'), { recursive: true });
  saveTopic(t);
  return t;
}

// Labels follow Billy's own rounds: 1…16, then 13 → 13a…13h, then 13g → 13g1…, alternating letters and numbers.
// A blend child (several parents) is r<round>-<n>.
const letters = (n) => { let s = ''; n += 1; while (n > 0) { n -= 1; s = String.fromCharCode(97 + (n % 26)) + s; n = Math.floor(n / 26); } return s; };
const endsWithLetter = (id) => /[a-z]$/.test(id);
function childLabel(t, parentId) {
  const p = t.variants[parentId];
  const k = p.children = (p.children || 0) + 1;
  return endsWithLetter(parentId) ? `${parentId}${k}` : `${parentId}${letters(k - 1)}`;
}

// A round can mix both kinds of child: `count - blend` single-parent children (round-robin over the picks) and
// `blend` mixed children that each inherit from every pick. mode 'blend' = all mixed (kept for old callers).
function mixLabel(t, parents, n, i) {
  if (parents.length > 3 || parents.some((p) => p.includes('×'))) return `r${n}-${i + 1}`; // keep labels short
  const key = parents.join('×'); t.mixed = t.mixed || {}; const k = (t.mixed[key] = (t.mixed[key] || 0) + 1);
  return `${key}-${letters(k - 1)}`; // 1×13-a: a child of both 1 and 13
}
function createRound(t, { parents = [], mode = 'split', count, blend, note = '', directions = [], queue }) {
  parents = parents.filter((p) => t.variants[p]);
  count = Number(count || t.settings.count);
  const mixed = parents.length > 1 ? (mode === 'blend' ? count : Math.max(0, Math.min(count, Number(blend) || 0))) : 0;
  const n = t.rounds.length + 1;
  const round = { n, createdAt: now(), parents, mode: !parents.length ? 'seed' : mixed === count ? 'blend' : mixed ? 'mixed' : 'split',
    singles: count - mixed, mixed, note, count, ids: [] };
  const models = t.settings.models.length ? t.settings.models : DEFAULTS.models;
  const sharedArt = topicArt(t.slug);
  for (let i = 0; i < count; i++) {
    let id, ps;
    if (!parents.length) { id = String(Object.keys(t.variants).length + 1); ps = []; }
    else if (i >= count - mixed) { id = mixLabel(t, parents, n, i); ps = parents; }
    else { const p = parents[i % parents.length]; id = childLabel(t, p); ps = [p]; }
    const model = models[i % models.length];
    const v = { id, round: n, parents: ps, model, effort: (t.settings.efforts || {})[model] || t.settings.effort,
      direction: directions[i] || '', status: 'running', startedAt: now(), title: '', summary: '', size: null, liked: false, note: '' };
    t.variants[id] = v;
    round.ids.push(id);
    fs.mkdirSync(variantDir(t.slug, id), { recursive: true });
    if (sharedArt) linkArt(variantDir(t.slug, id));
    fs.writeFileSync(path.join(variantDir(t.slug, id), 'BRIEF.md'), variantBrief(t, v, round));
  }
  t.rounds.push(round);
  if (queue) markQueue(queue, 'handled');
  saveTopic(t);
  return round.ids.map((id) => ({ id, model: t.variants[id].model, effort: t.variants[id].effort,
    brief: path.join(variantDir(t.slug, id), 'BRIEF.md') }));
}

// One art folder per topic (topics/<slug>/art/). Each design folder gets `art` as a link to it, so designs keep
// writing `art/<file>` and nothing is copied 60 times.
const topicArt = (slug) => { const d = path.join(topicsDir, slug, 'art'); return fs.existsSync(d) && fs.statSync(d).isDirectory() ? d : null; };
function linkArt(dir) { const a = path.join(dir, 'art'); try { fs.lstatSync(a); return; } catch {} fs.symlinkSync('../../art', a); }

function lineage(t, id) {
  const out = []; const seen = new Set(); const stack = [id];
  while (stack.length) { const x = stack.pop(); if (seen.has(x) || !t.variants[x]) continue; seen.add(x); out.push(t.variants[x]); stack.push(...t.variants[x].parents); }
  return out;
}

const CLI = () => `${process.env.UI_EVO_PORT ? `UI_EVO_PORT=${PORT} ` : ''}${process.env.UI_EVO_HOME ? `UI_EVO_HOME=${HOME} ` : ''}node ${path.join(HERE, 'evo.mjs')}`;
function variantBrief(t, v, round) {
  const dir = variantDir(t.slug, v.id);
  const parentLines = v.parents.map((p) => {
    const pv = t.variants[p];
    return `- **${p}**${pv.title ? ` — ${pv.title}` : ''}: \`${path.join(variantDir(t.slug, p), 'index.html')}\`\n` +
      (pv.summary ? `  What it is: ${pv.summary}\n` : '') +
      (pv.note ? `  **Billy's note on it:** ${pv.note}\n` : '  Billy liked it (no note).\n');
  }).join('');
  const history = v.parents.length ? lineage(t, v.parents[0]).filter((x) => x.note && !v.parents.includes(x.id))
    .map((x) => `- ${x.id}: ${x.note}`).join('\n') : '';
  const killed = Object.values(t.variants).filter((x) => x.dead && x.title).map((x) => `- ${x.id} · ${x.title}${x.summary ? `: ${x.summary}` : ''}`).join('\n');
  const refs = fs.readdirSync(path.join(topicsDir, t.slug)).filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .map((f) => `- \`${path.join(topicsDir, t.slug, f)}\``).join('\n');
  return `# UI evo — variant ${v.id} (round ${round.n}, topic "${t.title}")

You are one of ${round.count} designers working at the same time. Each makes one design of the same thing.
Billy looks at all of them side by side, likes some, and the next round grows from what he liked.

## The ask
${t.brief || '(no brief written)'}
${refs ? `\n## Reference pictures (look at them with Read)\n${refs}\n` : ''}
${round.note ? `## What Billy said for this round\n${round.note}\n` : ''}
${v.parents.length ? `## You grow from ${v.parents.length > 1 ? 'these designs (combine what he liked in each)' : 'this design'}\nRead the parent HTML first. Keep what Billy liked; change what his note asks for.\n${parentLines}` : ''}
${killed ? `## Billy killed these designs — do not make anything like them\n${killed}\n` : ''}
${history ? `## Earlier notes on this family (still apply unless overruled)\n${history}\n` : ''}
${v.direction ? `## Your direction\n${v.direction}\n\nThe other designers have other directions. Stay on yours so the round has real variety.\n` : `## Variety\nYou are number ${round.ids.length} of ${round.count}. Make yours clearly different from the obvious take${v.parents.length ? ' while keeping what he liked' : ''}.\n`}
## What to make
A **working** slice of just the thing being designed — not a picture, and not the whole app. If the ask is a
search bar, build the search bar and whatever sits right around it so it reads in place; it must really filter,
open, close, hover and select with fake data. Leave out everything Billy will not look at (settings code,
networking, real APIs).

- Write **one file**: \`${path.join(dir, 'index.html')}\`. Plain HTML + CSS + vanilla JS inline. No build step,
  no network calls, no external scripts.
- **The Axiom look** is ready to use (same colours, fonts, icons as the app):
  \`<link rel="stylesheet" href="/kit/kit.css">\` and \`<script src="/kit/kit.js"></script>\` (fake wallets in
  \`window.MOCK\`). Read \`${KIT}/kit.css\` for its tokens and classes (\`.panel .seg .pill .menu …\`). Remix icons
  work as \`<i class="ri-search-line"></i>\`. Dark background \`#06070b\`.
${topicArt(t.slug) ? `- **Pictures** for this topic are in \`${path.join(dir, 'art')}/\` (a link to the topic's one shared art folder). Use them as
  \`art/<file>\`; never copy, resize or add files there.
` : ''}- Lay it out for a fixed frame, ${'`'}W×H${'`'} px (pick it — e.g. 440×640 for a card, 1280×800 for a page). The page shows
  it scaled down in a card and full size when clicked.
- Fake data should look real (token tickers, SOL amounts, wallet names), never lorem ipsum.
- **Load showing the interesting state** (the menu open, the hover, the filled form) so the card's thumbnail shows
  the idea; Billy can still click through every state in the full view.
- kit.css already styles \`.row .search .face .coin .field .menu .ghost .dim\` and more (\`.ghost\` and \`.dim\` are absolute overlays): prefix your own classes (e.g. \`x-\`)
  so they do not collide.

## Be fast
Aim to finish in **${Math.max(4, Math.round((t.settings.timeoutMin || 8) * 0.55))} minutes**; at ${t.settings.timeoutMin || 8} minutes the page drops you. One look at your own render is enough:
\`${CLI()} shot ${t.slug} ${v.id} /tmp/evo-${t.slug}-${v.id}.png --size WxH\` then Read the PNG.
Fix only what is broken.

## When done (required, and your last step — this is what puts your card on the page)
The page loads your file when \`done\` runs. If you change the file afterwards, run \`done\` again.
\`\`\`
${CLI()} done ${t.slug} ${v.id} --size WxH --title "<3-5 words>" --summary "<one sentence: what is different about yours>"
\`\`\`
If you cannot finish: \`${CLI()} fail ${t.slug} ${v.id} --error "<why>"\`.
Reply with one line: the title and summary.
`.replace(/\n{3,}/g, '\n\n');
}

function queueAll() { return readJson(queueFile, []); }
function pushQueue(item) { const q = queueAll(); const it = { id: `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, at: now(), status: 'new', ...item }; q.push(it); writeJson(queueFile, q.slice(-500)); wakeWaiters(); return it; }
function markQueue(id, status) { const q = queueAll(); const it = q.find((x) => x.id === id); if (it) { it.status = status; it[`${status}At`] = now(); writeJson(queueFile, q); } return it; }

// ---------- server ----------

const clients = new Set();
function emit(slug) { for (const res of clients) res.write(`data: ${JSON.stringify({ topic: slug })}\n\n`); }
let agentSeen = 0; let waiters = [];
function wakeWaiters() { for (const f of [...waiters]) f(); } // each waiter removes itself once it answers
// A waiter with a topic only takes that topic's messages, so two chats can work two topics on one server.
function takeNext(topic) { const q = queueAll(); const it = q.find((x) => x.status === 'new' && (!topic || x.topic === topic)); if (!it) return null; it.status = 'taken'; it.takenAt = now(); writeJson(queueFile, q); emit(it.topic); return it; }

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.webp': 'image/webp', '.gif': 'image/gif' };
function sendFile(res, file, transform, cache = 'no-store') {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, { 'content-type': type, 'cache-control': cache });
  if (transform) return res.end(transform(fs.readFileSync(file, 'utf8')));
  fs.createReadStream(file).pipe(res);
}
const within = (root, rel) => { const f = path.resolve(root, '.' + path.sep + rel); return f.startsWith(path.resolve(root) + path.sep) ? f : null; };
const json = (res, code, v) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
const encPath = (s) => s.split('/').map(encodeURIComponent).join('/');

// ---------- still pictures ----------
// The page's canvas and picks list show a still picture of each design (topics/<slug>/thumbs/<id>.jpg), made once
// when the design is marked done, or on first ask for older ones. Only an opened or briefly hovered design runs live.
const THUMB_BOX = [556, 336]; // 2× the card preview (278×168): sharp on a Retina screen up to 100% canvas zoom
const FRAME_CSS = `*{scrollbar-width:thin;scrollbar-color:#323542 transparent}::-webkit-scrollbar{width:4px;height:4px}::-webkit-scrollbar-track{background:transparent}::-webkit-scrollbar-thumb{background:#323542;border-radius:2px}::-webkit-scrollbar-button{display:none}`;
const thumbFile = (slug, id) => within(topicsDir, `${slug}/thumbs/${id}.jpg`);
const sizeWH = (v) => { const [w, h] = String(v.size || '1280x800').split('x').map(Number); return [w || 1280, h || 800]; };
let livePort = PORT;
const thumbJobs = new Map(); const thumbQueue = []; let thumbBusy = false;
function thumbFresh(slug, id) { try { return fs.statSync(thumbFile(slug, id)).mtimeMs >= fs.statSync(path.join(variantDir(slug, id), 'index.html')).mtimeMs; } catch { return false; } }
function queueThumb(slug, id) {
  const k = `${slug}\n${id}`; if (thumbJobs.has(k)) return thumbJobs.get(k);
  const p = new Promise((ok) => thumbQueue.push({ slug, id, ok })).finally(() => thumbJobs.delete(k));
  thumbJobs.set(k, p); pumpThumbs(); return p;
}
async function pumpThumbs() { // one Chrome at a time
  if (thumbBusy) return; thumbBusy = true;
  while (thumbQueue.length) { const j = thumbQueue.shift(); let ok = false; try { ok = await makeThumb(j.slug, j.id); } catch (e) { console.error('thumb', j.slug, j.id, e.message); } j.ok(ok); }
  thumbBusy = false;
}
const run = (cmd, args, ms = 60e3) => new Promise((ok) => { const c = spawn(cmd, args, { stdio: 'ignore' }); const t = setTimeout(() => c.kill('SIGKILL'), ms);
  c.on('exit', (code) => { clearTimeout(t); ok(code === 0); }); c.on('error', () => { clearTimeout(t); ok(false); }); });
async function makeThumb(slug, id) {
  const t = loadTopic(slug); const v = t && t.variants[id]; const out = thumbFile(slug, id);
  if (!v || v.status !== 'done' || !out || !fs.existsSync(path.join(variantDir(slug, id), 'index.html'))) return false;
  const [w, h] = sizeWH(v);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'evo-thumb-'));
  try {
    // A wrapper page holds the design in an iframe of exactly its size (as on the canvas); Chrome's window is bigger
    // (its smallest window is wider than a phone), and the shot is cut back to the design. The iframe sits at 1,1
    // because sips reads an offset of 0 0 as "centre the crop".
    const raw = path.join(tmp, 'raw.png'), crop = path.join(tmp, 'crop.png');
    await run(CHROME, ['--headless=new', '--mute-audio', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', `--user-data-dir=${path.join(tmp, 'p')}`,
      `--window-size=${Math.max(w, 800) + 16},${h + 200}`, '--virtual-time-budget=3000', `--screenshot=${raw}`,
      `http://127.0.0.1:${livePort}/thumbwrap/${encodeURIComponent(slug)}/${encodeURIComponent(id)}`]);
    if (!fs.existsSync(raw)) return false;
    const sc = Math.min(1, THUMB_BOX[0] / w, THUMB_BOX[1] / h);
    if (!(await run('sips', ['-c', String(h), String(w), '--cropOffset', '1', '1', raw, '--out', crop]))) return false;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    if (!(await run('sips', ['-z', String(Math.max(1, Math.round(h * sc))), String(Math.max(1, Math.round(w * sc))), '-s', 'format', 'jpeg', '-s', 'formatOptions', '85', crop, '--out', out + '.tmp.jpg']))) return false;
    fs.renameSync(out + '.tmp.jpg', out); return true;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const body = (req) => new Promise((ok) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { ok({}); } }); });

async function handle(req, res) {
  const u = new URL(req.url, BASE); const p = decodeURIComponent(u.pathname); const m = req.method;
  let r;
  if (p === '/' ) return sendFile(res, path.join(HERE, 'app.html'));
  if ((r = p.match(/^\/thumb\/([^/]+)\/([^/]+)\.jpg$/))) {
    const f = thumbFile(r[1], r[2]); if (!f) return json(res, 400, {});
    if (thumbFresh(r[1], r[2])) return sendFile(res, f, undefined, 'max-age=31536000, immutable'); // the page asks with ?t=<doneAt>
    queueThumb(r[1], r[2]); res.writeHead(404, { 'cache-control': 'no-store' }); return res.end(); // not made yet: the page asks again
  }
  if ((r = p.match(/^\/thumbwrap\/([^/]+)\/([^/]+)$/))) {
    const t = loadTopic(r[1]); const v = t && t.variants[r[2]]; if (!v) return json(res, 404, {}); const [w, h] = sizeWH(v);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#06070b;overflow:hidden}iframe{position:absolute;left:1px;top:1px;border:0;width:${w}px;height:${h}px;background:#06070b}</style>
<iframe tabindex="-1" sandbox="allow-scripts allow-same-origin" src="/v/${encodeURIComponent(r[1])}/${encodeURIComponent(r[2])}/index.html"></iframe>
<script>document.querySelector('iframe').addEventListener('load', (e) => { try { const d = e.target.contentDocument, s = d.createElement('style'); s.textContent = ${JSON.stringify(FRAME_CSS)}; (d.head || d.documentElement).appendChild(s); } catch {} });</script>`);
  }
  // The topic's shared art, at one URL for every design so the browser loads and keeps each picture once.
  if ((r = p.match(/^\/art\/([^/]+)\/(.+)$/))) { const f = within(topicsDir, `${r[1]}/art/${r[2]}`); return f ? sendFile(res, f, undefined, 'max-age=31536000, immutable') : json(res, 400, {}); }
  if ((r = p.match(/^\/v\/([^/]+)\/([^/]+)\/art\/(.+)$/))) {
    const shared = within(topicsDir, `${r[1]}/art/${r[3]}`); let linked = false;
    try { linked = fs.lstatSync(path.join(variantDir(r[1], r[2]), 'art')).isSymbolicLink(); } catch {}
    if (linked && shared && fs.existsSync(shared)) { res.writeHead(302, { location: `/art/${encodeURIComponent(r[1])}/${encPath(r[3])}?m=${Math.floor(fs.statSync(shared).mtimeMs)}`, 'cache-control': 'no-store' }); return res.end(); }
  }
  if ((r = p.match(/^\/v\/([^/]+)\/([^/]+)\/(.*)$/))) { const f = within(variantDir(r[1], r[2]), r[3] || 'index.html'); return f ? sendFile(res, f) : json(res, 400, {}); }
  if ((r = p.match(/^\/ref\/([^/]+)\/((?:uploads\/)?[^/]+)$/))) { const f = within(path.join(topicsDir, r[1]), r[2]); return f ? sendFile(res, f) : json(res, 400, {}); }
  if (p.startsWith('/kit/')) {
    const f = within(KIT, p.slice(5)); if (!f) return json(res, 400, {});
    return sendFile(res, f, f.endsWith('.css') ? (s) => s.split(`file://${AX}/`).join('/ax/') : undefined);
  }
  if (p.startsWith('/ax/')) { const rel = p.slice(4); if (!AX_ALLOW.some((a) => rel.startsWith(a))) return json(res, 403, {}); const f = within(AX, rel); return f ? sendFile(res, f) : json(res, 400, {}); }
  if (p === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write('retry: 2000\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return;
  }
  if (p === '/api/state') return json(res, 200, { topics: listTopics(), agentSeen: agentSeen ? new Date(agentSeen).toISOString() : null,
    agentWaiting: waiters.length > 0, queue: queueAll().filter((q) => q.status !== 'handled').slice(-50) });
  if ((r = p.match(/^\/api\/topics\/([^/]+)\/upload$/)) && m === 'POST') {
    // A screenshot dropped or pasted into the page's chat box: saved under the topic, handed to the T3 chat by path.
    const t = loadTopic(r[1]); if (!t) return json(res, 404, {});
    const ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }[req.headers['content-type']] || '.png';
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 25e6) return json(res, 413, { error: 'too big' }); chunks.push(c); }
    const asRef = u.searchParams.get('ref') === '1'; const root = path.join(topicsDir, t.slug);
    let name = `${now().replace(/[:.]/g, '-')}${ext}`;
    if (asRef) { let k = 1; while (fs.readdirSync(root).some((f) => f.startsWith(`ref-${k}.`))) k++; name = `ref-${k}${ext}`; }
    const dir = asRef ? root : path.join(root, 'uploads'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), Buffer.concat(chunks));
    return json(res, 200, { path: path.join(dir, name), url: `/ref/${t.slug}/${asRef ? '' : 'uploads/'}${name}` });
  }
  if (p === '/api/topics' && m === 'POST') { const b = await body(req); if (!b.title) return json(res, 400, { error: 'title' }); const t = newTopic(b);
    if (b.fromPage) pushQueue({ topic: t.slug, kind: 'new-topic', text: b.brief || '' }); return json(res, 200, t); }
  if ((r = p.match(/^\/api\/topics\/([^/]+)$/))) {
    const t = loadTopic(r[1]); if (!t) return json(res, 404, {});
    if (m === 'GET') return json(res, 200, { ...t, queue: queueAll().filter((q) => q.topic === t.slug && q.status !== 'handled') });
    if (m === 'PATCH') { const b = await body(req); if (b.title) t.title = b.title; if (typeof b.brief === 'string') t.brief = b.brief;
      if (b.settings) t.settings = { ...t.settings, ...b.settings };
      if ('done' in b) { t.done = !!b.done; t.doneAt = b.done ? now() : null; }
      saveTopic(t); return json(res, 200, t); }
    if (m === 'DELETE') {
      // Never destroys anything: the folder moves to <home>/trash, and the topic's unhandled page messages are dropped.
      const trash = path.join(HOME, 'trash'); fs.mkdirSync(trash, { recursive: true });
      fs.renameSync(path.join(topicsDir, t.slug), path.join(trash, `${t.slug}--${now().replace(/[:.]/g, '-')}`));
      writeJson(queueFile, queueAll().filter((q) => q.topic !== t.slug || q.status === 'handled'));
      emit(t.slug); return json(res, 200, { deleted: t.slug, trash });
    }
  }
  if ((r = p.match(/^\/api\/topics\/([^/]+)\/rounds$/)) && m === 'POST') { const t = loadTopic(r[1]); if (!t) return json(res, 404, {}); return json(res, 200, createRound(t, await body(req))); }
  if ((r = p.match(/^\/api\/topics\/([^/]+)\/variants\/([^/]+)$/)) && m === 'POST') {
    const t = loadTopic(r[1]); const v = t && t.variants[r[2]]; if (!v) return json(res, 404, {});
    const b = await body(req);
    for (const k of ['title', 'summary', 'liked', 'note', 'error', 'size', 'dead']) if (k in b) v[k] = b[k];
    if (b.dead) v.liked = false; // a killed design is never a pick
    if (b.status) { v.status = b.status; if (b.status === 'done' || b.status === 'failed') v.doneAt = now(); if (b.status === 'running') { v.startedAt = now(); delete v.doneAt; v.error = ''; } }
    saveTopic(t); if (b.status === 'done') queueThumb(t.slug, v.id); // the still picture for the canvas
    return json(res, 200, v);
  }
  if ((r = p.match(/^\/api\/topics\/([^/]+)\/(inbox|say|status)$/)) && m === 'POST') {
    const t = loadTopic(r[1]); if (!t) return json(res, 404, {}); const b = await body(req);
    if (r[2] === 'status') { t.status = b.text || ''; saveTopic(t); return json(res, 200, {}); }
    if (r[2] === 'say') { t.chat.push({ from: 'agent', text: b.text, at: now() }); saveTopic(t); return json(res, 200, {}); }
    // From the page: the chat box, Evolve and Ship all land in the chat log and in the queue the T3 chat waits on.
    const kind = ['chat', 'evolve', 'ship', 'retry', 'new-topic'].includes(b.kind) ? b.kind : 'chat';
    const refs = (b.refs || []).filter((r) => (r.id && t.variants[r.id]) || (r.round && t.rounds[r.round - 1]) || (r.path && r.path.startsWith(path.join(topicsDir, t.slug) + path.sep)));
    const it = pushQueue({ topic: t.slug, kind, text: b.text || '', picks: b.picks || [], refs, count: b.count, mode: b.mode, blend: b.blend });
    t.chat.push({ from: 'billy', kind, text: b.text || '', picks: b.picks || [], refs, count: b.count, mode: b.mode, blend: b.blend, at: now(), queue: it.id });
    saveTopic(t); return json(res, 200, it);
  }
  if (p === '/api/next') {
    agentSeen = Date.now();
    const timeout = Math.min(Number(u.searchParams.get('timeout') || 50), 120) * 1000;
    const only = u.searchParams.get('topic') || '';
    let it = takeNext(only); if (it) return json(res, 200, it);
    const done = () => { it = takeNext(only); if (!it && !fired) return; clearTimeout(timer); waiters = waiters.filter((w) => w !== done); agentSeen = Date.now(); json(res, it ? 200 : 204, it || {}); };
    let fired = false;
    const timer = setTimeout(() => { fired = true; done(); }, timeout);
    waiters.push(done); emitAll(); req.on('close', () => { clearTimeout(timer); waiters = waiters.filter((w) => w !== done); emitAll(); });
    return;
  }
  if ((r = p.match(/^\/api\/queue\/([^/]+)$/)) && m === 'POST') { const b = await body(req); const it = markQueue(r[1], b.status || 'handled'); if (it) emit(it.topic); return json(res, it ? 200 : 404, it || {}); }
  if (p === '/api/shutdown' && m === 'POST') { json(res, 200, { bye: true }); setTimeout(() => process.exit(0), 100); return; }
  json(res, 404, { error: 'no route' });
}
function emitAll() { for (const res of clients) res.write(`data: ${JSON.stringify({ agent: true })}\n\n`); }

function serve() {
  fs.mkdirSync(topicsDir, { recursive: true });
  const srv = http.createServer((req, res) => handle(req, res).catch((e) => { try { json(res, 500, { error: String(e) }); } catch {} }));
  srv.listen(PORT, '127.0.0.1', () => { livePort = srv.address().port; console.log(`ui-evo on http://localhost:${livePort}  data ${HOME}`); });
  setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 20e3);
}

// ---------- CLI ----------

async function api(pathname, opts = {}) {
  const r = await fetch(BASE + pathname, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined, signal: opts.signal });
  if (r.status === 204) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${pathname}: ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const up = async () => { try { await api('/api/state'); return true; } catch { return false; } };
function flags(argv) { const f = { _: [] }; for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a.startsWith('--')) { const k = a.slice(2); const nx = argv[i + 1]; if (nx === undefined || nx.startsWith('--')) f[k] = true; else { f[k] = nx; i++; } } else f._.push(a); } return f; }

async function start(log = console.log) {
  if (await up()) return log(`ui-evo already up: http://localhost:${PORT}`);
  fs.mkdirSync(HOME, { recursive: true });
  const logFd = fs.openSync(path.join(HOME, 'server.log'), 'a');
  spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve'], { detached: true, stdio: ['ignore', logFd, logFd], env: process.env }).unref();
  for (let i = 0; i < 40; i++) { if (await up()) return log(`ui-evo started: http://localhost:${PORT}  (log ${path.join(HOME, 'server.log')})`); await new Promise((r) => setTimeout(r, 150)); }
  throw new Error(`server did not come up; see ${path.join(HOME, 'server.log')}`);
}

function shot(slug, id, out, size) {
  const t = loadTopic(slug); const v = t && t.variants[id]; if (!v) throw new Error(`no variant ${slug}/${id}`);
  const [w, h] = String(size || v.size || '1280x800').split('x').map(Number);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'evo-chrome-'));
  spawnSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2', `--user-data-dir=${profile}`,
    `--window-size=${w},${h}`, '--virtual-time-budget=2500', `--screenshot=${path.resolve(out)}`, `${BASE}/v/${slug}/${id}/index.html`], { stdio: 'ignore', timeout: 60e3 });
  fs.rmSync(profile, { recursive: true, force: true });
  if (!fs.existsSync(out)) throw new Error('screenshot failed');
  return path.resolve(out);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2); const f = flags(rest);
  const say = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
  switch (cmd) {
    case 'serve': return serve();
    case 'start': return start();
    case 'new': {
      await start(console.error);
      const brief = f['brief-file'] ? fs.readFileSync(f['brief-file'], 'utf8') : (f.brief || '');
      const t = await api('/api/topics', { body: { title: f.title || f._.join(' '), brief, count: f.count, models: f.models ? f.models.split(',') : undefined, effort: f.effort } });
      return say({ slug: t.slug, url: `http://localhost:${PORT}/#/t/${t.slug}`, folder: path.join(topicsDir, t.slug) });
    }
    case 'open': await start(console.error); spawnSync('open', ['-a', 'Google Chrome', `http://localhost:${PORT}/${f._[0] ? `#/t/${f._[0]}` : ''}`]); return say('opened');
    case 'wait': {
      await start(console.error);
      // Long-polls until the page sends something; each poll also tells the page a chat is listening.
      const only = f.topic ? `&topic=${encodeURIComponent(f.topic)}` : '';
      for (;;) { const it = await api(`/api/next?timeout=50${only}`).catch(() => null); if (it && it.id) { const t = await api(`/api/topics/${it.topic}`); return say({ ...it, topicTitle: t.title, killed: Object.values(t.variants).filter((v) => v.dead).map((v) => v.id), liked: Object.values(t.variants).filter((v) => v.liked).map((v) => ({ id: v.id, note: v.note, title: v.title })) }); } if (!it && !(await up())) await new Promise((r) => setTimeout(r, 1000)); }
    }
    case 'round': {
      const directions = f.directions ? JSON.parse(fs.readFileSync(f.directions, 'utf8')) : [];
      return say(await api(`/api/topics/${f._[0]}/rounds`, { body: { parents: f.parents ? String(f.parents).split(',').map((s) => s.trim()) : [], mode: f.mode, count: f.count, blend: f.blend, note: f.note === true ? '' : f.note, directions, queue: f.queue } }));
    }
    case 'done': return say(await api(`/api/topics/${f._[0]}/variants/${f._[1]}`, { body: { status: 'done', title: f.title || '', summary: f.summary || '', ...(f.size ? { size: f.size } : {}) } }) && 'card is on the page');
    case 'rerun': return say(await api(`/api/topics/${f._[0]}/variants/${f._[1]}`, { body: { status: 'running' } }) && `rerun ${f._[1]}: brief ${path.join(variantDir(f._[0], f._[1]), 'BRIEF.md')}`);
    case 'stop': {
      if (!(await api('/api/shutdown', { body: {} }).catch(() => null))) return say('was not running');
      for (let i = 0; i < 40 && (await up()); i++) await new Promise((r) => setTimeout(r, 100));
      return say('stopped');
    }
    case 'fail': return say(await api(`/api/topics/${f._[0]}/variants/${f._[1]}`, { body: { status: 'failed', error: f.error || '' } }) && 'marked failed');
    case 'brief': return say(await api(`/api/topics/${f._[0]}`, { method: 'PATCH', body: { brief: fs.readFileSync(f['brief-file'], 'utf8') } }) && 'brief updated');
    case 'delete': return say(await api(`/api/topics/${f._[0]}`, { method: 'DELETE' }) && `moved ${f._[0]} to ${path.join(HOME, 'trash')}`);
    case 'say': return say(await api(`/api/topics/${f._[0]}/say`, { body: { text: f._.slice(1).join(' ') } }) && 'said');
    case 'status': return say(await api(`/api/topics/${f._[0]}/status`, { body: { text: f._.slice(1).join(' ') } }) && 'ok');
    case 'handled': return say(await api(`/api/queue/${f._[0]}`, { body: { status: 'handled' } }) && 'handled');
    case 'show': {
      const t = await api(`/api/topics/${f._[0]}`);
      const lines = [`${t.title}  (${t.slug})  settings ${JSON.stringify(t.settings)}`];
      for (const r of t.rounds) { lines.push(`round ${r.n} ${r.mode}${r.mixed ? ` (${r.singles} single, ${r.mixed} mixed)` : ''}${r.parents.length ? ` from ${r.parents.join(', ')}` : ''}${r.note ? ` — "${r.note}"` : ''}`);
        for (const id of r.ids) { const v = t.variants[id]; lines.push(`  ${v.dead ? '✕' : v.liked ? '♥' : ' '} ${id.padEnd(8)} ${v.status.padEnd(8)} ${v.model.padEnd(6)} ${v.title}${v.note ? `  ← "${v.note}"` : ''}`); } }
      if (t.queue.length) lines.push(`unhandled page messages: ${t.queue.map((q) => `${q.id} ${q.kind} ${q.status}`).join(', ')}`);
      return say(lines.join('\n'));
    }
    case 'shot': return say(shot(f._[0], f._[1], f._[2], f.size));
    case 'sheet': {
      // One PNG of a round (default: the newest) for the T3 reply: every done card as a labeled tile.
      const t = loadTopic(f._[0]); if (!t) throw new Error('no such topic');
      const r = f.round ? t.rounds.find((x) => x.n === +f.round) : t.rounds[t.rounds.length - 1]; if (!r) throw new Error('no rounds yet');
      const dir = path.join(topicsDir, t.slug, 'sheets', `r${r.n}`); fs.mkdirSync(dir, { recursive: true });
      const takes = [];
      for (const id of r.ids) { const v = t.variants[id]; if (v.status !== 'done' || v.dead) continue;
        takes.push({ label: `${id} · ${v.title || ''}`, note: v.model, images: [shot(t.slug, id, path.join(dir, `${id}.png`))] }); }
      // Tiles take the designs' own shape (a 1512×900 page gets a landscape tile, a 440×640 card a tall one).
      const sizes = takes.map((x) => String(t.variants[x.label.split(' · ')[0]].size || '1280x800').split('x').map(Number));
      const fitHeight = Math.min(640, Math.max(...sizes.map(([w, h]) => Math.round((528 * h) / w)), 200));
      const spec = path.join(dir, 'spec.json'); const out = f.out || path.join(dir, `round-${r.n}.png`);
      writeJson(spec, { title: `${t.title} · round ${r.n}${r.parents.length ? ` from ${r.parents.join(', ')}` : ''} · ${takes.length}/${r.ids.length} done`, cols: +(f.cols || 4), tileWidth: 560, imageHeight: +(f.height || fitHeight), takes });
      const res = spawnSync('python3', [SHEET, spec, out], { encoding: 'utf8', timeout: 180e3 });
      if (!fs.existsSync(out)) throw new Error(`sheet failed: ${res.stdout} ${res.stderr}`);
      return say(out);
    }
    case 'ship': {
      const t = loadTopic(f._[0]); const v = t && t.variants[f._[1]]; if (!v) throw new Error('no such variant');
      const dir = path.join(topicsDir, t.slug, 'ship', v.id); fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(path.join(variantDir(t.slug, v.id), 'index.html'), path.join(dir, 'pick.html'));
      if (topicArt(t.slug)) linkArt(dir); // pick.html's art/<file> paths open from the ship folder too
      const png = shot(t.slug, v.id, path.join(dir, 'pick.png'));
      const fam = lineage(t, v.id).sort((a, b) => a.round - b.round);
      fs.writeFileSync(path.join(dir, 'SHIP.md'), `# Ship ${v.id} — ${v.title}\n\nTopic: ${t.title}\n\n## The ask\n${t.brief}\n\n## The pick\n${v.summary}\n\n- Working slice: \`${path.join(dir, 'pick.html')}\` (open it at ${BASE}/v/${t.slug}/${v.id}/index.html)\n- Picture: \`${png}\`\n\n## Family line and Billy's notes\n${fam.map((x) => `- round ${x.round} · **${x.id}** ${x.title}${x.note ? ` — "${x.note}"` : ''}`).join('\n')}\n\n## The bar\nThe built version must match the pick. Before the PR goes to review, put the pick's picture and the build's\npicture side by side and fix every difference Billy did not ask for (no extra labels, outlines, search or tabs).\n`);
      return say({ folder: dir, ship: path.join(dir, 'SHIP.md'), picture: png });
    }
    default: say(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 24).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  }
}
main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
