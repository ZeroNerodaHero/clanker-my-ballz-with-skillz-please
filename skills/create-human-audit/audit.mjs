#!/usr/bin/env node
// /create-human-audit: a checklist page a person works through, and the command a chat drives it with.
// No dependencies. The server is the only writer of the data folder; the commands talk to it over HTTP.
//
//   node audit.mjs new <list.md>                     make a page from a checklist, open it, print its address
//   node audit.mjs show <slug>                       every item: what was marked, the note, screenshot paths
//   node audit.mjs fixing <slug> <n> [<n> ...]       the page shows these items as being fixed
//   node audit.mjs done <slug> <n> "<what changed>"  hand an item back, unmarked, to be checked again
//   node audit.mjs open <slug>                       open the page again
//   node audit.mjs list                              every page there is
//   node audit.mjs start | stop                      the server; the commands above start it when it is down

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
const VERSION = String(fs.statSync(SELF).mtimeMs);
const PORT = Number(process.env.HUMAN_AUDIT_PORT || 4647);
const HOME = process.env.HUMAN_AUDIT_HOME || path.join(os.homedir(), '.human-audit');
const API = `http://127.0.0.1:${PORT}`;
const urlOf = (slug) => `http://localhost:${PORT}/${slug}`;

// ---------- data ----------

const dirOf = (slug) => path.join(HOME, slug);
const fileOf = (slug) => path.join(dirOf(slug), 'audit.json');
const shotPath = (slug, name) => path.join(dirOf(slug), 'shots', name);
const isSlug = (s) => /^[a-z0-9][a-z0-9-]*$/.test(s);
const load = (slug) => { try { return isSlug(slug) ? JSON.parse(fs.readFileSync(fileOf(slug), 'utf8')) : null; } catch { return null; } };
function save(a) {
  fs.mkdirSync(dirOf(a.slug), { recursive: true });
  fs.writeFileSync(`${fileOf(a.slug)}.tmp`, JSON.stringify(a, null, 2));
  fs.renameSync(`${fileOf(a.slug)}.tmp`, fileOf(a.slug));
  for (const res of listeners.get(a.slug) || []) res.write('data: changed\n\n');
}
const all = () => (fs.existsSync(HOME) ? fs.readdirSync(HOME) : []).map(load).filter(Boolean)
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

// What a person said about an item. An item counts as new to the chat until exactly this has been sent.
const stampOf = (it) => JSON.stringify([it.verdict, it.note, it.shots]);
const isNew = (it) => !!it.verdict && stampOf(it) !== it.sent;

// A checklist as people write one: `# Title`, an address on its own line, `## Group`, `- **Name:** what to do, what should happen`.
function parseList(md) {
  const list = { title: '', link: '', groups: [], items: [] };
  let open = null;
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    const title = line.match(/^#\s+(.+)$/);
    const group = line.match(/^#{2,}\s+(.+)$/);
    const item = line.match(/^(?:[-*]|\d+[.)])\s+(?:\[[ xX]?\]\s+)?(.+)$/);
    if (!line) open = null;
    else if (title) list.title = title[1];
    else if (group) { list.groups.push({ title: group[1], note: '', ids: [] }); open = null; }
    else if (item) {
      if (!list.groups.length) list.groups.push({ title: '', note: '', ids: [] });
      const [, name = '', text] = item[1].match(/^(?:\*\*(.+?):?\*\*:?\s*)?(.*)$/);
      open = { id: String(list.items.length + 1), name, text, verdict: null, note: '', shots: [], state: '', answer: '', sent: null, before: [] };
      list.items.push(open);
      list.groups.at(-1).ids.push(open.id);
    } else if (open) open.text = `${open.text} ${line}`.trim(); // an item that runs on to the next line
    else if (!list.groups.length) { if (/^https?:\/\/\S+$/.test(line)) list.link = line; }
    else list.groups.at(-1).note = `${list.groups.at(-1).note} ${line}`.trim();
  }
  if (!list.title) throw new Error('the list needs a title: `# What is being checked` on its first line');
  if (!list.items.length) throw new Error('the list has no items: write `- **Name:** what to do and what should happen`, one a line');
  list.groups = list.groups.filter((g) => g.ids.length);
  return list;
}

function create({ md, chat }) {
  const list = parseList(md);
  const base = list.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'audit';
  let slug = base;
  for (let i = 2; fs.existsSync(dirOf(slug)) || slug === 'api'; i++) slug = `${base}-${i}`;
  const a = { slug, chat: chat || '', createdAt: new Date().toISOString(), ...list, submits: [] };
  save(a);
  return a;
}

