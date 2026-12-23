---
name: create-human-audit
description: "Turn things only a person can check into a small local website: each line has Works or Broken and a textbox, with one Submit button. Works means nothing happens. Broken means this chat fixes it, from what was typed or pasted, or by finding it alone when the textbox is empty. Use when the person types /create-human-audit, asks for a checklist of things to test or look at, or when the work is done and what is left is a person trying it. /create-human-audit [what to check; default: what this chat changed]"
---

# /create-human-audit: a checklist page, and the chat fixes what comes back Broken

The person opens a page, tries each line, presses **Works** or **Broken**, types what is wrong if they feel like it, and
presses **Submit**. Submit sends this chat a message with everything marked Broken.

```
AUDIT=<this skill's folder>/audit.mjs        # node $AUDIT <command>; node $AUDIT lists the commands
```

## 1. Write the list

A markdown file, anywhere (the page keeps its own copy):

```md
# Search on staging
https://staging.example.com

## Free
- **Empty search:** Search for "zzzz". It says nothing was found, and the filters stay.
- **Back button:** Open a result, then press Back. The list is where you left it.

## Costs a few cents
Use the test card.
- **Small order:** Buy one sticker. The receipt shows the right total.
```

The address under the title is the button to where they test. A line of text under a group's title is what they need for
the whole group.

- **Only what a person has to try or look at.** What a command can check, check yourself first.
- **Make sure each line is true before you write it.** Read the code or the live page. A line that expects the wrong
  thing comes back Broken, and you fix something that was fine.
- **One line is one thing to do and what should happen**, in the words on the screen. Someone who never read this chat
  can do it. The name is two or three words.
- **The most important lines first, and free ones before ones that cost money.** A group's title says what it costs.
- **5 to 20 lines.** More than that does not get finished.

## 2. Make the page

`node $AUDIT new <list.md>` opens it in the browser and prints its address. Reply with the address and one line on what
matters most. Don't repeat the list in the reply.

Then end the turn. **Don't wait, poll or leave a command running:** Submit reaches this chat by itself, hours later too.
When everything submitted is Works, no message comes. That is on purpose.

## 3. When Submit comes in

The message lists the lines marked Broken, with their notes and the full paths of their screenshots.

1. `node $AUDIT fixing <page> 4 6` first, so the page shows it.
2. **Broken, with a note or a screenshot:** that is the report. Read every screenshot. Fix what it says.
3. **Broken, with nothing typed:** the person did not feel like typing. Don't ask. Do the line's own step yourself (the
   code, the logs, a local run), find where it differs from what the line says should happen, and fix that.
4. **Works:** do nothing. Works with a remark: act only if the remark asks for a change.
5. **Not checked yet:** leave it, and don't remind them.
6. Fix it the way the project does it: its branch, its checks, its deploy. Submit is a go-ahead to fix what is listed,
   and no more than that: whatever needed the person's OK before still needs it.
7. Once the fix is live **where they test**, not only merged: `node $AUDIT done <page> 4 "The 0 is yellow on staging."`
   One line, what is different for them. The line goes back to unmarked, with "Check again".
8. Reply in a few lines: what was wrong and what changed.

Nothing was wrong, or the line itself was? Hand it back with `done` too, and say so: "Not a bug: this one can only be
red." If you tried and could not see it, say what you tried.

## 4. Good to know

- `node $AUDIT show <page>` has every mark, note, screenshot path and what was handed back before. Run it when this chat
  lost track, or before you say something was checked: it also has the Works that no message came for.
- `node $AUDIT open <page>` brings a page back, also after the machine was restarted. `list` shows every page.
- Submit uses `t3 thread send` to the chat that ran `new`. If that fails, the page says "Tell it you pressed Submit" and
  keeps everything; then run `show`. Outside T3 it always works that way.
- One server for every chat, port 4647, reachable only from this machine. It refuses posts from other websites, because a
  Submit starts an agent. Pages live in `~/.human-audit/<page>/`.
- To try a change to this skill: `HUMAN_AUDIT_PORT=4698 HUMAN_AUDIT_HOME=<scratch folder> HUMAN_AUDIT_NO_OPEN=1`, with
  `T3CODE_CLI_PATH` set to a script that only writes down what it gets.
