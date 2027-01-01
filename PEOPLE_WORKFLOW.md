# People glossary production workflow

Start here for any chapter, including work returned by Dot, Cursor or GrokBot.
This is the routing guide for the shared production campaign as of 2026-12-25.
It supersedes older startup examples, extraction quotas and dated pilot instructions.
Keep the native validation, ownership, resource and release rules in the linked guides.

## Find your role first

- **Assigned worker** — use the supplied chapter tools and sealed assignment only.
  Continue at [Work the chapter](#work-the-chapter). Do not claim a second chapter,
  launch a batch, change branches or publish.
- **Asked to take over** — if the user has delegated coordination to you
  (for example, Dot continuing when Codex runs out), follow
  [Take over or hand back](#take-over-or-hand-back). No access to Codex chat is
  required. Do not start the older batch scripts to use spare capacity.
- **Current coordinator** — recover the shared state below before scheduling.
  Only one agent at a time controls dispatch, claims, integration and releases.
  The initial owner is People Glossary Production Orchestrator
  (`production-orchestrator`). A returning agent checks ownership too.
- **Anyone else** — preserve outputs and send their paths, hashes, chapter IDs,
  revisions, conversation handles and gaps to the current coordinator. If chat is
  unavailable, leave a unique handoff note in the shared host directory below.
  Do not launch work from an absent local job directory or a fresh GitHub clone.

## Recover before scheduling

From the shared repository root with Node 22+, run these read-only checks.

```sh
npm run people:disk:check
node scripts/check-people-master-sync.mjs
git status --short --branch --untracked-files=no
D=data/people/generated/completion/six-retained-16138862467/reset-week-owner-intake
python3 scripts/people-coordinator.py status
ls -lt "$D" | head -20
tail -5 "$D/dec20-1425-rolling-controller.jsonl"
```

1. On a failed check, keep active jobs and recovery intact. Follow
   [master sync](PEOPLE_MASTER_SYNC.md) or [resource recovery](LOCAL_DISK_STRATEGY.md).
   Only GitHub-only remote work qualifies for the disk exception in AGENTS.md.
   Never make a worktree per chapter or generate the global registry locally.
2. The directory above contains **ignored production-host state and executables**.
   A clean clone does not have them. If absent, return to the existing coordinator
   or the user for access to the existing production host. Do not create empty replacements. Check the actual
   controller process and lock, latest terminal receipts, provider handles and
   current shared ledger on `codex/people-work-queue` via
   `read-rolling-queue-snapshot.mjs`. A lock file alone does not prove liveness.
   Match the job, agent, revision, source and extraction hashes before continuing.
   A finished provider run still needs capture and native validation.
3. Reconcile outside returns **before spending**. Compare the working tree,
   accepted extraction state, editorial decisions, chapter-owner draft, provider
   conversation and live release. A master-only scan misses untracked results.
   Follow [the retained intake procedure](#retained-intake-on-the-production-host).
4. Recheck `python3 scripts/people-coordinator.py status` before every write to shared
   state, launch or release. If a different agent owns the role, stop at observation.
   Only the coordinator may refill through `start-locked-rolling-controller.py`
   with its current meter, seed, unused wave and matching standby manifest.
   Never invoke the underlying controller directly or replay an old launch line.
   Check current signed-in Cursor Grok and Other Models separately, additional usage
   off, zero on-demand charges, live transport, bounded lookup, release window and
   resource checks. GrokBot has its own allowance. A prior billing cycle's meter
   cannot authorize a launch. Use the controller's actual admission limit and
   [measured capacity](PEOPLE_REMOTE_CONCURRENCY.md), never a target as a quota.
   Refill disjoint scopes while hosted checks run. Avoid a second assignment
   against the same chapter, actor or overlapping canonical change.

## Cursor is the primary provider

Use Cursor Cloud for the main workload. Cursor's Grok and Other Models pools
both remain eligible when the separate Grok Bot desktop app is unavailable.
Do not wait for a desktop restart to run unrelated Cursor jobs.

When the desktop roster is unavailable, suspend new Grok Bot sends. Before
dispatching Cursor work, reconcile the shared ledger, host jobs, pending sends,
reservations and live Cursor statuses. Count outstanding and uncertain work
against the shared concurrency limit. Keep claims sticky and exclude conflicting
scopes and actors. An unavailable roster is never evidence of zero active jobs.
If the scheduler cannot bound outstanding work, report the specific missing
evidence and repair that inventory path. Never supply an empty roster as a
substitute. Verify the live Grok Bot roster before resuming that secondary lane.

## Take over or hand back

Run the recovery checks above on the production host first. Capacity exhaustion,
a silent chat or an expired meter alone does not end a process or transfer authority.
An explicit user request to continue in place of the unavailable coordinator is
sufficient delegation. Do not wait for a reply from an exhausted agent.

1. Establish an idle scheduling boundary. Confirm the previous agent has stopped
   issuing work and no timer, queued restart, release or canonical write can race
   you. Inspect the controller log, live processes, provider statuses and open PRs.
   Let an active controller drain. Never delete locks or reset claims. Remote
   workers may continue under their existing IDs. If ownership is unclear, observe
   and preserve results until the specific conflict is resolved.
2. Read the last handoff from `status`. Revision zero means no recorded transfer.
   Reconstruct missing context from the ledger and receipts, even after an abrupt
   stop. Write a private note using the template below. Fill in real values or
   explicit unknowns. Use file references for large inventories. Never copy secrets,
   chapter payloads or the repository into it.
3. Record the change on the same host. Use the exact previous owner and revision
   from status and a unique identifier for your session. The example assumes
   the first transfer to Dot. Replace the values on later transfers.

```sh
note=$(mktemp "$D/coordinator-note.XXXXXX")
# Fill "$note" with the handoff below before continuing.
python3 scripts/people-coordinator.py transfer production-orchestrator 0 dot-session-1 "$note"
python3 scripts/people-coordinator.py status
```

The helper takes the existing controller lock briefly, checks the expected owner
and revision, and atomically appends the note to the ignored
`$D/coordinator-history.json` history. A busy lock or stale revision stops the
transfer. Reinspect state before trying again. The record coordinates cooperating
agents on this host. It cannot stop an unrelated launcher on another machine,
authorize spending, or grant access to provider credentials.

4. Verify the returned revision and owner. Reconcile every in-flight or returned
   scope before refilling. Continue using the existing locked scheduler, provider
   handles and review boundaries. Never move a chapter claim just because the
   coordinator changed. Missing live account evidence blocks new spending.
   Capture and validate existing results where safe.
5. **Hand back** at the same idle boundary. Stop issuing new work, preserve active
   remote conversations and write a fresh note. For the example above, use
   `python3 scripts/people-coordinator.py transfer dot-session-1 1 production-orchestrator "$note"`
   with the new note path. Verify status and cease scheduling. Codex must read
   the new note and reconcile provider state before resuming. A reset does not
   automatically transfer control. If Dot itself stopped abruptly, the delegated
   successor uses the same takeover procedure with the latest observed revision.

### Handoff note template

```text
UTC time, outgoing and incoming session, delegation and reason
Host HEAD, remote master, ledger commit, sync and resource results
Last wave, manifest, controller state, timers and latest receipt paths
Live jobs by book/chapter, role, job/agent/run IDs, input hashes and checkpoint
Returned files, native checks, holds, unresolved overlaps and specific next step
Current pool readings with period and time, on-demand status, remaining limits
Open release PRs, checks, deployment, last verified live count and pending work
Next safe action, outstanding unknowns and what must not be repeated
```

## Work the chapter

Use [the owner protocol](PEOPLE_CHAPTER_OWNER_PROCESS.md) and
[completion rules](PEOPLE_CHAPTER_COMPLETION_RULES.md) at every starting point.

1. Resume the original owner with accepted partial work and exact outstanding gaps.
   For untouched work assign one capable reasoning owner the whole chapter.
   Group disjoint work for cloud dispatch. Each owner fetches its own successive
   pages, saves checkpoints and continues across page boundaries without a local
   model round trip. Use [bounded person lookup](PEOPLE_LOOKUP_API.md).
2. Check Chinese against both English fields, supply exact repairs, tag every
   supported person and mention, and record names, roles, relationships, dates,
   evidence and canonical links. Use approved labels. Record genuine uncertainty
   explicitly. Never guess or merge on a shared name alone.
3. Use `chapter_completeness` on resume and before every `chapter_finish`.
   Page through the gap IDs, correct them and check the latest revision again.
   Passing only establishes mechanical coverage. Read the source and exercise
   judgment. Report an unavailable tool to the host and follow the native checks.
4. One separate reviewer checks the frozen result including chronology and identity.
   Reuse compatible independent evidence through native composition. On failure
   send the owner a precise repair and recheck affected dependencies. Preserve
   unchanged decisions. Follow the [date circuit breaker](PEOPLE_DATE_AUDIT.md).
   Do not create a new full review layer to work around a format error.
5. The coordinator runs native validation, checks one accepted result per cohort,
   stages compatible certified chapters together and uses protected CI for master.
   Verify deployment, person pages, reciprocal links, search and progress. Keep KDP
   exports off the site. Count live nonempty chapters and reviewed zero-person
   chapters separately. Report staged work separately from both. Track elapsed
   time, retries, idle slots and both allowance deltas per verified release against
   [the throughput target](PEOPLE_THROUGHPUT_TARGET.md).

## Retained intake on the production host

For the December 24 Dot return, use the directory variable above. Inspect these
receipts without rerunning any provider.

```sh
jq '{mode, pending:(.noSpendScopes|length), upstream}' "$D/dot-dec24-scheduler-intake-checkpoint.json"
jq '.results | group_by(.next) | map({next:.[0].next, count:length})' "$D/dot-dec24-native-preview.json"
node --input-type=module -e "import {intakeHolds} from './$D/dot-intake-guard.mjs'; console.log(intakeHolds().size)"
```

The upstream manifest is `data/people/generated/dot-dec24-handoff.json`.
The preview checks original hashes and simulates the native repair path. Rerun
`node "$D/preview-dot-intake.mjs"` only against those original inputs.
A preview is neither application nor certification. Initial routing was as follows.

| Return | Coordinator action |
| --- | --- |
| 11 clean previews without an owner overlap | Apply reviewed changes at an owned idle boundary and validate the revised extraction. |
| 2 clean previews with an owner | Compose with the retained draft first. |
| 42 unresolved candidate previews | Inspect the exact new candidates from revised English. Use the native candidate dossier and focused dispositions, then revalidate. Preserve existing owners and all compatible decisions. |
| 6 ready extractions without an owner overlap | Continue from the accepted extraction into outstanding editorial work. |
| Old Book of Tang 192 | Preserve owner r166. Compare the 49 changed unit digests and reconcile evidence before composing. Never overwrite either draft or transfer approvals. |
| 9 incomplete reviews | Recover the original conversations and correct the specific failed or interrupted step. |

The rolling planner, controller and both launchers consult `dot-intake-guard.mjs`.
Only the coordinator may clear a scope after verifying the native reconciliation
receipt and correct next assignment. Atomically move that ID out of
`noSpendScopes` into `reconciled[book/chapter]` in the scheduler checkpoint with
`jobId`, `next`, `receipt` (stable path readable from the repository root) and
`sha256` (lowercase hex digest of that receipt). Recheck the guard before refill.
Preserve the original manifest. Never remove a hold solely because a file exists.
For later outside returns, register their own verified inventory before dispatch.
