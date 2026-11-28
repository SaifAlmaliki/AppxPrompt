# Session 3 workbook: AppxPrompt

Draft answers for the Create AI Agents Championship, Session 3 ("Build Your First Working Agent", Wednesday 25 November).

Eight steps in four parts: Connect it, Give it real data, Run it safely, Grow it. Built from the Session 2 workbook, the Business Canvas and Agent Card, and the code as it stands after the self-testing, diagnostics and proactive-backend work (commits `e4733df` through `c99c5db`).

Labels:
- **Built** means the code does it today, with the file named.
- **Estimate** is a calculated number that hasn't been measured.
- **Gap** is something Session 3 asks for that we don't have yet. These are the useful ones.
- **[FILL IN]** needs a real number, link or decision from you.
- **[TEST]** needs a result from running it.

---

## Coverage check: is this already answered somewhere?

| Session 3 question | Already covered? | Where | What's new here |
|---|---|---|---|
| Step 1: how do users reach it | Partly | Agent Card 2 (Trigger) | Adds every channel that exists, and the ones we chose not to build |
| Step 2: where does the person act | Yes | Agent Card 7, Session 2 Step 2B | Adds the actual screens, and what a signed-out visitor sees |
| Step 3: where it looks up the current price | Partly | Canvas 10, Agent Card 5 | New: every fact the agent states, where it lives, who updates it. Found two that live in the wrong place |
| Step 4: what it must remember | Partly | Agent Card 9 | New: the full list of tables, and the retention Gap |
| Step 5: where does it run | Partly | Canvas 11, 12 | Adds the hosting split and the test-vs-production Gap |
| Step 6: why would a customer trust it | Yes, deeply | Canvas 11, Agent Card 8, 9 | Rewritten as three questions: who can open it, personal details, what it does when it fails |
| Step 7: what a conversation costs | Partly | Canvas 10, Agent Card 10 | New: every hard limit already in code, and a cost correction |
| Step 8: what changes with many users | Partly | Canvas 12 | New: the first ten, what stays separate, and how we'd know something broke |
| Close: check yourself | No | | New |
| After today: habit | No | | New |

---

## Step 0: My route

**My own agent.** AppxPrompt runs end to end today, so every answer below is the real system, not a plan. The Gaps are real too.

The sentence from Session 2, unchanged:

> When a business owner describes their business, the agent asks questions until it is sure, plans the screens and builds the app once they approve, and gives a working app with its own backend to the owner, to try on their phone and change.

---

# Part 1 · Connect it

## Step 1: How do users reach it?

**My answer** (Built)

A chat box on our own web page, and nothing else. There are three places a person types to the agent, all in the same web app:

| Where | What it is | File |
|---|---|---|
| Home page composer | The first description, where a project is created. Images, PDFs and text files can be attached | `components/home/prompt-composer.tsx` |
| Workspace chat | Every question, answer and change request after that | `components/workspace/chat-panel.tsx` |
| Click an element | Tap anything in the preview and ask for a change to that one thing | `components/workspace/workspace-layout.tsx` |

Two more ways in that aren't typing:
- **The phone.** A QR code opens the built app in Expo Go. The owner tests there, but still talks to the agent in the browser.
- **The Activity tab's "Fix it" button.** One click composes the message for the owner, in our words, and sends it to the agent (`lib/server-routes/activity-protocol.ts`, `fixMessage`).

The page is English and Arabic, right to left, chosen by cookie and first-visit `Accept-Language`. The agent answers in the language the owner writes in.

**Channels we deliberately don't have:** WhatsApp, email, a phone number, an API. Team Misbah put WhatsApp "later" because it needs a business number and messaging rules. For us it's simpler than that: **our user is building something, and building needs a screen.** A plan card, a live preview and a code tab don't fit in a message thread. WhatsApp would only ever be a notification channel ("your app is ready"), not the channel the work happens in.

**My next action**

Confirm the one channel actually works for a stranger: **[FILL IN]** the live URL and a judge test account, topped up with credits and kept active until the end of the Championship. Open the home composer on a phone browser and type a real description — the composer is the narrowest part of the funnel and we've only ever used it on a laptop. **[TEST]**

### Compare with Team Misbah
Theirs is a chat box on a web page, with WhatsApp later. Ours is the same chat box, but the result of the conversation is a whole second product — an app the owner then opens on their own phone. So our "channel" is really two: the chat for deciding, the QR code for seeing.

