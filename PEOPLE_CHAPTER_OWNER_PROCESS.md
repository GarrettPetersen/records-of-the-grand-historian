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

The owner records findings and corrections through bounded tool calls. The host
assembles one coherent candidate and gives deterministic schema, coverage, date and
reference errors back to that owner. IDs, paths, hashes, native report wrappers and
checklist inventories are mechanical host work, not another model assignment.

One separate independent reviewer closes review of the entire finished candidate and
canonical dossier evidence in one conversation. Retain valid unchanged independent
proofs through native composition; independently inspect missing/changed components
and their dependencies. Never turn saved partial work into approval automatically.
That review must include canonical-person
certification evidence as well as source, chronology and coverage, rather than stop
at combined curation and commission another identity review. Use the native formats;
host adapters may encode captured decisions but cannot invent approval, reasons,
source witnesses or provenance. If a native recorder requires later publication
ordering, retain this review and let the same reviewer supply only the missing
bindings. Do not buy another full read because a recorder is inconvenient.

Return all substantive defects together to the original owner. The same independent
reviewer checks the patch and affected dependencies, retaining supported unchanged
proofs. Preserve native loop limits and held evidence. Do not rereview the entire
chapter for formatting, file locators or a host code/state defect. Diagnose and fix
the shared applier once, with required code review, without changing content approval.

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

For a release candidate whose changed identity reviews include people with
website curation overrides, run the bounded display preflight before building.
Provide the exact candidate revision, every affected chapter scope, and a
published `data/people/site-status.json` from the intended baseline. For example,
in Bash or Zsh:

```sh
node scripts/preflight-people-website-display.mjs --revision FULL_GIT_SHA \
  --baseline <(curl -fsS https://24histories.com/data/people/site-status.json) \
  --chapter BOOK/NNN --ebook
```

The check applies the website's name and description rules to the changed
members and their unchanged live identity peers. It verifies live source,
extraction and review digests before using those peers. The `--ebook` flag also
checks each requested chapter against the private ebook display policy using
its standalone release scope. Use the candidate's runtime for both checks.
The protected publication workflow still verifies rendered links and outputs.

For chapters with historical numerical tables, run
`node scripts/check-classical-chinese-fractions.mjs PATH_TO_CHAPTER_JSON` during
editorial preparation. It flags mismatched Arabic slash ratios in either
English field when the corresponding Chinese unit has one explicit `A分之B`
fraction. Review each finding against the primary text before applying a repair.
The command reports how many fields it could compare.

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
