# Prepare exact lookup pointers for a chapter review

Run the host disk guard before reading the existing native dossier store. Use the
lookup manifest pinned by the job and the frozen compact extraction for the
candidate being reviewed.

```sh
python3 scripts/read-people-lookup-member-pointers.py \
  --job EXACT_JOB_JSON \
  --lookup-manifest PINNED_LOOKUP_MANIFEST_JSON \
  --registry EXISTING_SEALED_NATIVE_STORE \
  --extraction FROZEN_COMPACT_EXTRACTION_JSON
```

The command streams the native index with bounded memory and checks its digest.
It reads only the referenced dossier rows, checks their byte pins, and reports
chapter member IDs, exact dossier IDs and versions, and membership sizes. It
produces no new registry and makes no network calls. Pass the compact result in
the review packet and retrieve relevant member-level dossier evidence on demand.

An absent member is missing from that snapshot. Use current native identity
routing for unresolved cases. The output grants no identity or publication
approval and does not establish that a snapshot member's current reviewed
identity, evidence, or dependencies remain unchanged.

Run the regression checks with
`python3 scripts/test-people-lookup-member-pointers.py`.