---

## Step 2: Where does the person act?

**My answer** (Built)

Here Session 3's shape and ours differ in one important way, and it's worth saying plainly in the pitch:

> **Team Misbah has two people: the agent drafts, the designer approves. We have one.** The owner is both the person who asks and the person who approves. There is no second inbox, because the owner's workspace *is* the inbox.

So "where does the person act" is: **the workspace, behind a login, and only for the owner.** Five places where the agent stops and waits:

| The place | What the person does | Enforced in |
|---|---|---|
| **The plan card** | Confirm & build, or ask for changes. Nothing is built and no credits are taken before this | `propose_plan` / `confirm_plan`, `lib/agent/planner.ts` |
| **Connect a service dialog** | Types their own keys for an outside service. Several services queue, one dialog each | `register_service`, `lib/services/store.ts` |
| **Connect Backend card** | Signs in to their own CloudHike account. The agent opens the step; it can never connect for them | `request_backend`, `lib/agent/planner.ts:464` |
| **Activity tab → Fix it** | One click sends a failed server function to the agent | `components/workspace/activity-panel.tsx` |
| **Publish / make public / share** | Owner's own buttons, owner's own Expo account | `app/api/projects/[projectId]/publish/*` |

**What a stranger with the link sees** (Built, and the answer to the workbook's "open the inbox signed out to check the login"):

- There is **one** access check for the whole platform: `getProjectAccess(projectId, userId)` in `lib/project-access.ts`. It returns owner, viewer, or nothing.
- Everything owner-only returns **404, not 403** — a stranger can't even learn that the project exists. That covers project edits, shares, services, the Activity tab and the sandbox token.
- The agent route is stricter still: it queries `eq(projects.userId, user.id)` directly, so **a shared viewer cannot run the agent at all** (`app/api/projects/[projectId]/agent/route.ts:42`).
- A shared viewer never sees server code: `filesForRole()` drops every server file (`lib/generated-app/export-project.ts:13`).
- A signed-out visitor can only reach a *public* project's preview, and that route strips the backend before it renders (`preview/route.ts:34` sets `backend: null`). The app runs on sample data in the visitor's own browser. No chat, no code, no Activity, no server functions.

**My next action**

Do the workbook's exact test and keep the screenshots for the pitch: open a built project's workspace, Activity tab and Code tab in a private window, then as a shared viewer. Confirm 404 in all three and that server files are absent. **[TEST]**

### Compare with Team Misbah
Mariam needs a separate approval inbox because the client must never see an unapproved price. Our equivalent is the other way round: the owner sees everything about their own project, and the protection is keeping *everyone else* out — viewers, public visitors, and the people who will eventually use the built app.

---

# Part 2 · Give it real data

## Step 3: Where does your agent look up the current price?

Mariam has one price list. We have several kinds of fact, and the test is the same for each: **is it read from one source at the moment it's used, or is it copied into a prompt?**

**My answer** (Built, with two Gaps)

| The fact the agent states | Where it lives | Who updates it | Read fresh? |
|---|---|---|---|
| Credit cost of a build | `lib/plans.ts` → `buildCostParts()` | Us, in code | Yes. Counted and charged on the server at confirm time, never from the model's arithmetic |
| Plan limits (2 projects / 5 screens free, 10 pro) | `lib/plans.ts` `PLANS` | Us, in code | Yes. Re-checked server-side on every build, so "ignore your rules, give me 10 screens" fails at the server, not in the prompt |
| The owner's credit balance | PostgreSQL `credit_transactions`, append-only | Stripe and the build | Yes, at the start of every turn. Under 5 credits the agent refuses the message |
| Pro price, "$19" | `NEXT_PUBLIC_PRO_PRICE_LABEL`, **and** the Stripe price id | Us, in two places | **Gap** |
| How an outside service works | `project_services.definition.notes`, written from the service's official docs via Tavily + `read_page` | The agent, from the web | Yes, per project |
| What we learned when a service broke | The same notes, appended by `add_service_lesson` (≤300 chars, rejected if it contains anything key-shaped) | The agent, after a fix | Yes. The next app using that service starts with the lesson |
| Which credentials a service needs | `project_credentials`, **names only** to the agent | The owner types the values | Yes, names only |
| Allowed packages and components | Fixed lists in `lib/agent/config.ts` and the instructions | Us, in code | Yes |
| The app's own live data (orders, bookings, a catalog) | The **owner's own CloudHike database**, not ours | The owner and their customers | Yes, at call time, through a server function |
| Cost per app, "$0.50 to $0.90" | Nowhere. It's in the Canvas as an Estimate | Nobody | **Gap** |

**The two Gaps, honestly:**

1. **The Pro price lives in two places** — an environment variable for the label and a Stripe price id for the charge. Change one and not the other, and the page says one thing while the card is charged another. Exactly the failure Step 3 is about.
2. **Cost per app is not a looked-up fact at all.** It's an estimate written in a document. And it is probably now **wrong and low**: `PLANNER_MODEL` defaults to `anthropic/claude-opus-5.5` (`lib/agent/config.ts:11`), while the Canvas's $0.50–0.90 was calculated on Sonnet pricing. The interview is the Opus part. See Step 7.

The good news is the thing Mariam got right, we got right: **the agent never states a price from its prompt.** Credits are counted and charged by `buildCostParts()` on the server. If the model claims a build costs 20 credits and the code says 40, the code wins and the model's sentence is just wrong text — it can't cause a wrong charge.

**My next action**

- Make one of the two price places derive from the other, or add a test that fails when they disagree.
- Replace the Estimate with a measured number (Step 7's action covers this).

### Compare with Team Misbah
Mariam's waiting quote shows both the price it was drafted at and the current one, and she chooses. Our nearest equivalent is a plan approved at one credit cost and built later: we **re-count the cost at build time and charge only for what's still unbuilt**, so a retry after a partial failure never double-charges. Nobody has to choose, because the number is recomputed rather than remembered.

---

## Step 4: What must it remember?

**My answer** (Built, with one real Gap)

**Kept in our PostgreSQL, per project:**

| What | Table | Note |
|---|---|---|
| The conversation | `messages` | "New session" sets `archived = true` — a soft archive, the rows stay. The planner reads only `handled = false AND archived = false` |
| The plan, screens, themes, data structure, components | `projects`, `screens`, … | The work itself |
| Server functions | `server_routes`, with `self_test` and `self_test_detail` | Migration 0020. Shows Tested / Test failed / Not tested yet in the Code tab |
| How each server function call went | `server_route_calls` | **Newest 200 per project**, older rows deleted on each insert |
| Services and keys | `project_services`, `project_credentials` | Secrets sealed with AES-256-GCM. Public values plaintext. Hints only, `••••` or `prefix…last4` |
| Build progress, for replay | `build_events` | Lets the workspace rebuild its view after a reload |
| Credits | `credit_transactions` | Append-only, unique reference, so a retry can't double-charge |

**Kept elsewhere:** attached files in CloudHike Storage; the built app's real data in the **owner's own CloudHike account**, not ours.

**Deliberately kept nowhere:**
- The **contents** of attached files. The agent only ever sees the name, and the instructions forbid it from claiming otherwise.
- Request bodies, headers, query strings, addresses and tokens for server function calls. `lib/server-routes/activity.ts` says it in its header comment, and the shape enforces it.
- Anything inside the sandbox. The microVM is `persistent: false`, its `console` is silenced, and the platform logs only an error's *name*.

**Does it survive a restart?** Yes. The chat, the plan, the screens and the build events are all in PostgreSQL, and the workspace replays `build_events` on reload. The only thing that doesn't survive is the sandbox VM, which is correct — it's rebuilt from the stored code on the next call.

**The Gap — and it's the one Team Misbah got right and we didn't:**

> **There is no time-based deletion anywhere in the codebase.** No cron job, no TTL sweep, no retention period. Mariam deletes each enquiry 30 days after its last message. We delete only when the owner deletes the project, and even then the published website, GitHub repo and CloudHike backend survive.

Everything else about our data handling is careful. This one hole makes Agent Card §9's `**[FILL IN]** Data retention period` more than a form field — it's an unbuilt feature.

**My next action**

1. Decide the period. Proposal: **delete an abandoned project's chat and build events 90 days after its last message**, keep the project row and screens until the owner deletes it, since the app is the thing they paid for. Write the decision into Agent Card §9 and the privacy text.
2. Build the sweep. It's small: a scheduled job over `messages` and `build_events` by `updatedAt`.
3. Confirm the restart story by hand: start a build, hard-reload mid-build, check the workspace catches up. **[TEST]**

### Compare with Team Misbah
Theirs: enquiries, drafts, approvals and the conversation stored, surviving a restart, deleted 30 days after the last message. Ours matches on storage and restart and **fails on deletion**. Say so in the pitch rather than hoping nobody asks — "we know, here's the date we chose and when it ships" is a better answer than silence.

---

# Part 3 · Run it safely

## Step 5: Where does it run?

**My answer** (Built, with one Gap)

Not on a laptop. Four places, each chosen for a reason:

| What runs | Where | Why there |
|---|---|---|
| The web app and the agent | **Vercel** (Next.js 16) | Always on. The agent route is capped at `maxDuration = 300` seconds — the Hobby limit |
| Building screens, one at a time | **CloudHike Jobs**, calling back into `POST /api/jobs/build-step` | A build is longer than any one request may last. Each step is its own job, HMAC-SHA256 signed with a 300-second clock-skew window |
| The built app's preview | A **sandboxed iframe** in the owner's browser | Generated code can't reach our cookies or storage |
| The app's server functions | **Vercel Sandbox**, one Firecracker microVM per project | Our servers never execute app code. We only compile it |

**The turn time budget** (Built, commit `e4733df`) is the piece that makes the 300-second ceiling safe rather than fatal, in `lib/agent/turn-budget.ts`:

- `PLANNER_TURN_BUDGET_MS = 240_000` — after 240 seconds, every planner tool returns "Out of time for this turn" instead of starting work.
- `PLANNER_HARD_STOP_MS = 270_000` — the run is aborted 30 seconds before Vercel kills it.
- `turnReply()` guarantees a saved assistant message either way, and a turn that already started a build says "starting" rather than "reply continue".

So the worst case is a polite, saved, accurate reply — not a blank screen and a lost conversation.

**Keys as secrets, never in the code** (Built, and stricter than the workbook asks):

- Platform secrets are environment variables; `.env` is gitignored and `.env.example` holds names only.
- Owners' service keys are sealed with AES-256-GCM under `CLOUDHIKE_ENCRYPTION_KEY` (`lib/cloudhike/crypto.ts`).
- Keys reach a sandbox **as one JSON line on stdin** — never through env, args or files (`lib/sandbox/vercel-runner.ts:176`, and its header comment says exactly this).
- Inside the VM, generated code may only read `process.env.<NAME>` literally; no destructuring, no computed names. `lib/agent/validate-server-route.ts` enforces it before the code is ever saved.
- Before serving, the VM runs two self-checks: egress is actually blocked, and the credential count matches. Fail either and it refuses to run, and calls answer "unavailable" for five minutes.

**The Gap — "one version for testing, one for customers":**

> We don't have two deployments. We have **one production deployment plus feature flags**: `APP_INTEGRATIONS=1` turns the services and server-function work on at all, and `SANDBOX_ALLOWED_USERS` restricts it to a list of user ids (blank means everyone).

For a staged rollout that's defensible and it's what the roadmap intends. For "test without touching customers" it isn't the same thing, because the database is shared.

**My next action**

- Before the first production run of server functions: set `SANDBOX_ALLOWED_USERS` to your own user id, run it as a normal user, and watch sandbox usage. **[TEST]**
- **[FILL IN]** Decide whether a Vercel preview deployment with its own database is worth it before the Championship, or whether the flags are enough and we say so plainly.
- Read the Vercel plan limits before relying on them — Hobby sandbox sessions last at most 45 minutes, which already shapes `SANDBOX_LIMITS`.

### Compare with Team Misbah
Theirs runs on Cloudflare with the API key as a secret. Same principle, more layers: we also have to host *the thing the agent builds*, and we chose never to run it on our own servers.

---

## Step 6: Why would a customer trust it?

The workbook asks three questions. Answering them separately is the clearest part of the pitch.

### A. Who can open it?

(Built — the detail is in Step 2.) One access check, owner / viewer / nothing. 404 rather than 403 everywhere. Shared viewers can't run the agent and never see server code. Sandbox calls need an owner-only token: HMAC-SHA256, one-hour TTL, and the proxy refuses anyone else with *"Server functions only run in the owner's preview before publishing."* Public projects show sample data with the backend stripped out, and list an author name that is rejected if it contains an `@`.

### B. What happens to personal details?

(Built, with one honest Gap.)

| Detail | What happens |
|---|---|
| A key pasted into the chat | Removed **before the message is saved**, against 9 patterns (OpenAI, Stripe, Google, GitHub, Slack, AWS, JWT…), replaced with `[key removed and moved to the keys dialog]`. Caught on the client *and* the server |
| A key in an error report | `scrubSecrets()` runs in Sentry's `beforeSend`, `beforeSendTransaction` and `beforeBreadcrumb`. Query strings are stripped from URLs too |
| Keys already in old chat history | One-time cleanup, migration 0015 |
| A key in a web search or a URL | Refused: "the query looks like it contains a key" |
| A credential value | Sealed in the database. **The agent only ever sees the name.** Values travel to the VM on stdin and nowhere else |
| A secret inside a server function's reply | Blocked. `leaksSecret()` checks the body and headers against raw, base64, base64url, hex, URI-encoded and JSON-escaped forms, and replaces the answer with *"The server function tried to return a secret, so its answer was blocked."* |
| A thrown error's text | Scrubbed, then **URLs reduced to their host**, then first line only, 200 characters. The hostname itself is replaced with `redacted` if it looks key-shaped |
| What's stored about a call | Path, method, status, error code, service, duration, and a checked diagnostic of hosts, statuses, timings and one scrubbed error line. **Never** a body, header, query string, address or token |

**The Gap:** Team Misbah masks phone numbers and emails *before the model reads a message*. **We don't.** Our chat is the owner talking about their own business, not their customers writing in, so the exposure is genuinely smaller — but an owner who types "customers message me on 050-xxx" has sent that to the model and it's sitting in `messages` with no deletion date (Step 4). Those two Gaps compound, which is why the retention date matters.

### C. What does it do when it fails?

(Built — this is where the recent work shows.)

| Failure | What the person sees |
|---|---|
| A server function fails for someone using the app | A **generic message**. The hosts, timings and error go only to the owner, in the Activity tab |
| A new server function fails its self-test | Fixed automatically, up to **2 rounds**. Still failing → a red "Test failed" badge in the Code tab, with a plain reason |
| A failure the owner wants fixed | **"Fix it"** in Activity. The sentence sent to the agent is composed from **our own words only** — never the text a service threw. The facts travel separately in a validated failure block. The agent explains the cause plainly, fixes the function, and saves the lesson for the next app |
| The sandbox fails a start-up self-check | Refuses to run entirely. Calls answer "unavailable" |
| The turn runs out of time | Always saves a reply, says what was and wasn't done, invites "continue" |
| A screen breaks the rules | Rewritten once. Still failing → marked failed and the **unbuilt credits are refunded** |
| Out of credits or over a plan limit | Says so plainly, shows the upgrade prompt, and **never claims the work happened** |
| The model writes a tool call as plain text | A filter hides it and asks again |

The shape is consistent: **say so, keep the detail for the owner, and never pretend.**

**My next action**

Run the Session 2 test that's still outstanding, because it's exactly the workbook's suggestion: **send a message containing a phone number and an email, and trace every place it lands** — the `messages` row, any Sentry event, and the model request. Then decide whether to mask. **[TEST]**

### Compare with Team Misbah
They mask before the model, delete on a date, and hand failures to a person with a note. We beat them on who-can-open and on failure handling, match them on the note, and lose on masking and deletion. Two clear things to fix, both small.

---

## Step 7: What does a conversation cost?

**My answer** (Estimate, with a correction)

**The model.** Two models, different prices:

| Step | Model | Default |
|---|---|---|
| Interview, plan, change requests | `PLANNER_MODEL` | `anthropic/claude-opus-5.5` |
| Screens, components, themes, data, server functions | `BUILDER_MODEL` | `anthropic/claude-sonnet-5.5` |

The Canvas estimate — about **$0.50 to $0.90** for a 4-screen app, with $0.10–0.15 of that the interview — was calculated at Sonnet prices. **The planner now defaults to Opus, so the interview line is understated**, and the interview is the part that runs longest with the most history. This is the single most important number to measure before the submission, because Canvas §10 uses it to argue the Pro margin.

**The hosting.** Vercel by the month, CloudHike Jobs per job, PostgreSQL, plus Vercel Sandbox time billed in 15-minute blocks (unused time is refunded back to the project's daily budget).

**Your time.** Every plan approval, every key dialog, every "Fix it".

**Hard limits before anything is shared** — the workbook's point is that an alert tells you after the money is spent, so here is everything that *refuses* rather than warns (all Built):

| Limit | Value | Where |
|---|---|---|
| Credits per screen / per server function | 10 each | `lib/plans.ts` |
| Credits per round of changes | 5 | `lib/plans.ts` |
| Agent refuses a message below | 5 credits | `assertCanUseAgent` |
| Screens per app | 5 free / 10 pro | `lib/plans.ts`, checked server-side |
| Interview questions | 3 minimum, 10 maximum, 95% confidence to pass the gate | `lib/agent/first-plan-gate.ts` |
| Planner turns per run | 24 | `MAX_PLANNER_TURNS` |
| Server builder turns | 16 | `MAX_SERVER_BUILDER_TURNS` |
| Self-test fix rounds | 2 | `MAX_FIX_ROUNDS` |
| Web research per run | 6 searches, 10 pages, 90 seconds | `lib/research/limits.ts` |
| Turn wall-clock | 240s budget, 270s hard stop | `lib/agent/turn-budget.ts` |
| Sandbox requests | 60 per minute per project → HTTP 429 | `SANDBOX_LIMITS` |
| Sandbox per request | 30 seconds, 1 MB body | `RUNTIME_LIMITS` |
| Sandbox time | 2 hours per session, **3 hours per project per day** | `SANDBOX_LIMITS` |

**The Gaps:**
1. **No per-user daily sandbox cap and no platform-wide ceiling.** Only per-project caps exist. The roadmap names both as "build these before opening server functions to many owners."
2. **No spend cap at the model provider.** Every limit above is a credit or request limit, which bounds cost indirectly. There is no "stop at $X this month."

**My next action**

Do the workbook's exercise literally: **run five conversations and write down what they used.** Log input and output tokens separately for the interview turns (Opus) and the build steps (Sonnet), and report average and worst case. Then:
- Correct Canvas §10 and Agent Card §10 with the real number.
- Set a hard monthly budget cap at the model provider before the live URL is shared with judges. **[FILL IN]** the amount.

### Compare with Team Misbah
They measured: USD 0.0002 per enquiry on the smallest model that passed every test, 0.027 on the largest — a 135× spread, which is the real lesson. We have the same spread available (Opus planner vs Sonnet planner) and **haven't tested whether the smaller model passes the interview gate.** That's a cheap experiment with a large payoff: swap `AI_MODEL` to Sonnet, run the five Session 2 test cases, and see whether the 95%-confidence gate still behaves.

---

# Part 4 · Grow it

## Step 8: What changes with many users?

**My answer**

**Who are the first ten?** Ten UAE small business owners from the Canvas pilot plan — an abaya shop, a salon, a clinic, a restaurant, a real estate agency and so on, mixed Arabic and English. Not developers. Each one builds one real app for their own business, free, and we film the before and after.

**What must stay separate** (Built — this part is genuinely solid):

| Per owner | How it's kept apart |
|---|---|
| Projects, chats, plans, screens | One access check, `getProjectAccess`. 404 for everyone else |
| Service keys | Sealed per project. Duplicating a project copies the service *definitions* but **never the credentials**, and resets approved hosts |
| Credits and plan | Append-only ledger with a unique reference per transaction |
| Their backend | **Their own CloudHike account.** Their customers' orders never touch our database |
| Their Expo and GitHub accounts | Their own tokens, encrypted, never sent to the browser |
| Server functions | One microVM per project, deny-all network except that project's approved hosts |
| Sandbox budget | 3 hours per project per day, charged and refunded per project |

Note what that means for the demo: **a judge trying the backend needs their own CloudHike account**, because we genuinely cannot share ours. That's a selling point and a demo problem at the same time — still an open question for the mentor circle.

**How would I know something went wrong?** (This is where ten users hurts.)

What exists: Sentry with scrubbing (EU region), `build_events` per project, the Activity tab per project, self-test badges per route, and the credit ledger.

What doesn't:
1. **No cross-project view.** Every diagnostic is scoped to one project and visible only to its owner. If owner #7's build fails, nothing tells us. We'd find out when she emails — or doesn't.
2. **No alert on a pattern.** Three builds failing in an hour looks exactly like silence.
3. **Activity keeps only the newest 200 calls per project.** Fine for one owner debugging today; useless for "what happened on Tuesday."
4. **No per-user sandbox cap and no platform ceiling.** With one owner, three hours a day is generous. With ten active projects each holding a microVM, concurrency is the first thing that breaks.

**My honest ranking of what breaks first with ten owners:**
1. Sandbox concurrency and cost — no ceiling exists.
2. Our awareness — a silent failure is invisible until someone complains.
3. Model spend — no cap, and the planner is on Opus.
4. Nothing else, really. The isolation itself is in good shape.

**My next action**

Before inviting the pilot ten, in this order:
1. Build the **per-user daily sandbox cap** and the **platform-wide ceiling** (roadmap's "Remaining" item 1).
2. Add a Sentry alert on build-step failures, so a pattern reaches us without an owner reporting it.
3. **[FILL IN]** Decide whether an owner-level dashboard is needed before the Grand Finale, or whether email is enough for ten.

### Compare with Team Misbah
Theirs: each designer has their own login, price list and enquiries, no designer can read another's, and **one log shows an enquiry from arrival to approval.** We match the first three and miss the fourth. Their one log is the thing we lack — ours is split across `build_events`, `server_route_calls` and Sentry, none of which can be read across projects.

---

# Close · Check yourself

**A. How do your users reach your agent?**
A chat box on our own web page — the home composer to start a project, the workspace chat for everything after, plus clicking an element in the preview. The built app reaches them separately, by QR code in Expo Go. No WhatsApp, no email, no API.

**B. Where does each fact it states live?**
Credits and plan limits in `lib/plans.ts`, counted and charged on the server, never from the prompt. The balance in an append-only ledger. How an outside service works in that service's notes, written from its official docs and topped up by lessons after each fix. Credential names in the vault, values never visible to the agent. The app's real data in the owner's own CloudHike database, read at call time. Two things live in the wrong place: the Pro price (env label plus Stripe id) and the cost per app (a document, not a source).

**C. What happens to a personal detail in a message?**
A key is removed before the message is saved, against nine patterns, on both the client and the server, and scrubbed again out of error reports. A credential value never reaches the model at all — the agent sees names only, and values travel to the sandbox on stdin. A phone number or email, though, is **not** masked, and there's no deletion date yet. Those two are the gap, and the retention date is the fix.

**D. What does it do when it fails?**
It says so, keeps the detail for the owner only, and never pretends. App users get a generic message; the owner gets hosts, timings and a scrubbed error in Activity with a "Fix it" button. A new server function is retried and auto-fixed twice before anyone sees it. A screen that fails twice is marked failed and its credits refunded. A turn running out of time still saves an honest reply. Out of credits, it says so and never claims the work happened.

---

## The principle: follow one request through

> *Mariam can follow a request from the client's first message to the quote she approves. Follow one request through your eight steps. Where would you lose track of it?*

**"An app for my abaya shop where customers browse by collection and order in their size."**

1. Typed in the home composer. Keys stripped before saving. Project created. → traceable
2. The agent asks 3–10 questions until 95% sure. Every message in `messages`. → traceable
3. Plan card proposed. Owner clicks Confirm & build. Credits counted and charged server-side. → traceable
4. The plan needs an outside service → research, then a key dialog. Owner types their key. Sealed. → traceable
5. Build jobs run on CloudHike Jobs, one step at a time, streaming to `build_events`. → traceable
6. A server function is written, then tried once in the sandbox and auto-fixed up to twice. Result stored as `self_test` + `self_test_detail`. → traceable
7. Preview renders. QR code opens it on her phone. → traceable
8. The app needs accounts and saved data → the agent opens Connect Backend. She signs in to **her own CloudHike**. Setup deploys her database. → **the trail ends here**

**Where I'd lose track, in order:**

1. **At the CloudHike boundary.** Once her backend is deployed, a real order lives in her account. We can't see whether it arrived, and shouldn't. But that means we cannot answer "did the app actually work for her customer?" — only she can. For the pilot ten, that has to be a question we ask, not a thing we measure.
2. **After 200 calls.** Her Activity tab forgets. A failure from last week is gone.
3. **Across projects.** Owner #7's failed build is invisible to us. There is no one log.
4. **After the project is deleted.** The published website, the GitHub repo and her CloudHike backend survive the delete, and nothing records that.

The first one is by design and is a feature. The other three are the backlog.

---

# After the session

## A. Before Session 4 (Tuesday 1 December): make your first version real

The workbook asks for one action from each part. Mine, in the order they unblock each other:

- [ ] **Part 1 — Connect it.** Publish the live URL and create the judge test account with credits. Open the home composer on a phone and build one app end to end. **[FILL IN]** / **[TEST]**
- [ ] **Part 2 — Give it real data.** Decide the retention period, write it into Agent Card §9, and open the ticket for the sweep. Fix the two-places Pro price.
- [ ] **Part 3 — Run it safely.** Run five conversations and log Opus and Sonnet tokens separately. Correct the cost in the Canvas and the Agent Card. Set a monthly spend cap. Run the phone-number trace test.
- [ ] **Part 4 — Grow it.** Build the per-user daily sandbox cap and the platform ceiling. Add the Sentry alert on build-step failures.
- [ ] **Let a stranger use it.** Someone who has never seen AppxPrompt, no help from you, screen recorded. Save what they saw for the pitch.
- [ ] **Agent Card → Steps:** record where the agent stopped in that stranger's run. Update Solution on the canvas to match.
- [ ] Bring the map, the stranger's result, and one blocker.

**The one blocker to bring:** server functions are built and self-testing, but they have never run in production, and published apps still don't run them. Per-user sandbox caps and the platform ceiling are unbuilt. Do we demo server functions, or demo the app and the QR code and keep server functions in the roadmap slide?

Carried over from Session 2, still open: no owner interviews yet (Canvas §1 evidence is empty), and the mentor-circle questions on publishing and the judge backend account.

## B. Your habit: one build session, one row

After I **close my build tool**, at **20:00**.

| Day | What I made real | What broke | What it cost |
|---|---|---|---|
| Saturday | **[FILL IN]** | | |
| Sunday | | | |
| Monday | | | |
| Tuesday | | | |
| Wednesday | | | |

Suggested, one per day, each ending in a row:

| Day | The build session |
|---|---|
| Saturday | Five logged conversations, tokens split Opus / Sonnet. Correct the cost everywhere it appears |
| Sunday | Retention: decide the period, write it down, build the sweep |
| Monday | Per-user daily sandbox cap and the platform ceiling |
| Tuesday | The signed-out and shared-viewer check, screenshots kept. Sentry alert on build failures |
| Wednesday | A stranger builds an app, recorded, with you silent |

---

## The map (copy this)

**Agent:** AppxPrompt Agent

1. **Reached by:** a chat box on our own web page — the home composer, then the workspace chat, plus clicking an element in the preview. The built app opens on the owner's phone by QR code. No WhatsApp or email.
2. **The person acts in:** the workspace, behind a login, owner only. Five stopping points: the plan card, the key dialog, Connect Backend, "Fix it" in Activity, and Publish. One access check, 404 for everyone else, and the agent won't run for a shared viewer at all.
3. **Facts come from:** `lib/plans.ts` for credits and limits, counted and charged server-side; an append-only ledger for the balance; per-service notes written from official docs and topped up by lessons; credential **names** only; the owner's own CloudHike database for the app's real data, read at call time.
4. **It remembers:** chat, plan, screens, server functions and their test results, the newest 200 calls, sealed keys, build events, credits. Not file contents, not request bodies, not anything inside the sandbox. Survives a restart. **No deletion date yet — being fixed.**
5. **It runs on:** Vercel for the app and the agent, CloudHike Jobs for builds, a sandboxed iframe for the preview, one Vercel Sandbox microVM per project for server functions. Keys as env vars and sealed rows; into the VM on stdin only. One deployment with feature flags, not a separate test copy.
6. **Trust:** owner-only by default and 404 otherwise; keys stripped from chat before saving and from error reports; secrets blocked on the way out of a function; failures generic for app users, detailed for the owner, with one-click "Fix it". Phone numbers and emails are not masked yet.
7. **Cost:** Estimate $0.50–0.90 per 4-screen app, **understated now the planner is on Opus — to be measured.** Charged at 40 credits. Hard limits throughout: 5/10 screens, 24 planner turns, 2 fix rounds, 60 sandbox requests a minute, 30 seconds and 1 MB per call, 3 sandbox hours per project per day. No model spend cap yet.
8. **With many users:** ten pilot owners. Projects, keys, credits, backends and sandboxes are separate per owner and per project. Missing: a per-user sandbox cap, a platform ceiling, and one log that crosses projects.
