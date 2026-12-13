def verify_correction(live, candidate, expected):
    def index(status):
        certification = status["certificate"]["gates"]
        gates = {(row["book"], row["chapter"]): row for row in certification}
        assert len(certification) == len(gates), "Duplicate certified chapter gate"
        return gates

    assert live["certificate"]["projection"] == expected["predecessorProjection"]
    for field in ("publishedNonemptyChapters", "zeroPersonReviews"):
        assert live["publication"][field] == candidate["publication"][field] == expected[field]
    old, new = index(live), index(candidate)
    target = tuple(expected["target"].split("/"))
    assert len(old) == len(new) == expected["priorGateCount"]
    assert old.keys() == new.keys()
    assert old[target] == expected["before"]
    assert new[target] == expected["after"]
    changed = {key for key in old if old[key] != new[key]}
    assert changed == {target}, "Unexpected certified chapter changes"
    keys = set(old[target]) | set(new[target])
    assert {key for key in keys if old[target].get(key) != new[target].get(key)} == set(expected["changedFields"])
    return {"retained": len(old) - 1, "changedScope": expected["target"],
            "changedFields": expected["changedFields"], "publishedNonemptyChapters": expected["publishedNonemptyChapters"],
            "zeroPersonReviews": expected["zeroPersonReviews"]}
