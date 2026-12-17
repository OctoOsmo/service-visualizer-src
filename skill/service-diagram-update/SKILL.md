---
name: service-diagram-update
description: Brings an existing service diagram (docs/architecture/<service>.c4, service-visualizer) up to date with the code. Finds what changed since the diagram was last edited (new or removed endpoints, queues, clients, components, rules) and edits only that, keeping ids and the rest of the model stable. Use when asked to update, refresh or sync a service diagram, or after changing a service's inputs, outputs or processing.
---

# Service diagram: update

`VIZ` below is the service-visualizer folder: `realpath` of this skill's folder is `VIZ/skill/<skill-name>` (if that
folder has no `models/`, `VIZ` is `~/.service-visualizer`). It is either a checkout of the repo (run `npm install` in it
and in its `reactflow-spike/` once) or the kit the IntelliJ plugin installs in `~/.service-visualizer`, which has `npm run lint-model` but no
`npm start` or `npm run snapshot`. **Read `VIZ/skill/service-diagram/conventions.md` first**: what goes on the diagram, the
model fields, and where to look in the code.

## 1. What changed

- Read `docs/architecture/<service>.c4`. Overwrite `docs/architecture/specification.c4` with `VIZ/models/specification.c4`.
- Find the commit that last touched the model: `git log -1 --format=%H -- docs/architecture/<service>.c4`. List code
  and config changes since then: `git diff --stat <commit> -- . ':!docs'`, then read the relevant diffs. If the user
  named a change or a branch, start from that instead.
- A moved or deleted class is a change too: `lint-model` (see `service-diagram-check`) warns about `source` paths that
  no longer exist.
- A change to shared config (a default retry, timeout or pool used by several clients) changes every component that
  uses it: find them all before editing detail lines.

If nothing that the diagram shows has changed, say so and stop.

## 2. Edit

Apply only the changes with the file edit tool (not `sed -i`, which BSD sed on macOS misreads), following conventions:

- New input, output or neighbour: add the element, its links and the step in the flow it belongs to (or a new flow).
  A new component goes into the module of its capability; if it pushes the service past ~14 ungrouped components,
  introduce modules (conventions, "Modules") and say so in the report.
- Removed: delete the element, its links and its flow steps; a flow left with fewer than 2 steps goes too.
  A removed endpoint or queue may still have callers elsewhere: grep the workspace and search the Git host (GitHub, GitLab) for them
  (conventions, "Neighbours: read the other side"). The diagram follows this repo's code, but report every caller that would break.
- Code that stopped being called (its last caller removed, a queue no longer consumed) is not removed from the diagram:
  tag it `#dead` with the reason (conventions, "Dead code"). When the dead code itself is deleted, delete it here too.
- If a flow's first caller cannot be found in the workspace or on the Git host, start the flow at the component that receives it and say
  so in the report.
- Changed behaviour (status rules, retries, timeouts, defaults, errors): fix the detail lines, summaries and link labels.
- Keep existing ids, order and wording where nothing changed, so the git diff of the model shows only the real change.
- Gaps the model had before this change (something that was never drawn) are not part of the update: list them in the
  report and suggest `service-diagram-check`, unless the user asked for a full refresh.

Do not commit unless the user asks; follow the repo's branch conventions when they do. Every fact in the model must come
from the code or config you read. If something is unclear, leave it out or say so in your report; never guess.

## 3. Check

Run the `service-diagram-check` skill on the model, but only for what you changed: lint in full, then the images of
the overview, the components level and the flows that pass through the change, and the facts you edited.

## 4. Hand over

List what you changed in the diagram and why (the code change behind each), callers that the code change breaks, gaps
you noticed but left, anything you could not confirm, and how to open it:

in IntelliJ with the Service Visualizer plugin, the *Service Diagram* tool window shows it; from a checkout:

```sh
cd VIZ && MODELS_DIR=<repo>/docs/architecture npm start    # http://127.0.0.1:8080/?model=<service>
```

A repo next to `VIZ` needs no `MODELS_DIR`: `npm start` finds its `docs/architecture` and lists it in the service picker.
