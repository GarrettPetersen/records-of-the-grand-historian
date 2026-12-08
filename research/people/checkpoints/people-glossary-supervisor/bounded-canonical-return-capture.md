# Capture bounded canonical review returns

The coordinator records the dispatch packet, witness deck, review payload, and
assigned independent agent and run. After the provider confirms the same run
finished, the coordinator seals the exact terminal return. Supply those four
byte buffers, the coordinator-owned digest and reviewer binding, and the
provider run identity to `prepareBoundedCanonicalReturn`.

The helper expands witness IDs through the existing sealed choice-deck
validator. It verifies the exact source witnesses, requires an independent
judgment for every routed case, and preserves explicit holds and uncertainty.
It fills canonical IDs and accepted membership fingerprints from the sealed
plan. Proceed through the native aggregate and publication validators using the
original reports and full chapter packet.

The replay accepts a directory containing retained packets, dispatch records
and genuine staged reports such as the Jiuwudaishi 122 bounded identity files.

```sh
node scripts/test-people-bounded-canonical-return.mjs EXACT_CAPTURE_DIRECTORY
```
