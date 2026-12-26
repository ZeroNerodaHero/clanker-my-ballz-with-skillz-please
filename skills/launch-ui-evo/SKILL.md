---
name: launch-ui-evo
description: "Evolve a UI with a swarm of design agents on a local page. Use when Billy types /launch-ui-evo, or asks for N versions / variants / takes of a UI piece that he wants to pick from and refine in rounds: this chat starts (or reuses) the local UI evo server on :4646, opens the topic in Chrome, and then works for that page — it writes the brief and one direction per agent, spawns the swarm (default 16, a mix of Opus / Sonnet / Fable at high effort), each agent builds a small working HTML slice of just that piece, the cards land on the page as a family tree, and every Evolve, chat message or Ship that Billy sends from the page comes back to this chat through a queue it waits on. Ship hands the winner to /ui-manager. /launch-ui-evo [what to design, a screenshot] [N]"
---

# /launch-ui-evo — a swarm draws, Billy picks, the tree grows

Billy runs `/launch-ui-evo` in a T3 chat. From then on **this chat works the page**: a local server at
`http://localhost:4646` with his topics on the left, the family tree of designs in the middle and a chat box on
the right. Each round, a swarm of agents (default 16) each builds one **working slice** of the thing being designed:
real HTML that opens, filters and selects with fake data, in the Axiom look, without the rest of the app. Billy
likes some, writes notes on them and presses **Evolve**; the next round grows from his picks (13 → 13a…13h, then
13g → 13g1…). When one is right he presses **Ship**, and it goes to /ui-manager to be built for real.

All the code exists. This chat never writes server or page code; it writes **the words**: the topic brief, one
direction per agent, chat replies. Everything goes through one CLI:

```
EVO=/Users/billy/Documents/axiom/.claude/skills/launch-ui-evo/evo.mjs     # node $EVO <command>; node $EVO help
```

**Standing defaults (Billy, 2026-12-17).** Swarm **16**. Models **mixed Opus / Sonnet / Fable, round-robin, at
effort high**: not penny-pinching, but a round must land in **minutes, not 30**. Agents build **working slices of
only the piece asked about** ("if I ask for a search bar you don't need the settings code"). **This chat runs the
agents** (the page cannot; it only queues). **Ship → /ui-manager**. Billy can change swarm size, models, effort per model and the time limit
per topic in the page's Agents menu; read them from `node $EVO show <topic>`, never assume.

## 1. Start

1. `node $EVO start` — starts the server if it is down (detached; log in `~/Documents/axiom/ui-evo/server.log`).
   It is one server for every topic; never start a second. Data: `/Users/billy/Documents/axiom/ui-evo/topics/<slug>/`.
2. **No ask in the message** (bare `/launch-ui-evo`): `node $EVO open`, say in one line that the page is up and this
   chat is listening, and go to §3 (listen). A topic he creates on the page arrives as a `new-topic` message.
3. **An ask** (words, a screenshot, a screen name): write the brief (§2), then
   `node $EVO new --title "<3-6 words>" --brief-file <brief.md> [--count N]` → `{slug, url, folder}`.
   Copy his screenshot(s) into `folder` as `ref-1.png`, `ref-2.png` (newest
   `/Users/billy/.t3/userdata/attachments/<this thread id>-*.png`); every agent's brief lists them.
   `node $EVO open <slug>`, then start round 1 (§4) right away. He did not ask to approve a plan.
4. `torah_ask_open` for the topic (title: "UI evo: <topic>"); `torah_did` when a round lands and when he ships.

## 2. The brief (topic.json `brief`; every agent reads it)

The brief is the main lever on quality. Each agent sees only the brief, the reference pictures and its own
direction, so it needs:

- **What the piece is and where it sits**: "the pair tile on the 440 px launcher card, under Name/Ticker, above Dev
  buy". Say the frame size the slice should use when it matters (a card 440 wide, a panel, a full page 1280×800).
- **What must stay** and **what Billy has already said no to**. Quote him, e.g. "no word Pair", "no outline",
  "no search inside the tile".
- **Where it lives in the code**, if this is Axiom-Frontend (`file:line` of the real component, found with a quick
  grep), so an agent can match real spacing and copy. Agents **read** that code; they never edit a repo.
- **Fake data that matches the screen**: tickers, SOL amounts, wallet names.

### Art: one shared folder per topic