// ---------- Submit ----------

const nameOf = (it) => [it.name, it.text].filter(Boolean).join(': ');
function messageFor(a, sent) {
  const full = (it) => [`${it.id}. ${nameOf(it)}`,
    it.note ? `   Note: ${it.note.trim().split('\n').join('\n   ')}` : it.shots.length ? '' : '   No note: find out what is wrong yourself.',
    ...it.shots.map((s) => `   Screenshot: ${shotPath(a.slug, s)}`)].filter(Boolean).join('\n');
  const broken = sent.filter((it) => it.verdict === 'broken');
  const remarks = sent.filter((it) => it.verdict === 'works' && (it.note || it.shots.length));
  const fine = sent.filter((it) => it.verdict === 'works' && !remarks.includes(it));
  const left = a.items.filter((it) => !it.verdict);
  return [`Submit was pressed on the human audit "${a.title}" (${urlOf(a.slug)}).`,
    broken.length && `Broken, fix these:\n${broken.map(full).join('\n')}`,
    remarks.length && `Works, with a remark:\n${remarks.map(full).join('\n')}`,
    [fine.length && `Works, nothing to do: ${fine.map((it) => it.id).join(', ')}.`, left.length && `Not checked yet: ${left.map((it) => it.id).join(', ')}.`].filter(Boolean).join(' '),
    `What to do now: "When Submit comes in" in ${path.join(HERE, 'SKILL.md')}. The page's name for the commands is ${a.slug}.`,
  ].filter(Boolean).join('\n\n');
}

// The chat that made the page gets the message as its next turn, however long ago it finished talking.
function tellChat(chat, text) {
  if (!chat) return Promise.resolve('this page was made outside a T3 chat');
  return new Promise((answer) => {
    const p = spawn(process.env.T3CODE_CLI_PATH || 't3', ['thread', 'send', chat, '-'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    const timer = setTimeout(() => { err = 't3 did not answer in 30 s'; p.kill(); }, 30e3);
    const end = (why) => { clearTimeout(timer); answer(why); };
    p.stderr.on('data', (c) => { err += c; });
    p.stdin.on('error', () => {}); // t3 went away before it read the message; 'close' says why
    p.on('error', (e) => end(String(e.message || e)));
    p.on('close', (code) => end(code === 0 ? '' : err.trim().slice(0, 500) || `t3 ended with ${code}`));
    p.stdin.end(text);
  });
}

const sending = new Set();
async function submit(slug) {
  if (sending.has(slug)) return;
  sending.add(slug);
  try {
    const a = load(slug);
    const sent = a.items.filter(isNew);
    if (!sent.length) return;
    const broken = sent.filter((it) => it.verdict === 'broken');
    // All fine and nothing written: there is nothing to do, so the chat is left alone.
    const quiet = !broken.length && !sent.some((it) => it.note || it.shots.length);
    const problem = quiet ? '' : await tellChat(a.chat, messageFor(a, sent));
    if (problem) console.error(`${new Date().toISOString()} ${slug}: the chat was not told: ${problem}`);
    const now = load(slug); // read again: more may have been typed while the chat was being told
    for (const it of sent) {
      const mine = now.items.find((x) => x.id === it.id);
      mine.sent = stampOf(it);
      mine.state = it.verdict === 'broken' ? 'sent' : '';
    }
    now.submits.push({ at: new Date().toISOString(), broken: broken.map((it) => it.id), works: sent.filter((it) => it.verdict === 'works').map((it) => it.id), told: quiet ? 'nothing to do' : !problem });
    save(now);
  } finally { sending.delete(slug); }
}

// ---------- server ----------

const listeners = new Map(); // slug → the open pages of that audit
const IMAGE = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

// A submit wakes an agent that can run commands, so only this page and this machine's commands may post: another website
// open in the browser sends its own Origin, and a name pointed at this machine sends its own Host.
const OURS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const isOurs = (req) => OURS.includes(req.headers.host) && (!req.headers.origin || OURS.some((h) => req.headers.origin === `http://${h}`));

const json = (res, code, v) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(v)); };
async function read(req, max) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error('too big'), { code: 413 }); chunks.push(c); }
  return Buffer.concat(chunks);
}
const readJson = async (req) => { const b = await read(req, 1e6); return b.length ? JSON.parse(b) : {}; };

