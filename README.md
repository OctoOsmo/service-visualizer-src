# Service Visualizer

Interactive, zoomable map of how a service works: where data comes from, where it goes, how it is processed.
It behaves like a map: the picture never re-layouts, details fade in as you zoom.

1. **Overview**: the service as one box, with its neighbours (callers, queues, DB, downstream APIs, identity providers).
2. **Components**: the internal components (controller, services, clients, repositories) and the calls between them.
   A big service groups them into modules: zoomed out a module shows its title, summary and component names, zooming
   in (or clicking it) opens its components. The IDE toolbar then calls this level *Modules*.
3. **Details**: every component card shows its rules, statuses and config; every arrow says what it carries.

Visual encoding (also in the on-screen legend):

| Link | Look |
|------|------|
| HTTP / REST | solid blue line |
| JMS | green dashed line, animated |
| SQL / JDBC | purple double "pipe" |
| In-process call | thin grey line |
| Timer | amber dashed line with a clock badge |
| Authentication | gold dotted line from / to an identity provider; authenticated calls get a gold lock badge and the component a tag with the provider's name |

Nodes: external system = rounded box, queue = capsule, database = cylinder, identity provider = gold dashed box (several
sit in a row above the service), module = dashed frame inside the service. Arrow labels stop growing at ~17px.
Flow buttons (keys 4–9 for the first six, `[` `]` to step through all; the rest sit in a "+N flows" menu) highlight one end-to-end flow with moving particles and list its steps. Component, module and link panels list their flows as clickable chips.

Dead code (tag `#dead` on an element, relationship or dynamic view) is drawn red dashed with `✕ UNUSED`, so code that exists but never runs can be found and deleted.
Click anything for details; links in the panel jump to the neighbour.

## Controls

- Trackpad: pinch to zoom, two-finger scroll to pan. Mouse: wheel to zoom, drag to pan (Shift + wheel pans).
- Double-click to zoom into a node. `1` `2` `3` levels, `+` `-` zoom, `F` full screen, `Esc` clear.

![order-service, the "Place an order" flow](scripts/plugin-page/screenshot.png)

