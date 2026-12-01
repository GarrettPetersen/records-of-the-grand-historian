# Grok Bot MCP Operations Runbook

This is the reproducible operator guide for the 24histories people-glossary Grok Bot
connector. Read [`GROKBOT_PEOPLE_LANE.md`](GROKBOT_PEOPLE_LANE.md) first for the shared
queue, extraction-quality, validation, and publication rules. This document covers only
the transport and host operations.

## What runs where

- Grok Bot performs inference using the separate allowance supplied by the Cursor
  subscription. This service never calls xAI or purchases model inference.
- `scripts/grokbot-mcp-server.mjs` runs on the local Mac and listens only on
  `127.0.0.1:3001`.
- A Cloudflare Tunnel publishes only that HTTP service at
  `https://grokbot-mcp.24histories.com`. There is no Worker, database, or hosted compute.
- The MCP process uses an isolated sparse clone at
  `~/.local/share/24histories-grokbot-mcp/repo`. It must never use a dirty developer
  checkout as `PEOPLE_REPO_ROOT`.
- Grok Bot either connects through a native custom-MCP configuration or through the
  dependency-free `24histories-people` CLI installed on its shared cloud computer.

The public hostname is not an open service. `/mcp` requires the durable bearer token;
write operations additionally require a signed claim token tied to the worker, chapter
fingerprint, and sealed chunk plan. Host and Origin checks are enforced. `/health` and
the client source are intentionally unauthenticated; neither exposes repository data or
credentials. The single-use `/bootstrap` route exists only while an owner-only bootstrap
file is present and otherwise returns 404.

## Repository components

| Component | Purpose |
| --- | --- |
| `scripts/grokbot-mcp-server.mjs` | Authenticated MCP HTTP endpoint and one-time bootstrap route |
| `scripts/lib/grokbot-mcp-bridge.mjs` | Shared-queue claims, sealed packets, validation, and GitHub publication |
| `scripts/grokbot-mcp-client.mjs` | Dependency-free CLI used on the Grok Bot computer |
| `scripts/create-grokbot-mcp-bootstrap.mjs` | Creates a non-overwriting, single-use installer secret |
| `scripts/run-grokbot-mcp-local.sh` | Loads local secrets and starts the loopback-only origin |
| `scripts/test-grokbot-mcp-server.mjs` | Auth, tool-surface, claim-token, and bootstrap tests |

The MCP tool surface is deliberately limited to `resume_or_claim`, `get_chunk`,
`submit_chunk`, `finalize_chapter`, and `worker_status`. It provides no shell, arbitrary
file access, source edits, claim release, editorial acceptance, or date-audit approval.

## Sealed downstream review artifacts

The same five operation names also transport host-prepared identity, editorial and
independent date-review packets. They do **not** accept decisions, approve dates,
edit source files, publish a chapter, or allocate another extraction for a review job.
The host retains the normal validators, ownership, reviewer-independence and publication
gates. A received report is `returned-awaiting-host`, with `qualityApproved:false` and
`published:false`, even after `finalize_chapter`.

The host prepares a version1 job with a unique `id`, existing stable `worker`,
`kind` (`identity-review`, `editorial-review` or `date-review`), book/chapter,
40-character `sourceRevision`, the **actual roster agent ID** in `reviewerAgentId`,
all `authorAgentIds`, complete `prompt`, sealed `packet`, report-envelope `draft`,
closed synchronous JSON `reportSchema`, and `hostOwnership` containing the existing
host worker, scope and SHA-256 of its ownership receipt. Registering a job does not
acquire, replace or release a campaign claim. Hold the existing host ownership and
check current sealed source inputs before preparing it. Keep the job at most256KiB.
The host CLI checks the live shared ledger for sticky extraction/date work first.

```sh
# Run the resource guard and register an owner-only JSON file in the existing service
# runtime's review directory. Use the existing runtime; never create another clone.
npm run people:disk:check
npm run people:grokbot:review-jobs -- register --file ABSOLUTE_JOB_JSON \
  --root EXISTING_SERVICE_REPO/data/people/generated/grokbot/review-jobs
```

Registration is exclusive and allows one pending review per worker. Preserve an
existing registration lock or partial artifact after a crash and inspect its recorded
owner; do not delete it to bypass recovery. Immutable signed tokens bind the exact
worker, job and scope. A pending review blocks fresh extraction, while an existing
sticky extraction remains resumable and takes precedence. Returned reviews do not
occupy an execution slot. Invalid review storage appears explicitly as `reviewsError`
in `worker_status`; it blocks reviews/fresh allocation but not sticky extraction
recovery. Do not ignore that error when accepting or dispatching a review.