Pictures the designs show go **once** into `<UI_EVO_HOME>/topics/<slug>/art/`, before the round. Never copy them into each `v/<id>/art/`: 60 copies of a 2 MB picture made one topic 296 MB and the page slow.
- Resize each picture to about 2× the largest size a design shows it, at most about 200 KB (`magick in.png -filter Lanczos -resize '400x400>' -strip art/name.png`), keeping the name and format. `ref-*` screenshots stay full size because agents read them.
- `round` links each new `v/<id>/art` to `../../art`, and the brief tells agents to use `art/<file>` and never copy into it. The server sends every design's `art/<file>` to one shared URL (`/art/<slug>/<file>`), so the browser loads each picture once.
- For an older topic with a copy in each design: back up `v/`, run `artswap.sh <topic folder>` (it stops if the copies differ), then screenshot a few designs before and after.

### Still pictures on the page

When a design is marked `done`, the server makes a still picture of it (`topics/<slug>/thumbs/<id>.jpg`, one headless Chrome at a time). Older designs get theirs the first time the page asks. The canvas and the picks list show these pictures. A design runs live only when opened, in Compare, or (newest round only) after half a second of hover, at most 3 at once. If a design changes after `done`, run `done` again.

## 3. Listen (the loop)

The page reaches this chat only through the queue. After every reply, keep a waiter running:

- Run `node $EVO wait` with **Bash `run_in_background: true`**, and call `t3_background_wait` (no ids) in the
  same message. It long-polls; while it runs the page shows **"Chat is listening"**. When Billy sends anything, it
  prints one JSON message and exits, and that wakes this chat.
- **Start the next waiter before you spawn a swarm**, in the same message as the Agent calls, so messages
  he sends during a round queue up (the page shows "chat is on it") and wake you after.
- Never run two waiters. Never use `sleep` or polling loops.
- **One topic per chat:** a chat working one topic listens with `wait --topic <slug>`, so it never takes another
  chat's messages. A bare `wait` takes everything, including `new-topic` messages from the page's New topic form:
  that is the chat that started with a bare `/launch-ui-evo`.

A message is `{id, topic, kind, text, picks:[{id, note}], refs:[…], count, mode, liked:[…], killed:[ids]}`.

- **`refs`** are what Billy dragged or pasted into the chat box: `{id}` = a design ("I want this one"),
  `{round}` = a whole round, `{image, path}` = a screenshot he dropped or pasted. **Read every `path` with Read
  before answering.** A screenshot that shows the target or the real app is a reference for the agents: copy it to
  the topic folder as the next `ref-N.png`, so every later brief lists it.
- **`killed`** designs are greyed out on the page (he can revive them). Never use a killed design as a parent unless
  he names it. Briefs already list every killed design under "do not make anything like them"; when you write
  directions, steer away from them too. A killed design is left off the round's sheet. Handle it, then
`node $EVO handled <id>` (a round started with `--queue <id>` marks it for you).

