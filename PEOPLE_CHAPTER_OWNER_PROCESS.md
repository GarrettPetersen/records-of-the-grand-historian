# Any chapter: one owner, one complete submission

This is the default at every level of completeness: untouched, partially extracted,
translated/repaired, independently audited, partly identity-reviewed, or awaiting
publication. Completion state is an input to one workflow, not a choice of pipelines.
Adopt at an idle boundary without interrupting existing jobs or erasing their holds.

The host inventories existing source, drafts, chunks, repairs, reviewer reports,
identity decisions, publication receipts and retained conversations with their hashes
and provenance. Mark each component current, partial, stale, held or missing. A stale
approval is reusable evidence rather than a current approval. Resume the existing
owner where possible; if an explicit ownership transfer is needed, give one successor
a compact handoff and every relevant artifact without copying the repository.

The owner closes only missing work and the actual dependency closure of changes.
Do not re-extract a completed chapter, repeat unchanged source review, discard a
partial chunk, or commission a fresh audit merely because the chapter entered this
workflow. Normalize mechanical legacy-format differences on the host, retaining the
original evidence. Resolve genuine contradictions rather than relabeling them.

The host supplies one work order containing the full Chinese chapter, both English
fields, the completion-state inventory and partial work, approved labels, existing
canonical people lookup, exact source revision and small recording tools. One capable
reasoning agent owns the same conversation until
the complete chapter is ready: source/translation corrections, every person and
mention, names, relationships, supported chronology, canonical memberships and explicit
uncertainty. No separate extraction, editorial, date-repair or identity-author agents.

Give each Cursor owner the whole chapter in one work order. The worker fetches
successive pages itself and stays in the run through native validation and
`chapter_finish`. Use the same approach for the independent reviewer of the
frozen candidate. Record validated progress as the worker goes. When a provider
limit, missing tool or substantive evidence issue stops it, continue the same
worker from the exact checkpoint. Codex reads the compact cohort receipt,
spot-checks accepted work and investigates failed gates. An ordinary page
boundary needs no Codex prompt, approval or new run.

The owner records findings and corrections through bounded tool calls. When several
exact before values are needed from one draft, send their JSON paths in one
`chapter_read` call with `pointers`. The result gives each value from the same
revision, up to 16 paths and 16,000 bytes in total. Use the paged `pointer`
read for a larger value and the metadata-only read for an array length.

The host
assembles one coherent candidate and gives deterministic schema, coverage, date and
reference errors back to that owner. IDs, paths, hashes, native report wrappers and
checklist inventories are mechanical host work, not another model assignment.

One separate independent reviewer closes review of the entire finished candidate and
canonical dossier evidence in one conversation. Retain valid unchanged independent
proofs through native composition; independently inspect missing/changed components
and their dependencies. Never turn saved partial work into approval automatically.

Run `chapter_completeness` on the current draft before each `chapter_finish`,
including after resuming a saved assignment. It returns counts and examples at
the current revision. Pass `section` and follow `details.nextOffset` for exact gap
IDs. Address gaps within the assigned work order, record any concrete blockers,
and rerun the check after changes. If the tool is unavailable, tell the host and
follow the native submission checks.

Owners can find missing bilingual unit attestations, blank English fields, and
stale or failed extraction validation. Full reviewers can compare saved identity
and chronology checks against their sealed inventories. Zero reported gaps
means the tracked inventory has no detected recording gaps. Workers still use
source-based judgment to find untagged people and mentions, translation
omissions, unsupported dates, and mistaken identities. Native validation and
independent review remain required.

For initial rollout checks, match a successful `completeness` access event to the
same worker and input revision as its submitted `finish` operation. A subsequent
edit requires another check. The access event is evidence of tool use.

Before a whole-chapter review starts, the launcher prepares the chapter's sealed
identity inventory against the current validated draft and verifies the job's pinned
dossier lookup generation. The reviewer records bilingual source coverage as
`unitChecks` through `chapter_identity_append`. The `chapter_coverage` tool records
owner attestations. Saved findings and partial review reports remain available to
the same reviewer when the chapter needs a correction. The final accepted canonical
plan still requires current reviewer evidence and native certification.
That review must include canonical-person
certification evidence as well as source, chronology and coverage, rather than stop
at combined curation and commission another identity review. Use the native formats;
host adapters may encode captured decisions but cannot invent approval, reasons,
source witnesses or provenance. If a native recorder requires later publication
ordering, retain this review and let the same reviewer supply only the missing
bindings. Do not buy another full read because a recorder is inconvenient.

Use the reviewer’s first pass to surface source, extraction, chronology, and
identity findings together. A private identity packet may help find issues early.
When a definite repair can change the people or their evidence, defer the final
canonical decisions until the host has applied the approved repair, validated the
updated extraction, and bound the independent date report to that exact source
and extraction. Prepare the final native identity plan from those files and the
current accepted registry. Keep the same reviewer and supply the prior findings
and final changes so the reviewer can finish in the same conversation.

Before sending that plan for final review, screen display overrides with the
same source-only check used for release:

