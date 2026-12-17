# Service diagram conventions

Shared by the `service-diagram`, `service-diagram-update` and `service-diagram-check` skills. What a service diagram
contains and how the service-visualizer viewer reads the LikeC4 model.

## Picture

- **Completeness first.** Every input, output and processing path in the code is on the diagram; a big service gets
  modules, not a shorter story. Leave out only test helpers and pure plumbing (config classes, mappers, DTOs). When
  unsure whether something matters, it does.
- **Dead code is drawn, tagged `#dead`.** Code that exists but never runs (a sender nobody calls, a queue or endpoint
  that is configured but unused, a listener whose producer is gone, a job disabled in every environment) is exactly
  what the reader needs to find and delete. Model it like live code and tag it `#dead`: a whole component or neighbour
  that never runs, a link that never fires, and a flow for the path that would run (`#dead` view, after the live
  flows). The description says why, with evidence: `No caller of OrderReceivedSender.send() in the warehouse or the
  other repos of the team`. A component that is only partly dead stays live; tag only its dead links. Not seeing the
  other side (a consumer or caller outside the workspace) is not dead: draw it live and say so in the description.
  Model text never says "the workspace" (readers don't know which repos you had): name the repos you searched, or
  say which repo was not checked (`call-back not confirmed: the billing service repo was not checked`).
- **Neighbours** (`system | queue | database | idp`, up to ~22): every caller and every target found in the code. A queue
  between two parties is its own `queue` element. A neighbour of a neighbour (the producer behind a queue, the system
  behind a relay) is drawn next to it when they share a relationship; go no further than that. Merge only true
  look-alikes (several queues of one topic family → one `queue` element named after the pattern).
  The viewer puts a neighbour on the right if the service mostly calls it and on the left if it mostly calls the service;
  two-way neighbours are fine.
- **Identity providers** (`idp`): one element per provider that really authenticates something: the one that checks
  callers (Azure AD resource server, LDAP / AD form login, Keycloak) gets `idp -[auth]-> service`; the one the service
  takes tokens from for its own outbound calls gets `service -[auth]-> idp`. One provider can do both. Their titles
  appear on the lock badges and in the legend, so name the real thing: `Active Directory (LDAP)`, `Azure AD`. Signatures,
  API keys and basic auth are not an `idp`: tag the call `#authenticated` with `metadata { auth 'HMAC signature' }` (the
  badge shows that name instead of a provider).
  With more than one provider in a direction (Azure AD for internal calls, Keycloak for partner calls), every
  `#authenticated` call in that direction names its own: `metadata { idp 'keycloak' }` (lint warns otherwise).
- **Components**: one per meaningful class, grouping small helpers. Pick the kind by role: `controller` (HTTP in),
  `listener` (messages in), `scheduler` (timers), `component` or `processor` (logic), `sender` (messages out), `client`
  (HTTP out), `repository` (data access; usually one for all DAOs of a module).
  Up to ~14 components sit directly in the `service` element. Beyond that, group them into **modules**.
- **Modules** (`module`, children of the `service`; 3–8 of them, each with 2–9 components, ~45 components at most):
  one per business capability or pipeline stage (`Order intake`, `Payment`, `Fulfilment`), not per
  technical layer. Once there are modules, every component is inside one. When zoomed out the viewer shows a module as
  a card with its title, `summary` and component names; zooming in opens the components. A module is only a frame:
  links go to its components, never to the module itself. The viewer places modules on a grid, row by row in file
  order (about three per row), so order them along the main data path and keep modules that talk a lot next to each
  other. Shared plumbing (DAOs, generic clients, event publishers, mail) goes into one `platform`-style module rather
  than a repository per module.
  Only components are drawn: link to the component, never to something nested inside it.
- **Links**: kind `http | jms | sql` across the service boundary, `call` between components, `jms` between components
  when they hand off through a queue inside the service (name the queue in the title: `RouteAssigned (ROUTEASSIGNED)`),
  `schedule` from a scheduler, `auth` between an identity provider and the service element itself. Tag
  `#authenticated` on calls that carry a token.
  One link per pair and direction: merge the labels. Several components calling the same neighbour stack their labels
  next to it on the overview: if one class in the code owns that neighbour, link only that one; if several really do,
  keep them with short, distinct labels (more than ~6 per neighbour makes a tall stack). Kafka, SQS and similar go as `queue` + `jms` with the real
  technology in `technology`; S3, SFTP, SMTP mail and WebSocket pushes as `system` + `http` with the protocol in
  `technology`.
  A neighbour that both feeds a queue and reads the service's replies is drawn once: link the side that matters for
  the data path and name the other in the queue's description, rather than drawing a loop through the box.
- **Flows** (`dynamic view`): one per real end-to-end path of data, e.g. "order in → stored → sent on". Go through
  every entry point (listener, controller, scheduler, GUI screen) and give each business path it starts its own flow.
  There is no target count: the number of flows is whatever the service's business logic has, a handful or several
  dozen; never merge or drop real paths to hit a number, and never invent flows to fill one. Split by business
  meaning, not by class; merge only paths that are the same business process differing in technical detail. Order them by importance: the first six get keys 4–9 and stay visible in the top bar, the rest go into the
  "+N flows" menu (`[` / `]` step through all); dead flows go last. Aim for every component to be in at least one flow. A step `a -> b`
  must match an existing relationship in the same direction, otherwise it is not highlighted. Follow the data to where
  it ends: a step into a DAO / repository is followed by its step into the database (`repos -> db 'Written to …'`),
  otherwise the flow looks like it stops at the DAO layer (lint warns). A step's particles run the way of the call, so a
  read also needs the answer: `repos -> db 'Read …'` then `repos <- db 'The rows come back.'` (and on up to whoever
  uses them), otherwise a pure read looks like data flowing into the database. In general no flow may dead-end inside the
  service: every component a flow enters hands the data on (queue, external system, database), or, when it only
  answers (a mapper, a calculation, a cache read), shows the answer going back with a backward step
  `caller <- callee 'The DTO comes back.'` (it highlights the caller -> callee link).
  Likewise no flow starts out of nowhere: before a component sends anything on, an earlier step brings the data into
  it, back to a real origin (an external system or queue, users, a timer). Lint checks both ends in step order.

## Model

`VIZ/models/order-service.c4` is the reference model: read it and follow its shape. What the viewer reads:

| Field | Shows as | Keep it |
|---|---|---|
| title | name on the box / card | the class or system name, ≤ 26 chars on components: shorten long class names (`OspRouteDownloadService` → `Route download service`) and keep the exact class in `source` |
| `technology` | caption under a neighbour's name, next to the service name | short: `ActiveMQ queue`, `Integration API` |
| `summary` | subtitle of the service and of each card | ≤ 34 chars, what it does: `Orders → payment → shipping` |
| `description` first paragraph | text in the side panel | 1–2 sentences |
| `description` lines `- …` | bullet details on the card (details zoom) and in the panel; endpoints on a link | ≤ 7 facts that matter: rules, statuses, retries, timeouts, failures, metrics |
| `metadata { source '…' }` | source in the panel | path of the class, relative to the main source root; several: comma-separated, or a folder `allocation/` |
| module `summary` | line under the module title when zoomed out | ≤ 70 chars, what the stage does |
| relationship title | label on the arrow | ≤ 40 chars, what travels: `OrderReady`, `PUT /api/v1/x/{id}` |
| dynamic view `description` | text under the flow title in the panel | optional; for a `#dead` flow, why it never runs |
| dynamic view step | numbered step in the flow panel | a full sentence; `notes '…'` for failure handling or numbers |
| relationship `metadata { idp '<id>' }` | provider on the lock badge of an `#authenticated` call | needed only when several providers check callers or issue tokens |
| relationship `metadata { auth '<scheme>' }` | scheme on the lock badge of an `#authenticated` call | a call checked without an identity provider: `HMAC signature`, `API key` |
| tag `#dead` | red dashed, `✕ UNUSED` (element, link, flow) | code that exists but never runs; evidence in the description |

Syntax notes: ids are camelCase (no dashes); strings in `'…'`, multi-line in `'''…'''`; a tag goes first inside the
body (`{ #authenticated }`, `{ #dead … }`, `dynamic view x { #dead … }`); `views { view index { include * } }` is enough for the static views.

## Reading the code

Read `AGENTS.md`, `README`, the build file and the main config (`application.yml|properties`, `application.conf`,
`docker-compose*.yml`, deploy repo env if referenced). Then list, with file paths:

| What | Where to look (Java / Spring, Scala) |
|---|---|
| HTTP in | `@RestController`, `@*Mapping`, `RouterFunction`; akka-http `path`/`pathPrefix`, Play `conf/routes`, http4s `HttpRoutes`, tapir endpoints |
| Messages in | `@JmsListener`, `@KafkaListener`, `@RabbitListener`, `MessageListener`, `@SqsListener`; alpakka `JmsConsumer`, `Consumer.*Source` |
| Timers | `@Scheduled`, `ScheduledExecutorService`, Quartz; `system.scheduler`, `Source.tick`, cron config |
| HTTP out | `RestTemplate`, `RestClient`, `WebClient`, `@FeignClient`, `HttpClient`; sttp, `Http().singleRequest`, `WSClient` |
| Messages out | `JmsTemplate`, `KafkaTemplate`, `RabbitTemplate`; `JmsProducer`, `Producer.*Sink` |
| Data | `JdbcTemplate`, `JdbcClient`, JPA `Repository`, MyBatis; Slick, doobie, Quill; Mongo, Redis, S3 |
| Auth | `oauth2ResourceServer`, `spring.security.oauth2.*`, client-credentials token clients, Azure AD / Entra, Keycloak, API keys |
| Who calls it | not in this repo: grep the workspace (sibling repos, deploy repos, gateway / webhook configs) for the service name, its host, its URL paths and its client library / DTO names; skip build and test output (`--glob '!**/{build,target,out,dist,node_modules}/**'`). Then confirm each caller in its own code: see "Neighbours: read the other side" |

### Neighbours: read the other side

This repo shows only half of each neighbour link. Before a caller, a call-back or a "nobody calls it" goes on the
diagram, read the neighbour's code:

- **Find its repo.** The workspace holds only some repos. If the neighbour's repo is not there, search the Git host
  (`glab api` or `curl -H "PRIVATE-TOKEN: $GITLAB_TOKEN" https://<gitlab>/api/v4/...`): `projects?search=<app id or
  name>` for the repo, `projects/<id>/search?scope=blobs&search=<path or class>` for the call, and the artifact name
  of this service's client library (`<service>-client`) to find who depends on it. Shallow-clone what you need into a
  temp folder (`git clone --depth 1`), never into the workspace.
- **Confirm the call in code, not in config.** A deploy env var with this service's URL, a dependency on its client
  library, a test fixture or an old README is a lead, not evidence: find the line that makes the call and check that
  the value is actually read.
- **Find the actual path.** Callers often go through a relay (a webhook relay, a gateway, a queue)
  instead of calling directly. Draw the relay as the caller and add the `sender -> relay` neighbour link.
- **Check auth from both sides.** Match the caller's token (issuer, scope or app id) with what this service accepts.
  If they really differ, that is a finding to report, not a guess to draw.
- **Async replies.** A call answered with 200 and finished later (call-backs, internal webhooks) usually has a link
  back into this service. Look for it in the neighbour's code.
- If the other side still cannot be read, draw only what this repo proves and name the repo that was not checked.

Queue names, URLs, schedules, retries and timeouts usually sit in config: resolve them, do not write placeholder names.
Then trace what happens between each input and its outputs: validation, branching on status, state changes, error
handling (retry, DLQ, drop, log), async hand-offs, metrics. The facts most worth a detail line are the surprising ones:
defaults that kick in when a header or setting is missing, request-scoped or in-memory state, what is lost on restart,
calls that are not retried, errors that are swallowed.