async function handle(req, res) {
  if (!isOurs(req)) return json(res, 403, { error: 'only this machine' });
  const parts = decodeURIComponent(new URL(req.url, API).pathname).split('/').filter(Boolean);
  const [top, kind, slug, what, id, more] = parts; const post = req.method === 'POST';
  if (top !== 'api') {
    if (parts.length > 1) return json(res, 404, {});
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(fs.readFileSync(path.join(HERE, 'page.html')));
  }
  if (kind === 'up') return json(res, 200, { version: VERSION });
  if (kind === 'stop' && post) { json(res, 200, {}); return setTimeout(() => process.exit(0), 50); }
  if (kind !== 'audits') return json(res, 404, {});
  if (!slug) return post ? json(res, 200, create(await readJson(req))) : json(res, 200, all());
  const a = load(slug);
  if (!a) return json(res, 404, { error: `no audit called ${slug}` });
  if (!what) return json(res, 200, a);
  if (what === 'events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write('retry: 1500\n\n');
    if (!listeners.has(slug)) listeners.set(slug, new Set());
    listeners.get(slug).add(res);
    return req.on('close', () => listeners.get(slug).delete(res));
  }
  if (what === 'shots' && id && !post) {
    const type = Object.keys(IMAGE).find((t) => new RegExp(`^[a-z0-9-]+\\.${IMAGE[t]}$`).test(id));
    if (!type || !fs.existsSync(shotPath(slug, id))) return json(res, 404, {});
    res.writeHead(200, { 'content-type': type, 'cache-control': 'max-age=31536000, immutable' });
    return fs.createReadStream(shotPath(slug, id)).pipe(res);
  }
  if (!post) return json(res, 404, {});
  if (what === 'submit') { await submit(slug); return json(res, 200, load(slug)); }
  if (what === 'items' && more === 'shot') {
    const ext = IMAGE[req.headers['content-type']];
    if (!ext) return json(res, 415, { error: 'a PNG, JPEG, WebP or GIF' });
    const bytes = await read(req, 25e6);
    const name = `${id}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.${ext}`;
    fs.mkdirSync(path.join(dirOf(slug), 'shots'), { recursive: true });
    fs.writeFileSync(shotPath(slug, name), bytes);
    return json(res, 200, { name });
  }
  const b = await readJson(req);
  if (what === 'items') {
    const it = a.items.find((x) => x.id === id);
    if (!it) return json(res, 404, { error: `no item ${id}` });
    it.verdict = ['works', 'broken'].includes(b.verdict) ? b.verdict : null;
    it.note = String(b.note || '').slice(0, 20e3);
    it.shots = (b.shots || []).filter((s) => /^[a-z0-9.-]+$/.test(s) && fs.existsSync(shotPath(slug, s)));
    save(a);
    return json(res, 200, it);
  }
  if (what === 'state') { // from the chat: being fixed, or handed back to be checked again
    const items = (b.ids || []).map((n) => a.items.find((x) => x.id === String(n)));
    if (!items.length || items.includes(undefined)) return json(res, 404, { error: `items go from 1 to ${a.items.length}` });
    for (const it of items) {
      if (b.state === 'again') {
        it.before.push({ at: new Date().toISOString(), verdict: it.verdict, note: it.note, shots: it.shots, answer: b.answer });
        Object.assign(it, { verdict: null, note: '', shots: [], sent: null, state: 'again', answer: b.answer });
      } else it.state = 'fixing';
    }
    save(a);
    return json(res, 200, a);
  }
  json(res, 404, {});
}

function serve() {
  fs.mkdirSync(HOME, { recursive: true });
  http.createServer((req, res) => handle(req, res).catch((e) => { try { json(res, e.code === 413 ? 413 : 400, { error: String(e.message || e) }); } catch { res.end(); } }))
    .listen(PORT, '127.0.0.1', () => console.log(`human audits on http://localhost:${PORT}, data in ${HOME}`));
  setInterval(() => { for (const set of listeners.values()) for (const res of set) res.write(': still here\n\n'); }, 20e3);
}

// ---------- commands ----------