```sh
# On the configured client, after the host has assigned this exact job:
24histories-people resume --worker grokbot-24 --review-job EXACT_JOB_ID
24histories-people get-chunk --claim-token SCOPED_TOKEN --chunk-id review
24histories-people submit-chunk --claim-token SCOPED_TOKEN --chunk-id review \
  --kind review --file COMPLETE_REPORT_JSON
24histories-people finalize --claim-token SCOPED_TOKEN
```

The report envelope has exactly `schemaVersion:1`, `jobId`, `packetSha256`,
`reviewer:{agentId,name}` and `result`. The result must pass the host-sealed schema.
A different already-saved report cannot overwrite the first; preserve and reconcile
it explicitly. This validates transport and shape only, never historical correctness.

For headless dispatch use the existing owner-only approved ticket manifest, adding
`kind:"sealed-review"` and `reviewJob:EXACT_JOB_ID`. It has one `review` chunk whose
packet/draft fingerprints come from the actual `get_chunk` response. The dispatcher
cross-checks the pending job's reviewer ID against the real durable-agent roster
before waking it and records that ID in the dispatch receipt. It checks app/renderer,
capacity and host readiness before reserving a send. Once prompt delivery starts,
uncertain sends still require explicit retry reconciliation; never auto-resend them.

**Host acceptance must cross-check the report reviewer against that actual dispatch
receipt, the original authors, current source/extraction fingerprints and the native
review schema. A self-reported reviewer ID is insufficient.** Export the exact saved
envelope and run normal host editorial/date/identity acceptance separately:

```sh
npm run people:grokbot:review-jobs -- export --worker grokbot-24 \
  --job EXACT_JOB_ID --output NEW_ENVELOPE_JSON \
  --root EXISTING_SERVICE_REPO/data/people/generated/grokbot/review-jobs
```

Existing installed cloud clients must receive the updated public client source before
using `--review-job` or `--kind review`. Download
`https://grokbot-mcp.24histories.com/grokbot-mcp-client.mjs` to the already-installed
client-code path; preserve the separate bearer-token file. Do not bootstrap or rotate
credentials merely to update this code. The bearer still goes only in the Authorization
header to the pinned HTTPS MCP endpoint for these five operations.

## Headless inference dispatcher

The MCP service is the data plane. `scripts/grokbot-headless-dispatch.mjs` is the local
inference control plane for Grok Bot 0.61.0 or newer on macOS. It drives Grok Bot's own
authenticated desktop renderer through Chrome DevTools Protocol DOM and input events,
not through Cursor SDK and not through screen coordinates. It selects each durable bot
by its stable `data-agent-id`, focuses the accessible prompt editor, inserts the campaign
prompt, and verifies that Grok Bot accepted it. The DevTools control socket is bound to
loopback, and the dispatcher refuses a non-loopback endpoint.

### Existing production host: orchestrator handoff

The production installation is a host service, not a capability attached to the Codex
orchestrator's current session. An incoming orchestrator does **not** need a Grok Bot MCP
tool in its own tool list and should not create claims on behalf of the bots. The installed
watchdog submits the standing prompt to each idle Grok Bot; that bot then uses its own
installed `24histories-people` client to resume or claim, process sealed chunks, validate,
and publish. The orchestrator observes the shared queue and resulting PRs.

There must be exactly one dispatcher owner. On this Mac that owner is the installed
`com.24histories.grokbot-headless` LaunchAgent. Do not also run
`people:grokbot:headless`, `people:grokbot:headless:once`, or another GUI automation loop
while the LaunchAgent is loaded. Likewise, only one orchestrator should run queue
reconciliation at a time; reconciliation is separate from the watchdog and is not needed
for every two-minute dispatch cycle.

From any checkout containing the headless scripts, an incoming orchestrator can perform
this read-only handoff check without reading or printing a credential:

```bash
launchctl print "gui/$(id -u)/com.24histories.grokbot-headless"
launchctl print "gui/$(id -u)/com.24histories.grokbot-mcp"
launchctl print "gui/$(id -u)/com.24histories.grokbot-tunnel"
lsof -nP -iTCP:9229 -sTCP:LISTEN
npm run people:grokbot:headless:probe
curl -fsS http://127.0.0.1:3001/health
curl -fsS https://grokbot-mcp.24histories.com/health
tail -n 100 "$HOME/.local/state/24histories-grokbot-headless/daemon.log"
tail -n 100 "$HOME/.local/state/24histories-grokbot-headless/daemon.error.log"
npm run people:queue:status
```

