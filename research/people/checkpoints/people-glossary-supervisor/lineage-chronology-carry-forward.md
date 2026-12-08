# Preserve chronology after an independently reviewed lineage annotation

Use an existing audited report bound to the previous compact extraction. Pass
the same sealed source and exact previous and candidate extraction bytes to
`prepareLineageChronologyTransition`. It validates the native candidate and
requires identical date rows, people, source units and occurrence membership.
The only accepted change is to list two already recorded intermediaries on a
paternal great-grandchild relation.

Send the returned plan and quoted source units to the independent reviewer.
The reviewer must bind the exact plan, confirm the two inferred people using
verbatim Chinese, and explain the genealogy. A hold needs correction or
research through the normal workflow. After capturing the review bytes, use
`bindReviewedLineageChronology` with the verified finished provider run and
known candidate author IDs. This preserves the prior date reviewer, checks and
references and records the narrow lineage confirmation against the new
extraction fingerprint. The coordinator still runs normal current identity,
editorial and release gates.

The test harness exercises this path on the frozen Shiji 064 inputs. Its
constructed reviewer response is a test fixture.

```sh
node scripts/test-people-lineage-chronology-transition.mjs EXACT_MASTER_SHA PREVIOUS_APPROVED_DATE_REPORT
```
