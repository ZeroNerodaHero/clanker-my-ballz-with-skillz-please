# clanker skills

Skills for my agents. One folder per skill, each a `SKILL.md` with the usual frontmatter
(`name`, `description`), which is what Claude Code reads when it decides whether a skill applies.

## Skills

| skill | what it does |
| --- | --- |
| [`ui-manager`](skills/ui-manager/SKILL.md) | A manager thread for UI/UX work on Axiom-Frontend. Screenshot in, pull requests out: it never edits the frontend itself, it writes the brief and spawns one T3 thread per PR — one PR for a normal change, N design variants (default 6) when asked, each on its own branch, worktree and dev-server port. Every PR carries before/after screenshots from a local run, and each thread drives its own PR to Greptile 5/5 before bumping the manager. The manager keeps a per-feature ledger of what is done and how much. |
| [`launch-ui-evo`](skills/launch-ui-evo/SKILL.md) | A local page (`:4646`) for evolving a UI: topics on the left, a family tree of designs in the middle, a chat box on the right. The T3 chat that runs `/launch-ui-evo` swarms 16 agents (mixed Opus / Sonnet / Fable, high effort), each building a small working HTML slice of just the piece asked about; Billy likes, notes and presses Evolve, the next round grows from his picks (13 → 13a…13h → 13g1…), and Ship hands the winner to `ui-manager`. Server + page + CLI in `evo.mjs` / `app.html`, no dependencies. |
| [`create-human-audit`](skills/create-human-audit/SKILL.md) | A checklist page (`:4647`) for the things only a person can check. Each line has Works or Broken and a textbox that also takes a pasted screenshot, with one Submit button. Works does nothing. Broken wakes the T3 chat that made the page, which fixes it from the note, or finds it alone when nothing was typed, and hands the line back as "Check again". Server + commands in `audit.mjs`, page in `page.html`, no dependencies. |

## Installing one

Claude Code reads skills from `~/.claude/skills/` (every project) and `<project>/.claude/skills/`
(that project only), one level deep. Symlink rather than copy, so a pull updates the live skill:

```sh
ln -s "$PWD/skills/ui-manager" ~/.claude/skills/ui-manager
ln -s "$PWD/skills/launch-ui-evo" ~/.claude/skills/launch-ui-evo
ln -s "$PWD/skills/create-human-audit" ~/.claude/skills/create-human-audit
```

Then `/ui-manager` in any thread. The list is cached for a few minutes, so a new skill can take
that long to appear in the `/` menu.

## Notes

These are written for one machine and one codebase, not as general-purpose skills: `ui-manager`
names absolute paths on my Mac, a T3 project id, the Axiom-Frontend checkout and its review bots.
Point those at your own before using it elsewhere. No secrets live in here — where a skill needs
one it names the variable and reads it at run time.
