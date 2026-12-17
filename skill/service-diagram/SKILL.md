---
name: service-diagram
description: Draws a new zoomable "how this service works" diagram for one service (service-visualizer, LikeC4 model). Reads the code, finds where data comes in, how it is processed and where it goes, and writes docs/architecture/<service>.c4. Use when asked to draw, map or visualise a service, its architecture or data flow, and it has no .c4 diagram yet. For an existing diagram use service-diagram-update or service-diagram-check.
---

# Service diagram: draw

One service, drawn as a map: neighbours around it (callers, queues, databases, downstream APIs, identity provider), its
components inside, and the flows of data through them. The source is a [LikeC4](https://likec4.dev) model in the service
repo; the `service-visualizer` viewer renders it.

`VIZ` below is the service-visualizer folder: `realpath` of this skill's folder is `VIZ/skill/<skill-name>` (if that
folder has no `models/`, `VIZ` is `~/.service-visualizer`). It is either a checkout of the repo (run `npm install` in it
and in its `reactflow-spike/` once) or the kit the IntelliJ plugin installs in `~/.service-visualizer`, which has `npm run lint-model` but no
`npm start` or `npm run snapshot`. **Read `VIZ/skill/service-diagram/conventions.md` first**: what goes on the diagram, the
model fields, and where to look in the code.

If `docs/architecture/<service>.c4` already exists, switch to `service-diagram-update`.

## Output

In the service repo:

```
docs/architecture/<service>.c4        the model (this skill writes it)
docs/architecture/specification.c4    copy of VIZ/models/specification.c4, the shared notation
```

Do not commit unless the user asks; follow the repo's branch conventions when they do. Every fact in the model must come
from the code or config you read. If something is unclear, leave it out or say so in your report; never guess.

## 1. Read the service

Read `AGENTS.md`, `README`, the build file and the main config. List every input, output and the auth with file paths,
using the table in conventions ("Reading the code"), then trace what happens between each input and its outputs.
Write the inventory down (in your notes, not the repo) and keep it: step 4 checks the model against it. In a big service
expect dozens of entries: every listener, every scheduled job, every outbound client, every controller family.

## 2. Choose the picture

Pick neighbours, components, links and flows (one per end-to-end path) following conventions ("Picture"). Every entry of the inventory must
land on the diagram: if more than ~14 components are needed, group them into modules instead of dropping features.
Dead code (never called, configured but unused) is drawn too, tagged `#dead` with the evidence (conventions, "Dead code").

## 3. Write the model

Copy `VIZ/models/specification.c4` into `docs/architecture/`, then write `<service>.c4` following conventions ("Model").
Edit `.c4` files with the file edit tool, not `sed -i`: BSD sed (macOS) reads the next argument as a backup suffix
and leaves stray files. Write `->`, `<`, `&` as they are, never as HTML entities.

## 4. Check

Run the `service-diagram-check` skill on the result and do everything it says, including re-reading the code against
every detail line. Then walk the inventory from step 1: every input, output and job must be on the diagram.

## 5. Hand over

Tell the user what the diagram shows (inputs, outputs, flows), the dead code found (candidates for deletion), anything you left out or could not confirm, and how to
open it:

in IntelliJ with the Service Visualizer plugin, the *Service Diagram* tool window shows it; from a checkout:

```sh
cd VIZ && MODELS_DIR=<repo>/docs/architecture npm start    # http://127.0.0.1:8080/?model=<service>
```

A repo next to `VIZ` needs no `MODELS_DIR`: `npm start` finds its `docs/architecture` and lists it in the service picker.

Keys: `1` `2` `3` levels, `4`–`9` first flows, `[` `]` step through all flows, click for details, `Esc` to clear.