A healthy handoff has all three LaunchAgents running (headless, MCP origin, and tunnel),
port 9229 listening only on `127.0.0.1` or `::1`, `probe` reporting Grok Bot 0.61.0+
plus all twelve workers, and both health endpoints returning `"ok":true`. Public health
proves routing only; the queue status, bot reports, and published PRs prove useful work.
`Cycle complete: dispatched=0` is not by itself a fault: every worker may be running or
inside its ten-minute cooldown. Repeated cycle failures in `daemon.error.log`, a missing
worker in `probe`, or no queue/PR progress while workers appear idle requires recovery.

The installed plist embeds the absolute Node binary, script, and checkout paths that
existed when `people:grokbot:headless:install` ran. Inspect it with:

```bash
plutil -p "$HOME/Library/LaunchAgents/com.24histories.grokbot-headless.plist"
```

After moving the checkout, changing Node installations, or updating the dispatcher,
run `npm run people:grokbot:headless:install` from the intended reviewed checkout. The
installer rewrites the plist, safely reloads the service, and prints the log directory.

To deliberately pause dispatch without stopping in-flight Grok Bot turns, unload only
the headless LaunchAgent. Leave the MCP origin and tunnel running so active workers can
submit and finalize:

```bash
launchctl bootout "gui/$(id -u)/com.24histories.grokbot-headless"
```

Resume it from the existing plist with:

```bash
launchctl bootstrap "gui/$(id -u)" \
  "$HOME/Library/LaunchAgents/com.24histories.grokbot-headless.plist"
launchctl kickstart -k "gui/$(id -u)/com.24histories.grokbot-headless"
```

Use `people:grokbot:headless:once` only while the LaunchAgent is unloaded. Do not use
`--force` merely to increase throughput: it bypasses the running-state and cooldown
guards and can insert a duplicate campaign prompt into an active conversation. The
state file is only a local cooldown record, not queue truth; do not delete or edit it to
release work. Sticky ownership lives in the shared queue and is resumed by worker ID.

Launch Grok Bot with its local debugging socket enabled:

```sh
open -na "Grok Bot" --args \
  --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port=9229
```

Verify the control edge and all twelve durable workers, then run one dispatch cycle or
the continuous watchdog:

```sh
npm run people:grokbot:headless:probe
npm run people:grokbot:headless:once
npm run people:grokbot:headless
```

For the production host, install the per-user launch agent instead of keeping a shell
open:

```sh
npm run people:grokbot:headless:install
```

It starts at macOS login, keeps the watchdog alive, and relaunches Grok Bot with the
loopback-only debugging flags if the app is not running. Logs and dispatcher state live
under `~/.local/state/24histories-grokbot-headless/`. Remove it with
`npm run people:grokbot:headless:uninstall`.

The dispatcher defaults to **one active conversation**, not twelve. It still knows
the twelve stable worker identities, but it never wakes an idle worker to find work.
Before touching the renderer it requires an owner-only approved work manifest at
`~/.local/state/24histories-grokbot-headless/assignments.json` (or `--assignments FILE`).
Missing, empty or expired work means zero MCP calls, zero app launches and zero prompts.

The host creates tickets only for actual pending chunks on a centrally claimed chapter,
after applying the completion-first policy. A `ready` or `submitted` claim is completed
work, not a job to redispatch; it does not occupy a worker slot. The launcher itself
never calls `resume_or_claim` or creates a fresh claim. Existing sticky ownership and
sealed packet ceilings remain unchanged.

Each ticket has `id`, `worker`, `book`, `chapter`, `issuedAt`, `expiresAt`, a scoped
`claimToken`, and a nonempty `chunks` array. Each chunk has `id`, `packetFingerprint`
and `draftFingerprint`. The fingerprints are `inputFingerprint(sealed.packet)` and
`inputFingerprint(sealed.draft)` from `scripts/lib/grokbot-dispatch-work.mjs`, calculated
from the actual MCP `get_chunk` response. The manifest envelope is
`{"schemaVersion":1,"jobs":[...]}`. Tickets last at most one hour; expiration never
releases a sticky claim. Write the file atomically with mode0600, outside Git. Never
put the bearer credential in a ticket, prompt, state file or log. The scoped claim token
is separate from the bearer; do not print the work manifest either.

