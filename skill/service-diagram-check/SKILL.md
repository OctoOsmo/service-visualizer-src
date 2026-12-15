---
name: service-diagram-check
description: Checks and fixes an existing service diagram (docs/architecture/<service>.c4, service-visualizer). Runs the model lint, renders screenshots of every zoom level and flow, looks at them, verifies every fact against the code, and fixes what is wrong or unreadable. Use when asked to check, review, validate, lint or fix a service diagram, after editing one by hand, and as the last step of service-diagram and service-diagram-update.
---

# Service diagram: check

`VIZ` below is the service-visualizer folder: `realpath` of this skill's folder is `VIZ/skill/<skill-name>` (if that
folder has no `models/`, `VIZ` is `~/.service-visualizer`). It is either a checkout of the repo (run `npm install` in it
and in its `reactflow-spike/` once) or the kit the IntelliJ plugin installs in `~/.service-visualizer`, which has `npm run lint-model` but no
`npm start` or `npm run snapshot`. **Read `VIZ/skill/service-diagram/conventions.md` first**: what goes on the diagram, the
model fields, and where to look in the code.

## 1. Lint and screenshots

From `VIZ`, with `MODELS_DIR` pointing at the service's `docs/architecture`:

```sh
MODELS_DIR=<repo>/docs/architecture npm run -s lint-model -- <service>
MODELS_DIR=<repo>/docs/architecture npm run -s snapshot -- <service> <out>
```

`<out>` is any writable folder outside the repo (`/tmp/<service>-diagram`, or `$TMPDIR/...` if `/tmp` is not
writable). To re-render only some images, prefix `ONLY=overview,components,details,flows,<flowId>`.

`lint-model` prints LikeC4 errors and convention warnings: fix all errors and every warning you cannot justify.

Screenshots are optional: skip `snapshot` when `VIZ` has no such script (the plugin's kit) or it fails for want of
Chrome, say so in the report, and do the checks below from the model instead (read each card's text, follow each flow's
steps link by link). `snapshot` writes PNGs (about 15 for a mid-size service): `1-overview`, `2-components`, `3-details-r*c*` (the details
zoom cut into tiles, usually 2×2), and per flow
`flow-<id>-overview` (the whole path with its neighbours) and `flow-<id>` (the components zoom). **Open every image** and
check:

- overview: the story reads from left (inbound) to right (outbound); no neighbour is missing or doubled;
- components: the main path is visible, no card is isolated, labels do not overlap; with modules, each module card
  shows its title, summary and component names, and the arrows between modules tell the main path;
- details: every card's text is true and useful, nothing cut off, nothing generic ("handles logic");
- flows: the highlighted path is continuous from the first neighbour to the last; the step list tells the story without
  the picture. A step that is not lit has no relationship in the same direction, or names an element nested inside a
  component (`si.web.mapper -> ...` instead of `si.web -> ...`);
- unused code: `#dead` elements, links and flows are red dashed with `✕ UNUSED`, and nothing live is drawn that way.

## 2. Coverage and facts

First coverage: list the service's inputs, outputs and jobs from the code (conventions, "Reading the code") and make
sure each one is on the diagram. A missing listener, scheduled job, outbound client or caller is a defect, not a
simplification; a service too big for ~14 components gets modules (conventions, "Modules"). Dead code is checked
both ways: everything with no caller in the repo or the workspace is on the diagram tagged `#dead`, and every `#dead`
tag still holds (grep for callers again; a caller added since means the tag goes).

Re-read the code against each detail line, summary, link label and flow step: delete or correct anything you cannot
point to in the code or config. Lint already checks that every `metadata { source }` path exists. Work element by
element; the usual suspects:

| On the diagram | Check against |
|---|---|
| inbound links, controller details | every `@*Mapping` / route; missing ones too, and which are deprecated |
| status codes, "returns 4xx/5xx" | the exception handler (`@ControllerAdvice`, `exceptionHandler`) and what each processor throws |
| retries, timeouts, circuit breakers | config defaults and per-client instances, annotations on each client; clients often differ |
| queues, schedules, URLs | the resolved config values, not the property names |
| "dropped", "ignored", "logged" | the catch blocks and early returns that do it |
| callers (left neighbours) | the caller's own code, cloned from the Git host if not in the workspace (conventions, "Neighbours: read the other side"): the line that makes the call, direct or through a relay, and its token |
| call-backs, "no caller", "not confirmed" | search the Git host (GitHub, GitLab) for the URL paths and the client library before keeping the claim; a deploy env var or a library dependency alone proves nothing |

## 3. Fix and repeat

Fix the model following conventions and run step 1 again (`ONLY=` the images your fix affects) until lint is clean (or each remaining warning is justified)
and every image passes. If you were asked only to review, report the problems instead of editing.

## 4. Report

What you found and fixed, warnings you left and why, and anything you could not confirm in the code.