The diagram is a [LikeC4](https://likec4.dev) model kept in the service repo (`docs/architecture/*.c4`). AI agents
(Claude Code, Copilot CLI, Codex, Junie) draw and update it from the code with the skills in `skill/` (also published on their own in
[service-diagram-skills](https://github.com/OctoOsmo/service-diagram-skills)); the IntelliJ
plugin shows it next to the code, checks it against the code and runs the agent.

## IntelliJ plugin

**Install:** from [JetBrains Marketplace](https://plugins.jetbrains.com/plugin/36843-service-visualizer): *Settings → Plugins → Marketplace*, search for *Service Visualizer*;
the IDE offers new versions itself. Or download the zip from the [plugin page](https://visualizer.osmosoft.app/plugin/) and
use *Install Plugin from Disk…*.

`intellij-plugin/` adds a **Service Diagram** tool window (bottom right: its button sits at the bottom of the right toolbar) that shows the diagram of the open project:
every `docs/architecture/` folder with `.c4` files under a content root (or one folder below it). It redraws as you
edit a `.c4` file, unsaved text included, and keeps the zoom; if the model stops building it keeps the last good
diagram and shows the error. Only local diagrams for now: other services appear as external boxes.
The controls live in the tool window title bar (a wrapping toolbar below it when the window is narrow) instead of the web bar: service, flow (with ←/→ to step), Overview /
Components (Modules when the service has modules) / Details, zoom, Legend and Map; the viewer runs with `?ide=1` and talks to the title bar through
`window.svIdePost` / `window.svCommand`.

The plugin also uses the IDE's code analysis (Java/Spring, when the Java plugin is on and the project is loaded):

- **Go to code** — the `source` paths in the details panel are links: a file opens in the editor, a folder is selected
  in the Project view (`window.svIdeOpen`).
- **Code Check** (title bar button with the status: ✓, ⚠ with the count, or a spinner; click for the list) — compares the code with the diagram after each conversion and code change (the latter can be turned off in the settings): classes that talk to
  the outside or run on a timer (controllers, JMS listeners/senders, HTTP clients, database access, schedulers) that no
  element's `source` covers; endpoints whose path the covering elements never mention; `source` entries that name no
  file. Double-click opens the place. More languages plug in through the `codeFacts` extension point.
- **Update with Agent** (magic wand next to Code Check, with a badge when Code Check found differences in the shown
  diagram; *Create with Agent* when there is no diagram yet; or *Fix with Agent…* in Code Check) — asks
  which agent (unless *Always run this agent* was ticked), then runs Claude Code (`claude -p … --permission-mode acceptEdits --allowedTools Bash`), Copilot CLI
  (`copilot -p … --allow-all-tools --no-ask-user`), Codex (`codex exec --sandbox workspace-write …`) or Junie
  (`junie --task …`), with `--add-dir` for the skills folder and the service-visualizer
  folder the skills link to (checkout or `~/.service-visualizer`), in the repo with the service-diagram skills and the Code Check findings. It runs in the
  background with a progress bar (cancel stops it); the output goes to `<IDE log dir>/service-visualizer/agent-<service>.log`,
  opened from the notification at the end. The default agent, each agent's command (when it is not on the `PATH`), extra
  arguments (e.g. `--model …`) and the prompts are in *Settings | Tools | Service Visualizer* (`{repo}`,
  `{service}`, `{findings}` are filled in). The agent edits the `.c4` files and the diagram redraws as it goes; review
  the changes before committing.
- **Flow Trace** (tab of the tool window; *Trace Flow from Here* in the editor's context menu) — one flow through the
  code, class by class and step by step: from an endpoint, a listener, a timer or any method to the database, queues
  and HTTP calls it ends in, built by the IDE from the code as it is (unsaved edits included). *Previous / Next Flow*
  step through the diagram's flows. *Save Flow Traces for the Site* traces every business flow of the diagram from each
  of its entries and writes them to `docs/architecture/<service>.traces.json` (without file paths and offsets, so the
  diff shows only what changed in the flows); commit it with the diagram, e.g. once before the pull request. The site
  then has *Trace by classes →* in those flows' panels (`trace.html?model=<service>&flow=<id>`), back to the map with
  `?flow=<id>`, a menu of the service's saved flows and ‹ › (`[` / `]`) to step through them. Flows the plugin could
  not find an entry for are listed in the notification.
- **Reload from Files** (title bar) — reads the `.c4` files again, for changes the IDE did not notice (e.g. made outside it).
- **Open in Browser** (title bar) — opens the diagram in the plugin's local viewer; on the Flow Trace tab, the trace
  shown, carried in the link after `#trace=` (gzip, base64url; the browser does not send the fragment to the server).
- **Settings…** (gear in the title bar) — opens *Settings | Tools | Service Visualizer*: agent, its command and arguments, prompts, skills, animation (moving dots on links: on what is picked, on every link or off; smooth zoom) and Code Check.

### Requirements

| What | Needed for | Check | If missing |
|---|---|---|---|
| IntelliJ IDEA 2025.3+ (JCEF; Java plugin for Code Check) | the plugin | *Help → About* | — |
| Node.js 18+ (found on `PATH`, Homebrew, asdf, volta or nvm) | drawing the diagram | `node --version` | the tool window says Node is missing or too old |
| Claude Code (`claude`), Copilot CLI (`copilot`), Codex (`codex`) or Junie (`junie`) | Update with Agent | `claude --version` / `copilot --version` / … | the wand says none is on the `PATH`; set the command in the settings |
| service-diagram skills in `~/.<agent>/skills` (`.claude`, `.copilot`, `.codex`, `.junie`) | Update with Agent | `ls ~/.copilot/skills ~/.claude/skills` | the wand offers to install them; or *Install Skills* in the settings |

The plugin carries the skills and the tools they use (`models/specification.c4`, the reference model and a bundled `lint-model`). *Install*
(in the wand's warning, or *Install Skills* in *Settings | Tools | Service Visualizer*, which also shows the status)
unpacks them into `~/.service-visualizer` and symlinks (on Windows copies) each skill into the skills folder of each agent you have
(`~/.claude/skills`, `~/.copilot/skills`, `~/.codex/skills`, `~/.junie/skills`). Skills you already have from elsewhere (e.g. links into a checkout) are kept. Once installed, the
kit is refreshed before every agent run, so it follows plugin updates. Screenshots (`npm run snapshot`, needs Chrome)
come only with a checkout; without them the check skill verifies the model and the code only.

Without the plugin, install the skills from [service-diagram-skills](https://github.com/OctoOsmo/service-diagram-skills)
(the same kit, `git clone` + `install.sh`). Developers of the skills use a checkout instead (`git pull` to update; the skills are symlinks into it):

```sh
git clone https://github.com/OctoOsmo/service-visualizer-src.git
cd service-visualizer && npm install && npm run install-skill
```

Build (JDK 21, e.g. from `intellij-plugin/.tool-versions`):

```sh
npm ci && (cd reactflow-spike && npm ci)
cd intellij-plugin && ./gradlew buildPlugin    # -PideaLocalPath="/Applications/IntelliJ IDEA.app" to build against a local IDE
```

Install `intellij-plugin/build/distributions/service-visualizer-intellij-*.zip` via *Settings → Plugins → ⚙ →
Install Plugin from Disk*. `./gradlew test` runs a headless check, `./gradlew runIde` a sandbox IDE.

## Web viewer

The viewer is the React app in `reactflow-spike/` (the same one the plugin shows):

```sh
npm install && (cd reactflow-spike && npm install)
npm start                       # http://127.0.0.1:8080  (PORT=... to change)
```

`npm start` builds the viewer (a few seconds; `NO_BUILD=1` serves the last build) and serves it with the diagrams. Open
`/?model=<name>` to pick a model (default `order-service`); `&debug` exposes `window.__viz` (used by `snapshot`). For
work on the viewer itself, `cd reactflow-spike && npm run dev` reloads on every edit (models from `npm start`).
`npm run build-site -- site [<repo dir>...]` builds a static site with the viewer and the diagrams of `models/` and of
the repos given (`<repo>/docs/architecture`); a `<service>.traces.json` next to a diagram (saved by the plugin, see
*Flow Trace*) is published with it as `models/<service>.traces.json`.

Tests of the viewer: `node --test 'reactflow-spike/src/**/*.test.js'` (its logic), `npm run map-smoke` and
`npm run trace-smoke` (the Service Map and the Flow Trace page in a headless Chrome; set `CHROME` if it is not found).

GitHub Actions (`.github/workflows/pages.yml`) checks the models, builds the plugin as version `0.2.<run number>` and,
on `main`, pushes the site to the `gh-pages` branch of the public repo [OctoOsmo/service-visualizer](https://github.com/OctoOsmo/service-visualizer)
(a deploy key in the `PAGES_DEPLOY_KEY` secret), whose GitHub Pages serve it: the viewer with the example model at [https://visualizer.osmosoft.app/](https://visualizer.osmosoft.app/) (`/rf/`,
where it used to be, redirects there), the Flow Trace example at `/trace/` (linked from the map's bar; `/trace.html?demo=1`, or `?demo=caret` as traced from the
caret) and the plugin repository
at `/plugin` (`scripts/plugin-repo.mjs` writes the page, the zip and `updatePlugins.xml`, kept for installs that added it as a
custom repository). It signs the plugin and publishes it to JetBrains Marketplace (secrets `CERTIFICATE_CHAIN`, `PRIVATE_KEY`,
`PRIVATE_KEY_PASSWORD`, `PUBLISH_TOKEN`). It also pushes the plugin's skill kit with
`skills-repo/` (README, `install.sh`) to the `main` branch of the public repo
[OctoOsmo/service-diagram-skills](https://github.com/OctoOsmo/service-diagram-skills) (deploy key in `SKILLS_DEPLOY_KEY`).

## Model

The source of truth is a [LikeC4](https://likec4.dev) model (C4 "architecture as code") in `models/*.c4`:
`specification.c4` holds the shared notation, `<service>.c4` one service. LikeC4 gives the IDE support
(JetBrains/VS Code plugins, validation, go-to-definition) and its own viewer (`npx likec4 start models`);
this project only renders it its own way.

Conventions the viewer reads (`lib/c4-model.mjs` converts the model into the JSON the renderer uses):

- The element of kind `service` is the big box; its children are the components
  (`controller | component | processor | listener | sender | scheduler | client | repository`), optionally grouped
  into `module` elements (a module's children are components; links go to components, never to a module).
  Neighbours are `system | queue | database | idp`. Neighbours of neighbours (a broker → queue) are included.
- `technology` is the caption, `summary` the one-line subtitle. In `description` the first paragraph is the text and
  lines starting with `- ` become the details list (the operations list for relationships). `metadata { source '…' }`
  points at the code.
- Relationship kind is the link type: `http | jms | sql | call | schedule | auth`. Tag `#authenticated` marks a call that
  carries a token. `auth` links connect an identity provider and the service itself: `idp -> service` checks callers,
  `service -> idp` issues tokens for outbound calls. With several providers in one direction, a call names its own
  with `metadata { idp '<id>' }`; a call checked without a provider (signature, API key) names its scheme with
  `metadata { auth 'HMAC signature' }`. `jms` between two components is a queue inside the service.
- Every `dynamic view` that touches the service is a flow: step titles are the steps, step `notes` add detail, and the
  relationships behind the steps are highlighted.
- Tag `#dead` on an element, relationship or dynamic view marks code that never runs; a flow through a `#dead`
  relationship is dead too. Say why in the `description`.

```sh
npm run validate                                      # LikeC4 syntax and semantics
npm run export -- order-service                # print the converted JSON
npm run lint-model -- order-service            # LikeC4 errors + readability conventions
npm run snapshot -- order-service /tmp/order-service     # PNGs: overview, components, details tiles, flows
```

`MODELS_DIR=<dir>` makes `export`, `lint-model` and `snapshot` read the `.c4` files from another folder,
e.g. a service repo's `docs/architecture`. There `lint-model` also warns about `source` paths that no longer exist
in the repo. `ONLY=overview,components,details,flows,<flowId>` limits which images `snapshot` renders.

`npm start` finds every diagram by itself: the folders in `MODELS_DIR` (`:`-separated), `docs/architecture/*.c4` in
every repo next to this one (`WORKSPACE`, default `..`), then `models/`. Click the service name in the top bar to
switch between them; `models/index.json` lists them, with an error entry for a folder whose model does not build.

The server builds `models/<service>.json` from the `.c4` files on request (re-parsed when a file changes), so edits
show up on reload.
A real `models/<name>.json` file, if present, is served as is.

The layout of the components is computed by ELK (layered); externals are placed in columns around the box. Left to right the map reads producers, the queues they write to, the service, then its outputs (queues, APIs, databases); systems reached only through another external sit a column further out.
`models/order-service.c4` is a made-up example (the order service of an online bookshop) and the reference model the
skills follow.

## License

MIT, see [LICENSE](LICENSE). The plugin bundles third-party npm packages under their own licenses (MIT, ISC, BSD-3-Clause,
Apache-2.0, and elkjs under EPL-2.0); `scripts/third-party-notices.mjs` lists them in the plugin as
`service-visualizer/THIRD-PARTY-NOTICES.txt`.