Before waking a worker, the dispatcher checks resources, calls authenticated MCP
`worker_status` through the repository MCP client, confirms the exact
`claimed` chapter, retrieves every assigned sealed chunk through `get_chunk`, and
checks its identity and input fingerprints. The client endpoint is pinned to
`https://grokbot-mcp.24histories.com/mcp`. The host loads only GROKBOT_MCP_AUTH_TOKEN from its owner-only repository .env
(or the inherited environment); it never sources other dotenv assignments. The
bearer goes only in the Authorization header to that pinned HTTPS endpoint.
Missing client/auth/service/schema/input data
fails before any prompt. Stale input or a finished/moved claim is not dispatched.
Resource checks repeat between chunk reads and immediately before waking a worker.
Only then may the existing loopback headless renderer driver deliver the exact job.
The worker processes only those chunks and reports accepted outputs; host finalization
uses the existing MCP validator/publisher and requires no extra inference agent.

Receipts are reserved on disk before sending a prompt. Completed or uncertain sends
are not automatically sent again, even if the cooldown expires or the ticket ID changes.
An operator must inspect the existing conversation/job before authorizing a retry:
set the next sequential `attempt`, `retryOf` to the prior job ID, and a `retryReason`.
Earlier receipts remain in history. There is no `--force` bypass. A cycle lock prevents
competing dispatchers. Connection failures back off to at least the normal polling
interval and up to fifteen minutes; they do not wake agents to diagnose the outage.

The launch agent remains disabled after the crash recovery. Do not enable it merely
because tests pass: host resource checks and real approved work must be ready first.
Installing it also checks host resources and now writes a one-conversation limit.
This remains local headless control with MCP for data; it is not a new inference tool
on the five-operation MCP surface. No Cursor SDK or screen-unlock requirement is added.

Fail-fast checks:

- Grok Bot must expose the 0.61.0+ renderer and its durable-agent sidebar.
- All twelve durable worker IDs must be present; missing or conflicting identities stop
  dispatch instead of silently reducing concurrency.
- The DevTools endpoint must be loopback-only.
- A missing worker button, prompt editor, focus failure, or unaccepted prompt fails the
  cycle loudly.
- Automatic app launch always binds DevTools to `127.0.0.1`; the launch agent contains
  no Grok Bot or MCP credential.

Run the offline controller tests with:

```sh
npm run people:grokbot:headless:self-test
```

## Prerequisites

- macOS on the always-on host. Apple Silicon uses native arm64 Node and `cloudflared`;
  Rosetta or Intel binaries are not required.
- Node.js 22 or newer, Git, GitHub CLI (`gh`), and `cloudflared` on `PATH`.
- `gh auth status` succeeds for an account that can read and write this repository.
- The GitHub credential has Contents read/write and Pull requests read/write permission.
- `24histories.com` is an active Cloudflare zone.

Install the native `cloudflared` package with `brew install cloudflared`. Cloudflare's
current locally-managed tunnel flow is `cloudflared tunnel login`, `tunnel create`,
`tunnel route dns`, and `tunnel --config ... run`.

## First-time host setup

All commands in this section run on the local Mac. Choose the reviewed ref containing
the connector. Until this feature reaches `master`, use
`codex/people-glossary-staging-v2`; after the milestone merge, use `master`:

```bash
export GROKBOT_MCP_REF=codex/people-glossary-staging-v2
export GROKBOT_MCP_RUNTIME_ROOT="$HOME/.local/share/24histories-grokbot-mcp"
mkdir -p "$GROKBOT_MCP_RUNTIME_ROOT/secrets" "$HOME/.local/state/24histories-grokbot-mcp"
chmod 700 "$GROKBOT_MCP_RUNTIME_ROOT" "$GROKBOT_MCP_RUNTIME_ROOT/secrets"
```

Run `npm run people:disk:check` in the host checkout first. Reuse the existing runtime
at the path below if provisioned; do not make another runtime when adding bots or
restarting the service. Never replace an existing directory to rerun setup: it may
contain credentials and incomplete chunks. The following clone command is first-time
provisioning only, not a worker-launch step. All bots share this single sparse clone.
The root files plus `data/` and `scripts/` are required; `public/` and full history are not:

