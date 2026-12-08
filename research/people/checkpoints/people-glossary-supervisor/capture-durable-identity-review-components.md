# Preserve captured identity evidence before closing a worker

After the host verifies the independent provider run and records the exact
return, keep its native proof component while the source packet is available.
Supply a JSON array with one entry per real capture. Each entry has the
`packet`, `transport`, `report` and `capture` paths. Provide the
`aggregate` path when the native part belongs to an aggregate dispatch and a
`policyReceipt` path when the original transport policy is stored there.

```sh
node scripts/capture-people-identity-review-components.mjs CAPTURE_MANIFEST.json > RETAINED_COMPONENTS.json
```

The output contains each distinct source plan once, the reviewer returns,
the original packet and transport hashes, and the evidence fingerprints
needed by native proof composition. Store it with the chapter's existing
recovery record before the input transport ages out. Keep the original raw
review and source artifacts under the normal retention rules. Carrying the
components forward requires current scope, membership, and dependent-source
validation. Publication still goes through the protected release path.

The replay test compares output with the four genuine prepared Jiuwudaishi
122 review components and checks rejected capture cases.