async function api(route, body) {
  const r = await fetch(API + route, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const v = await r.json();
  if (!r.ok) throw new Error(v.error || `${route}: ${r.status}`);
  return v;
}
const running = () => api('/api/up').catch(() => null);
const until = async (ok) => { for (let i = 0; i < 40; i++) { if (await ok()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
async function stop() { if (!(await running())) return false; await api('/api/stop', {}); return until(async () => !(await running())); }
async function start() {
  const up = await running();
  if (up?.version === VERSION) return;
  if (up) await stop(); // this file changed since the server started
  fs.mkdirSync(HOME, { recursive: true });
  const log = path.join(HOME, 'server.log'); const fd = fs.openSync(log, 'a');
  // Only what it needs: a server that outlives the chat should not keep the chat's tokens.
  const env = Object.fromEntries(['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG', 'T3CODE_HOME', 'T3CODE_CLI_PATH', 'HUMAN_AUDIT_PORT', 'HUMAN_AUDIT_HOME'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  spawn(process.execPath, [SELF, 'serve'], { detached: true, stdio: ['ignore', fd, fd], env, cwd: HOME }).unref();
  if (!(await until(running))) throw new Error(`the server did not come up; see ${log}`);
}
function openPage(slug) {
  if (process.env.HUMAN_AUDIT_NO_OPEN) return;
  if (spawnSync('open', ['-a', 'Google Chrome', urlOf(slug)], { stdio: 'ignore' }).status !== 0) spawnSync(process.platform === 'darwin' ? 'open' : 'xdg-open', [urlOf(slug)], { stdio: 'ignore' });
}
const tally = (a) => ['works', 'broken', null].map((v) => a.items.filter((it) => it.verdict === v).length);
function describe(a) {
  const [works, broken, left] = tally(a);
  const lines = [`${a.title}  ${urlOf(a.slug)}`, `${works} work, ${broken} broken, ${left} not checked`];
  for (const g of a.groups) {
    if (g.title) lines.push('', g.title);
    for (const it of g.ids.map((id) => a.items.find((x) => x.id === id))) {
      lines.push(`${it.verdict === 'works' ? '✓' : it.verdict === 'broken' ? '✕' : ' '} ${it.id}. ${nameOf(it)}${isNew(it) ? '  (not submitted yet)' : it.state === 'fixing' ? '  (being fixed)' : it.state === 'again' && !it.verdict ? '  (handed back, not checked again yet)' : ''}`);
      if (it.note) lines.push(`     Note: ${it.note}`);
      for (const s of it.shots) lines.push(`     Screenshot: ${shotPath(a.slug, s)}`);
      for (const b of it.before) lines.push(`     Before: ${b.verdict || 'not marked'}${b.note ? `, "${b.note}"` : ''}. Then: ${b.answer}`);
    }
  }
  const last = a.submits.at(-1);
  lines.push('', last ? `Last submit ${last.at}${last.told === false ? ', and this chat was NOT told' : ''}` : 'Never submitted');
  return lines.join('\n');
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const usage = fs.readFileSync(SELF, 'utf8').split('\n').slice(1, 12).map((l) => l.replace(/^\/\/ ?/, '')).join('\n');
  if (cmd === 'serve') return serve();
  if (cmd === 'stop') return console.log((await stop()) ? 'stopped' : 'was not running');
  if (!['new', 'show', 'fixing', 'done', 'open', 'list', 'start'].includes(cmd)) { console.log(usage); process.exitCode = cmd ? 1 : 0; return; }
  if (cmd === 'new' && !args[0]) throw new Error('new needs a list: node audit.mjs new <list.md>');
  await start();
  if (cmd === 'start') return console.log(`up: http://localhost:${PORT}`);
  if (cmd === 'list') return console.log((await api('/api/audits')).map((a) => { const [w, b, l] = tally(a); return `${a.slug}  ${a.createdAt.slice(0, 16)}Z  ${w} work, ${b} broken, ${l} not checked  ${urlOf(a.slug)}`; }).join('\n') || 'none yet');
  if (cmd === 'new') {
    const a = await api('/api/audits', { md: fs.readFileSync(args[0] === '-' ? 0 : args[0], 'utf8'), chat: process.env.T3CODE_THREAD_ID });
    openPage(a.slug);
    return console.log(`${a.items.length} items: ${urlOf(a.slug)}\n${a.chat ? 'Submit sends a message to this chat.' : 'No T3 chat here: Submit saves, and the person has to say they pressed it.'}`);
  }
  const [slug, ...rest] = args;
  if (!slug) throw new Error(`${cmd} needs the page's name; node audit.mjs list shows them`);
  if (cmd === 'open') { await api(`/api/audits/${slug}`); openPage(slug); return console.log(urlOf(slug)); }
  if (cmd === 'show') return console.log(describe(await api(`/api/audits/${slug}`)));
  if (cmd === 'fixing') { await api(`/api/audits/${slug}/state`, { ids: rest, state: 'fixing' }); return console.log(`being fixed: ${rest.join(', ')}`); }
  const answer = rest.slice(1).join(' ').trim();
  if (!answer) throw new Error('done needs what changed, in one line: node audit.mjs done <slug> <n> "<what changed>"');
  await api(`/api/audits/${slug}/state`, { ids: [rest[0]], state: 'again', answer });
  console.log(`${rest[0]} is back on the page to be checked again`);
}
main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