```bash
git clone --depth 1 --filter=blob:none --sparse \
  --branch "$GROKBOT_MCP_REF" \
  https://github.com/GarrettPetersen/records-of-the-grand-historian \
  "$GROKBOT_MCP_RUNTIME_ROOT/repo"
git -C "$GROKBOT_MCP_RUNTIME_ROOT/repo" sparse-checkout set --cone data scripts
npm --prefix "$GROKBOT_MCP_RUNTIME_ROOT/repo" install
```

Generate independent 256-bit bearer and signing secrets. These files must never be
committed, uploaded, printed, or placed in a Bot conversation:

```bash
umask 077
openssl rand -hex 32 > "$GROKBOT_MCP_RUNTIME_ROOT/secrets/auth-token"
openssl rand -hex 32 > "$GROKBOT_MCP_RUNTIME_ROOT/secrets/claim-secret"
chmod 600 "$GROKBOT_MCP_RUNTIME_ROOT/secrets/auth-token" \
  "$GROKBOT_MCP_RUNTIME_ROOT/secrets/claim-secret"
```

`scripts/run-grokbot-mcp-local.sh` obtains the GitHub token from `gh auth token` each
time it starts. Do not copy a GitHub token into an environment file. Test the origin in
the foreground before installing services:

```bash
"$GROKBOT_MCP_RUNTIME_ROOT/repo/scripts/run-grokbot-mcp-local.sh"
```

From another terminal, `curl -fsS http://127.0.0.1:3001/health` must return JSON with
`"ok":true`. Stop the foreground process after this check.

## Create or recover the Cloudflare Tunnel

Authenticate interactively and create the named, locally-managed tunnel only if it does
not already exist:

```bash
cloudflared tunnel login
cloudflared tunnel list
cloudflared tunnel create 24histories-grokbot-mcp
cloudflared tunnel route dns 24histories-grokbot-mcp grokbot-mcp.24histories.com
```

The create command reports the tunnel UUID and creates its credential JSON. Write
`$GROKBOT_MCP_RUNTIME_ROOT/cloudflared.yml` with those exact values:

```yaml
tunnel: TUNNEL_UUID
credentials-file: /Users/YOU/.cloudflared/TUNNEL_UUID.json

ingress:
  - hostname: grokbot-mcp.24histories.com
    service: http://127.0.0.1:3001
  - service: http_status:404
```

The catch-all 404 rule is required. Validate and test it before installing the service:

```bash
cloudflared tunnel --config "$GROKBOT_MCP_RUNTIME_ROOT/cloudflared.yml" ingress validate
cloudflared tunnel --config "$GROKBOT_MCP_RUNTIME_ROOT/cloudflared.yml" run
```

Cloudflare documents that the tunnel credential JSON authenticates the tunnel and that
`cert.pem` is needed to create or change tunnels and DNS routes. Keep both out of Git.
The origin remains loopback-only; do not change `HOST` to `0.0.0.0` for this deployment.

## Install the macOS LaunchAgents

Use two per-user LaunchAgents so the origin and tunnel restart independently. Replace
`YOUR_HOME` below with the absolute home directory. The server's working directory and
script path should both point into the isolated runtime clone.

`~/Library/LaunchAgents/com.24histories.grokbot-mcp.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.24histories.grokbot-mcp</string>
  <key>ProgramArguments</key><array>
    <string>YOUR_HOME/.local/share/24histories-grokbot-mcp/repo/scripts/run-grokbot-mcp-local.sh</string>
  </array>
  <key>WorkingDirectory</key><string>YOUR_HOME/.local/share/24histories-grokbot-mcp/repo</string>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>YOUR_HOME/.local/state/24histories-grokbot-mcp/server.log</string>
  <key>StandardErrorPath</key><string>YOUR_HOME/.local/state/24histories-grokbot-mcp/server.log</string>
</dict></plist>
```

`~/Library/LaunchAgents/com.24histories.grokbot-tunnel.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.24histories.grokbot-tunnel</string>
  <key>ProgramArguments</key><array>
    <string>YOUR_CLOUDFLARED_BINARY</string><string>--config</string>
    <string>YOUR_HOME/.local/share/24histories-grokbot-mcp/cloudflared.yml</string>
    <string>tunnel</string><string>run</string>
  </array>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>YOUR_HOME/.local/state/24histories-grokbot-mcp/tunnel.log</string>
  <key>StandardErrorPath</key><string>YOUR_HOME/.local/state/24histories-grokbot-mcp/tunnel.log</string>
</dict></plist>
```

Validate and load them:

