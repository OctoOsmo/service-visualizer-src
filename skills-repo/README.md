# service-diagram skills

Agent skills that draw and maintain a zoomable "how this service works" diagram of one service: where data comes in,
how it is processed and where it goes. The diagram is a [LikeC4](https://likec4.dev) model kept in the service repo
(`docs/architecture/<service>.c4`); the [Service Visualizer](https://visualizer.osmosoft.app/) viewer
and its IntelliJ plugin render it.

| Skill | Use it to |
|---|---|
| `service-diagram` | draw a new diagram from the code |
| `service-diagram-update` | bring an existing diagram up to date with the code |
| `service-diagram-check` | lint a diagram, verify every fact against the code and fix it |

They work with Claude Code, GitHub Copilot CLI, Codex and Junie. Needs Node.js 18+ (for the model lint).

## Install

```sh
git clone https://github.com/OctoOsmo/service-diagram-skills.git ~/.service-diagram-skills
sh ~/.service-diagram-skills/install.sh
```

`install.sh` symlinks each skill into the skills folder of every agent you have (`~/.claude/skills`,
`~/.copilot/skills`, `~/.codex/skills`, `~/.junie/skills`). Skills of the same name from elsewhere are kept; pass
`--force` to replace them. Update with `git pull`.

Then ask the agent in a service repo: *"draw a service diagram of this service"*.

## What is here

```
skill/                     the skills (SKILL.md each; conventions.md: what goes on the diagram)
models/specification.c4    the shared notation, copied into the service repo next to the model
models/order-service.c4    a reference model
tools/lint-model.mjs       the model lint the skills run (npm run lint-model -- <service>)
```

This repo is published automatically from the Service Visualizer sources; changes made here are overwritten.
Screenshots of every zoom level (`npm run snapshot`) need the full sources; without them the check skill verifies the
model and the code only.

## View the diagram

- In IntelliJ IDEA: the [Service Visualizer plugin](https://plugins.jetbrains.com/plugin/36843-service-visualizer) shows the diagram of the open
  project and redraws it as you edit.
- In the browser: the [viewer](https://visualizer.osmosoft.app/) shows the example diagrams.

## License

MIT, see [LICENSE](LICENSE). `tools/lint-model.mjs` bundles npm packages under their own licenses, listed in
[THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