| kind | do |
| --- | --- |
| `evolve` | §4 with `--parents` = `picks` ids (none = a fresh seed round), `--count` = `count`, `--blend` = `blend`, `--note` = `text`. Each pick's `note` is already in every child's brief. |
| `chat` | Look at its `refs` first (designs, rounds, screenshots). Answer in the page: `node $EVO say <topic> "<reply>"`. If it asks for designs ("4 more like 13g but taller"), treat it as an evolve. If it changes the ask ("it's for phone"), update the brief (`node $EVO brief <topic> --brief-file F`) or put it in the next round's `--note`. |
| `retry` | `node $EVO rerun <topic> <id>`, then spawn one agent on that variant's `BRIEF.md` (same model). |
| `ship` | §5. |
| `new-topic` | Billy made it on the page: maybe only a title, his words, and **screenshots** (`refs` with `path`, already saved as the topic's `ref-N.png`, so every agent brief lists them). He does not hand over code: "I drag an image and you figure out where it is". Read each picture, find that screen in the code (grep the visible words, labels and tooltips in Axiom-Frontend; note `file:line` and the frame size), then write the full brief (§2) with `node $EVO brief <topic> --brief-file F` and start round 1. If the picture cannot be placed, say so in the page chat and ask, rather than guess. |

## 4. A round

1. **Directions**: write `<folder>/dirs-r<N>.json`, a JSON array of exactly `count` strings, one per agent, each a
   one-sentence direction that is **genuinely different**:
   - **Seed round:** spread across structure (inline, drop-down, sheet, popover, in-place flip, tabs, stepper),
     density (compact vs. big touch targets), how you pick (click, type, keys, drag) and visual idea (tiles, list,
     chips, dial). Never 16 shades of one idea.
   - **Evolve round:** one round mixes two kinds of child (Billy, 2026-12-17: "of 8, 4 single and 4 multi").
     The first `count - blend` are **single**: each grows from one pick, round-robin in pick order (13 → 13a). The
     last `blend` are **mixed**: each grows from all the picks at once (1×13-a). Write the directions file in that
     order. Every child keeps what Billy picked and acts on his notes, and the children differ in one named aspect
     each: size, layout of the open state, how search works, the motion, the closed state. Each mixed child combines
     the picks in a different proportion or arrangement.
2. `node $EVO status <topic> "Round <N>: <count> agents designing…"`, then
   `node $EVO round <topic> [--parents a,b] [--count n] [--blend m] [--note "<his words>"] --directions <file> [--queue <msg id>]`
   → `[{id, model, effort, brief}]`. Every card is now on the page as "working".
3. **One message:** the next waiter (§3) plus **one Agent call per variant, all in that same message**, so they
   run at the same time:
   `Agent({ description: "evo <id>", subagent_type: "general-purpose", model: <model>, effort: <effort>,
   run_in_background: false, prompt: "Read <brief> and do exactly what it says. Work fast." })`.
   `model` is the value the round printed (`opus`, `sonnet`, `fable`). Billy set the effort himself (2026-12-17), so
   pass it.
4. Each agent puts its own card on the page (`evo done`). A card still working after `timeoutMin` (8) turns
   "timeout" by itself, so nothing waits on a stuck agent. When the Agent calls return:
   `node $EVO show <topic>`, then `node $EVO say <topic> "Round <N> is in: <done>/<count>. <one line on the spread>."`
   and `node $EVO status <topic> ""`.
5. **Picture in the reply (Billy, 2026-12-17: "until we refine this, the thread still sends me an image I can
   choose with").** `node $EVO sheet <topic>` shoots every finished card of the newest round into one labeled PNG
   (`<id> · <title>  <model>`, 4 across, about 10 s) and prints its path. Embed it in the T3 reply by absolute path,
   with one line per card only if he asked; plus the page link. He may pick from the reply ("13 and 4, bigger
   coins") or from the page: a pick from the reply is an evolve exactly like one from the page.

Measured 2026-12-17: one slice takes an agent **30–95 s** (Opus ≈ 40–70 s, Sonnet ≈ 30–50 s, Fable ≈ 90 s), so a
16-agent round lands in about 2 minutes.

## 5. Ship

1. `node $EVO ship <topic> <id>` → `{folder, ship, picture}`: `SHIP.md` (the ask, the pick, its family line with
   every note Billy wrote along it, and the bar), `pick.html` and `pick.png`.
2. Hand it to /ui-manager with the Skill tool: `Skill({ skill: "ui-manager", args: "<his ship text>. The design is
   picked already: build exactly <folder>/pick.html — read <folder>/SHIP.md and look at <folder>/pick.png. One PR,
   not variants." })`. ui-manager briefs the build thread from there. Add one line to that brief: the thread's
   after-shot goes **side by side with `pick.png`**, and every difference Billy did not ask for gets fixed before
   review. (2026-12-16: 13g was built with a search box, an outline and the word "PAIR" that the pick never had.)
3. `node $EVO say <topic> "Shipped <id> to ui-manager: <thread link>"`, then `torah_did` with the link.

## 6. Rules and traps

- **The page is the record.** Picks, notes, rounds and lineage live in `topic.json`. Read it with
  `node $EVO show <topic>`; never keep a second ledger in chat.
- **kit.css class collisions**: the kit already styles `.row .search .face .coin .field .menu …`; briefs tell agents
  to prefix their own classes. If a card looks broken, check that first.
- **`done` is the agent's last step**: the card loads the file when `done` runs. A later edit needs `done` again
  (that also busts the cache).
- **Headless shots of the page itself hang** on the page's live event stream; `evo shot` is for variant files only.
  To shoot the page, use Playwright (`/Users/billy/Documents/axiom/ui-manager/tools/shoot.cjs` pattern) with a
  fixed `waitForTimeout`.
- **Stop the server** only with `node $EVO stop`, never `pkill` (2026-12-08 it killed every claude server on the
  Mac).
- **Test port**: `UI_EVO_PORT=4699 UI_EVO_HOME=<scratch dir> node $EVO …` runs a separate server; the agents'
  briefs carry the same env, so their `done` reaches it.