```bash
plutil -lint "$HOME/Library/LaunchAgents/com.24histories.grokbot-mcp.plist"
plutil -lint "$HOME/Library/LaunchAgents/com.24histories.grokbot-tunnel.plist"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.24histories.grokbot-mcp.plist"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.24histories.grokbot-tunnel.plist"
```

If a label is already loaded, use `launchctl bootout gui/$(id -u)/LABEL`, then bootstrap
its plist again. Do not use `sudo`; these are user agents and rely on the user's `gh`
authentication.

## Install or reconnect Grok Bot

Prefer a native custom MCP connector when the Grok Bot account exposes one:

- URL: `https://grokbot-mcp.24histories.com/mcp`
- Authentication: Bearer token from the local `secrets/auth-token` file
- Enabled tools: only the five tools listed above

If the account has no arbitrary custom-MCP installer, create a single-use bootstrap on
the Mac:

```bash
cd "$GROKBOT_MCP_RUNTIME_ROOT/repo"
npm run people:grokbot:mcp:bootstrap
```

The command prints one curl pipeline. Run it exactly once in one durable Grok Bot
computer's terminal. Durable bots may have separate computers even when they appear in
one desktop roster, so bootstrap and verify every stable worker independently. It
installs:

- `~/.local/bin/24histories-people` — a wrapper with mode `0700`;
- `~/.local/lib/24histories/grokbot-mcp-client.mjs` — the client with mode `0700`;
- `~/.config/24histories/grokbot-mcp-token` — the bearer token under `umask 077`.

The server deletes `bootstrap.json` before returning the installer, so the URL cannot be
reused. If the request fails before consumption, rerun the printed command. If it was
consumed but installation failed, create a new bootstrap. Delete a stale unconsumed
bootstrap with `rm "$GROKBOT_MCP_RUNTIME_ROOT/bootstrap.json"` only after confirming no
installation is in flight.

Approve only that exact one-time command. Do not create a permanent auto-approval rule
for arbitrary curl installation scripts from this hostname. Never paste the durable
bearer token or either host secret into chat.

The installed client retries transient network failures and HTTP 429/502/503/504
responses up to four times with bounded backoff. Tool errors, authentication failures,
validation errors, and other non-transient responses still fail immediately. The MCP
origin caches read-only queue snapshots briefly so concurrent chunk traffic does not run
a blocking Git fetch for every request; claim and publication mutations invalidate that
cache, and final publication always refreshes the ledger.

## Grok Bot operating procedure

Assign every concurrent Bot a stable ID matching `grokbot-[a-z0-9-]+`, for example
`grokbot-01`. A worker must finish or resume its sticky claim before receiving another.

### Credential-transmission authorization

The CLI keeps the durable bearer credential out of the prompt, terminal arguments, and
stdout, but every MCP call necessarily sends it in the HTTPS `Authorization` header to
the connector. An agent operating under computer-use confirmation rules correctly
treats that as credential transmission. Put this authorization in the **initial user
prompt** of every new Grok Bot conversation so the approved data and destination are
specific before the first MCP call:

```text
You are authorized to use the locally installed 24histories-people client. It may read
the locally stored 24 Histories MCP bearer credential and transmit it only as an HTTPS
Authorization header to https://grokbot-mcp.24histories.com/mcp, solely for the five
24 Histories people-glossary MCP operations. Never print, quote, copy, inspect, or send
that credential anywhere else. This authorization does not cover any other credential,
hostname, command, upload, or external action.
```

This authorizes the credential transmission without revealing the credential itself.
If a conversation began without that initial authorization, its policy may still require
an immediate confirmation before the first authenticated call. Approve that specific
transmission or start a new conversation with the authorization above; do not weaken the
MCP endpoint, place the token in chat, or add a broad terminal/curl auto-approval rule.

For a native connector, give the Bot the standing instruction in
[`GROKBOT_PEOPLE_LANE.md`](GROKBOT_PEOPLE_LANE.md). For the CLI fallback, use these exact
commands. Preserve `claimToken` from `resume` for all later calls:

```bash
24histories-people status --worker grokbot-01
24histories-people resume --worker grokbot-01
24histories-people get-chunk --claim-token CLAIM_TOKEN --chunk-id CHUNK_ID
24histories-people submit-chunk --claim-token CLAIM_TOKEN --chunk-id CHUNK_ID --file /absolute/path/output.json
24histories-people finalize --claim-token CLAIM_TOKEN
```