```sh
node scripts/preflight-people-scoped-display.mjs --revision EXACT_CANDIDATE_SHA \
  --chapter BOOK/NNN --plan SEALED_PLAN_JSON
```

The command uses the proposed assignments and checks that the plan's four input
hashes match the pinned revision. Resolve reported display conflicts before
dispatch if the proposed assignments are to be kept. Rerun with the recorded
identity proof and the exact release revision before the protected website and
ebook checks.

If a repair arrives after final identity review has begun, run native proof
reconciliation before dispatching another model turn. Retain proofs that pass.
If claim renumbering changed a member or dossier version, use the native ordinal
adapter only when it proves the whole affected dossier and the original review
dependencies still pass. Otherwise, send the retained reviewer the cases the
validator marks as remaining, their prior reasoning, and the exact new evidence.
Record the distinct affected case count and the cause before retrying.

If approved chronology predates an English repair, run
`node scripts/prepare-people-english-date-transition.mjs SPEC.json NEW_PREFLIGHT.json`
on the exact prior and candidate sources, extractions, report and repair list.
The preflight permits a preferred English name correction only when both the
unchanged Chinese personal-name surface and the exact English edit support it.
A titled English mention may carry the name when the surrounding title is
preserved. The helper requires stable date items and unit-to-person membership.
Route the focused check list to the independent reviewer with the source edits.
Keep the historical chronology and validate the actual captured transition before
binding the resulting date report to the final identity plan.

For compact identity review, prepare a sealed witness deck with
`node scripts/prepare-people-identity-witness-choices.mjs --packet SOURCE_JSON --offers WITNESS_ROWS_JSON`.
Offer exact witness locations and quotes for each local person and canonical
anchor alongside the source context. The reviewer can select witness IDs bound
to the deck or supply exact native witnesses. To approve the exact assignment
from the sealed plan, return `retainCanonicalAssignment: true` with
`membershipReviewed: true` and omit the native canonical ID and membership
fingerprint. The helper binds those fields from that reviewed case. Use the same helper with
`--deck` and `--review` to expand the captured selections. Preserve the raw
reviewer output and run the existing native case and publication validators.

Return all substantive defects together to the original owner. The same independent
reviewer checks the patch and affected dependencies, retaining supported unchanged
proofs. Preserve native loop limits and held evidence. Do not rereview the entire
chapter for formatting, file locators or a host code/state defect. Diagnose and fix
the shared applier once, with required code review, without changing content approval.

For a bounded chronology review, seal the exact page sent to the reviewer as
JSON with `units` entries containing `id` and `zh`. Tell the reviewer to echo
the page's `sha256:…` digest in `witnessSourceSha256` and select evidence in
`itemChecks` and `personChecks` using `{"unit":"s0062","visibleUnit":true}`
when the whole unit is the evidence. Use the normal exact `quote` when the
claim depends on a narrower passage. After capturing the raw provider response,
run `node scripts/expand-people-date-witness-selections.mjs DISPLAYED_PAGE.json RAW_REVIEW.json`
to get native evidence rows. Preserve the raw return, page digest, provider run,
and expanded output together. Keep the usual exact scope, reviewer binding,
and chronology validation. Cross-chapter witnesses still use native references.

For a chronology review returned in several pages by the same reviewer, run
`node scripts/expand-people-date-witness-selections.mjs --pages DATE_PACKET.json CAPTURE_MANIFEST.json`.
The capture manifest contains `authorAgentIds`, the reviewer's `finalReview`
metadata, and `captures`. Each capture records `reviewerAgentId`, `runId`,
`pageFile`, `reviewFile`, `pageSha256` and `rawSha256` from the verified run.
Resolve file paths relative to the manifest. Each displayed page binds the scope,
page number, challenge, source hash and extraction hash. Its JSON return echoes
the scope, page number, challenge and page-byte hash as `packetHash` and gives
`reviewedChineseUnits`, `itemChecks`, `personChecks` and `dateFindings`.
Pages may include both English fields in rows shaped `[id, zh, en, literal]`.
The assembler verifies every exact Chinese unit was covered once, expands only
explicit source selections, and validates the assembled native date report.
Keep editorial and identity decisions in their existing review artifacts.

For a focused editorial slice, use `validateEditorialSliceReturn` from
`scripts/lib/people-editorial-slice-return.mjs` on the sealed qualification,
verified terminal provider receipt, exact displayed page and raw response bytes,
and the exact editorial proposal rows. The validator accepts the echoed binding
at the top level or in `binding`. It keeps per-unit judgments separate from
proposal decisions and supplemental repairs. When the reviewer puts the revised
wording only in a supplemental row, require the same unit, field and exact
proposal after-value and record that row as the revision source. Apply the
replacement once. Persist the raw result and scoped receipt. Use the existing
editorial validator for acceptance and apply new repair proposals through the
owner and independent review.