`resume` returns an existing sticky assignment before claiming fresh work. A deliberate
chapter may be requested with `--book BOOK --chapter NNN`; omit both for the calibrated
deadline-balanced allocator. Process chunks in the returned order and use only the
prompt, schema, packet, and draft returned by `get-chunk`. Validation failures are
expected to be repaired and resubmitted; they do not overwrite the last accepted chunk.
Stop after `finalize` returns the PR URL.

Do not ask the Bot to reveal its token file, run general shell commands, edit source
translations, release queue claims, accept date audits, or bypass validation. The claim
token can be retained in the active Bot conversation, but it is not a replacement for
the durable bearer token and cannot claim unrelated work.

## Health checks and daily operation

Run these without printing credentials:

```bash
launchctl print "gui/$(id -u)/com.24histories.grokbot-mcp"
launchctl print "gui/$(id -u)/com.24histories.grokbot-tunnel"
curl -fsS http://127.0.0.1:3001/health
curl -fsS https://grokbot-mcp.24histories.com/health
tail -n 100 "$HOME/.local/state/24histories-grokbot-mcp/server.log"
tail -n 100 "$HOME/.local/state/24histories-grokbot-mcp/tunnel.log"
```

The Mac must remain awake, logged in, and online while the user LaunchAgents serve work.
The screen may be locked: locking does not stop the MCP server or tunnel while the user
session remains logged in. It also does not block this headless dispatcher because the
dispatcher controls the live renderer through loopback DevTools rather than screen
coordinates. Traditional mouse/keyboard computer use may still require an unlocked
screen. Do not pause an MCP handoff merely because the screen is locked. A public health
response proves routing, not MCP authorization or queue health. Use an installed client's
`status --worker grokbot-NN` for an authenticated end-to-end check when operating inside
that worker's durable computer; never extract its bearer token for a host-side probe.

## Upgrade procedure

Never update the runtime clone while a chunk submission or finalization is in progress.
Commit and test connector changes in the development checkout first, then:

```bash
export GROKBOT_MCP_REF=codex/people-glossary-staging-v2
git -C "$GROKBOT_MCP_RUNTIME_ROOT/repo" fetch --depth 1 origin "$GROKBOT_MCP_REF"
git -C "$GROKBOT_MCP_RUNTIME_ROOT/repo" reset --hard FETCH_HEAD
npm --prefix "$GROKBOT_MCP_RUNTIME_ROOT/repo" install
launchctl kickstart -k "gui/$(id -u)/com.24histories.grokbot-mcp"
curl -fsS https://grokbot-mcp.24histories.com/health
```

The hard reset is safe only in this dedicated runtime clone. Never run it in a developer
checkout. Ignored `data/people/generated/grokbot/` recovery files survive the reset and
must not be deleted. The Grok Bot CLI downloads client updates only during bootstrap;
create a new one-time bootstrap when the client changes.

## Credential rotation

Rotate one credential at a time and verify the service before continuing.

Bearer token:

1. Replace `secrets/auth-token` atomically with a new `openssl rand -hex 32` value and
   mode `0600`.
2. Restart the MCP LaunchAgent.
3. Reinstall every Grok Bot client through a new single-use bootstrap, or update the
   native connector secret.
4. Confirm authenticated `status`; the old bearer token must now receive HTTP 401.

Claim-signing secret:

1. Wait until no Bot is between `resume` and `finalize`.
2. Replace `secrets/claim-secret` atomically and restart the MCP LaunchAgent.
3. Existing claim tokens are invalid. Each worker calls `resume` to obtain a new token
   for its unchanged sticky assignment.

GitHub credential: refresh `gh` authentication and restart the MCP LaunchAgent. Tunnel
credential: create or recover a Cloudflare tunnel credential JSON, update
`cloudflared.yml`, and restart only the tunnel LaunchAgent. Never reuse the MCP bearer or
claim-signing secret for GitHub or Cloudflare.

## Recover an exact response from the local transcript

The headless dispatcher records the receipt marker before sending. A job stays
reserved as `dispatching` until the exact user prompt appears in that worker's
local transcript. The acknowledged receipt records the request UUID. If it stays
at `dispatching`, reconcile the same receipt and worker before authorizing a
retry. An acknowledged prompt still requires a separate completed report check.

The roster last-text field is a preview and can show only the opening brace of
a complete structured response. Verify that the assigned worker has returned
to idle and record its exact terminal `lastActivityAt` in milliseconds. Capture
the response using the agent UUID and exact request UUID from the local transcript
or the exact `grokbot-N-TIMESTAMP` token from the dispatched prompt.

```sh
node scripts/capture-grokbot-transcript.mjs \
  --agent-id "$agent_uuid" --request-id "$request_uuid" \
  --response-timestamp "$terminal_activity_ms" --out "$new_private_receipt"
```

Use `--dispatch-receipt` in place of `--request-id` when the prompt has the
dispatch receipt line. The script reads the matching local replica and writes
a new private receipt with raw response text and digests. If the replica is
missing, the dispatch is ambiguous, or the terminal activity differs, capture
fails. Keep the existing assignment and investigate the same request before
retrying. Validate the recovered content and its exact artifact pins against
the assignment through the native review or submission path. The capture
itself records transport evidence.

## Failure recovery

- Headless LaunchAgent is absent: inspect the plist's embedded paths, then rerun
  `npm run people:grokbot:headless:install` from the intended reviewed checkout. Do not
  start an untracked second daemon in a shell.
- Port 9229 is absent: the dispatcher normally relaunches Grok Bot with loopback-only
  flags. If that fails, inspect `daemon.error.log`, confirm the user remains logged in,
  and run the documented `open -na` command. Never bind DevTools to a LAN address.
- `probe` reports a missing worker: restore or rename the durable Grok Bot agents so the
  roster is exactly `24 Histories Glossary 24` through `35`. Do not reduce the expected
  roster or silently dispatch fewer workers.
- Repeated prompts but no completed work: inspect the affected bot's last report and
  `people:queue:status`. Fix client/bootstrap, authentication, queue, or validation errors
  at their source. Do not use `--force`, delete cooldown state, or make empty claims.
- Local health fails: inspect `server.log`, check Node 22+, `gh auth status`, secret file
  presence/modes, and the runtime clone. The launcher fails loudly on missing state.
- Local health works but public health fails: inspect `tunnel.log`, run
  `cloudflared tunnel info 24histories-grokbot-mcp`, validate the ingress file, and check
  DNS. Do not expose port 3001 directly as a workaround.
- A worker reports that the Mac is locked: verify public health and authenticated
  `worker_status`. If they pass, tell the worker to use its locally installed
  `24histories-people` client; no unlock is needed. Unlock only for GUI automation.
- HTTP 401: reinstall or reconfigure the client after bearer rotation. Do not weaken
  authentication.
- HTTP 403: check the exact request Host and Origin allowlists. The production allowed
  host is `grokbot-mcp.24histories.com`.
- A Bot was interrupted: rerun `resume` with the same worker ID. Never release the sticky
  claim merely to obtain fresh work.
- A chunk is rejected: correct the reported validation defects and resubmit the whole
  chunk object. The last accepted version remains intact.
- Finalization fails: fix GitHub authentication or repository access, then call
  `finalize` again with the same claim token. Publication is designed to be idempotent.
- Runtime clone is lost: recreate it, reinstall dependencies, and resume each worker.
  Queue claims and sealed plans are stored remotely; locally accepted but unfinalized
  chunks are not, so preserve and back up the ignored Grok Bot recovery directory.

The direct attachment workflow in `GROKBOT_PEOPLE_LANE.md` is the emergency fallback.
Do not silently switch transport or mark a chapter accepted without its byte-count,
SHA-256, scoped validation, and shared-queue transition.

## Validation and release checklist

Before committing or deploying connector changes:

```bash
npm run people:grokbot:headless:self-test
npm run people:grokbot:mcp:self-test
npm run people:queue:self-test
zsh -n scripts/run-grokbot-mcp-local.sh
node --check scripts/grokbot-headless-dispatch.mjs
node --check scripts/install-grokbot-headless-launch-agent.mjs
node --check scripts/grokbot-mcp-server.mjs
node --check scripts/grokbot-mcp-client.mjs
node --check scripts/create-grokbot-mcp-bootstrap.mjs
```

Then verify all of the following:

- Git diff contains no bearer, claim-signing, GitHub, Cloudflare, tunnel-credential, or
  one-time bootstrap secret.
- The runtime origin binds to `127.0.0.1`, not a LAN or all-interface address.
- `/mcp` returns 401 without authorization and exposes exactly five tools when authorized.
- `/bootstrap` returns 404 unless an intentional single-use bootstrap is pending.
- Local and public health checks pass.
- An authenticated `worker_status` succeeds from the actual Grok Bot transport.
- Only the intended connector files are staged and pushed.

Cloudflare reference: [Create a locally-managed tunnel](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/create-local-tunnel/).