For a held chronology report, `prepareHeldChronologyReview` in
`scripts/lib/people-held-chronology.mjs` computes the changed item and person
checks from the sealed before and after packets and compact extractions. It
also includes changed mention occurrences, even when a unit's set of people
stays the same. Give the retained reviewer the exact preflight digest, the
changed Chinese and English evidence, any needed context, and the unchanged
historical checks. Supply the exact current check rows, retired IDs and explicit
affirmation of the unchanged supported checks in the captured review.
`composeHeldChronologyReview` stages a report only after binding that actual
return to the retained reviewer, checking scope and independence, and passing
native date-approval validation. Keep the previous report in history. The
normal editorial, canonical identity, and release validation still apply.
Exercise the focused cases with `node --test scripts/test-people-held-chronology.mjs`.

When a current independently approved date report precedes an occurrence-only
addition, the same chronology composer can carry forward unaffected checks.
Native preflight requires exact source units, unchanged facts and unit-to-person
membership, and retention of every previous occurrence. It yields only the
changed-unit dependency scope. Capture the actual independent reviewer’s return
using the `mention-occurrence-chronology-independent-review` form and the
`verified-mention-occurrence-chronology-review-capture` receipt. Keep the original
audit and native validation. The older report may name its reviewer without a
provider ID; the new review must supply its verified author, run and evidence.
This path does not compose source edits, deletions, or changed chronology.

After current independent approval and deterministic checks, the host publishes the
chapter, canonical records, backlinks/search and ebook eligibility through normal
CI/deployment gates. These mechanical stages are not extra editorial model reviews.
Completion means a verified released chapter, not a draft or a successful tool call.

### Check product curation before the full build

Once the independent identity proof is staged, run the bounded product curation
preflight on the exact candidate revision and planned chapter scopes. It checks
the website and each chapter’s private ebook projection using their separate
display rules. Supply the current published `site-status.json` for website
evidence already qualified in other chapters. Run the normal host resource guard
first. Save the status input with the release receipt.

```sh
node scripts/check-people-product-curation.mjs \
  --revision EXACT_CANDIDATE_SHA --published-baseline SITE_STATUS.json \
  --scope suishu:052
```

Use one `--scope` per chapter in the planned batch. Resolve unsupported overrides
before a full build, preserving existing URL slugs and source and review records.
The preflight checks inherited overrides from retired member IDs in the sealed
identity plan. Keep source-supported website labels and reserved slugs. If a
private ebook needs a different supported name or description, bind its entry in
`ebooks/people-preferred-names.json` to the exact local person and source unit.
Set `overrideId` only when the override is stored on a retired canonical ID.
The entry may set only `preferredDescription` when the name already qualifies.

A clean preflight counts as a display check on the planned identity coverage.
The compiler and protected release checks still verify canonical membership,
retired IDs, source, date and identity authority, and the actual rendered output.

When a sealed case requires unresolved identity, show that requirement in the
review packet. The same reviewer may return `retainSealedUncertainty: true`
with `ambiguityReviewed: true` and omit `unresolvedIdentity`. Expansion checks
the sealed case and emits the native uncertainty field. The reviewer still
supplies the verdict, rationale, and witnesses. Candidate overflow can coexist
with a well-supported canonical assignment.

### Measure chapter evidence delivery

At the next verified idle service boundary, adopt the tested chapter MCP
runtime with read metrics. Preserve the existing journal and active job
files. Run `node scripts/audit-people-chapter-access.mjs ACCESS.jsonl RUN-WINDOWS.json`
against the chapter journal and nonoverlapping provider run windows. Each
window gives `runId`, `agentId`, `role`, `startedAt`, and `endedAt`.

Compare exact repeat attempts and repeated returned text per run for ordinary
pages and batched pointers. The journal records response byte counts and page
hashes, with no copy of returned text. Older journal entries can count toward
read attempts without measured response size. Pair the report with exact
provider usage because host response bytes do not measure model input,
cached context, or account allowance.

### Check hosted preflight changes

Use Node 22.13 or later in the Node 22 release line, or Node 24 or later. Install
development dependencies and run `npm run people:preflight:self-test`.
The suite checks JavaScript under `.github/people-preflight/` and runs fixture tests
for approved labels, date hints, source-supported person records, and bilingual
chapter links and profile backlinks. It requires no model calls or corpus build.
The master build gate and remote registry workflow run it before expensive work.
For a temporary hosted chapter workflow, keep its runner in that directory and
run the same command after dependency installation, before the bounded chapter
replay and the full build. Keep the exact candidate replay and native release
checks for chapter evidence and rendered outputs.

For a chapter source or extraction repair, run
`node scripts/check-people-identity-dependencies.mjs --chapter BOOK:NNN` on the
candidate before requesting a full build. It lists other chapters whose legacy
identity proofs recorded a different fingerprint for a person in the repaired
chapter. Generated mention ID changes and substantive evidence changes both
surface here. Use `--strict` to require a clean diagnostic locally. On a clean
GitHub checkout, `--base FULL_GIT_SHA` checks every changed source scope. The
master build gate publishes these findings as warnings before the full build.
Resolve findings through the native identity validators and release checks.

The user-authorized single untouched-chapter pilot tests the complete path, while
existing partly finished chapters continue under this same process. Measure published
chapters per day, total owner/reviewer usage and repair rounds before scaling.
Never hide a new model review behind a differently named certification step.
