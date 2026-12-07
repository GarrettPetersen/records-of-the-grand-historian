"""Find review leads where compact packets assign different Western years to one source anchor."""

import argparse
from collections import defaultdict
import json
from pathlib import Path


def screen(packets):
    if not packets:
        raise ValueError('Supply one or more sealed chronology prompts.')
    first = packets[0]
    bindings = (first['scope'], first['stage'], first['candidate'])
    anchor_items = defaultdict(dict)
    seen_parts = set()
    for packet in packets:
        if (packet['scope'], packet['stage'], packet['candidate']) != bindings:
            raise ValueError('Prompts must describe the same sealed chapter generation.')
        part = packet['part']
        if part in seen_parts:
            raise ValueError(f'Part {part} was supplied more than once.')
        seen_parts.add(part)
        source = dict(packet['source'])
        for group in packet['groups']:
            for item in group['items']:
                value = item['value']
                if not isinstance(value, dict) or 'westernYear' not in value:
                    continue
                date = value['sourceDate']['text']
                year = value['westernYear']
                if not date or year['precision'] != 'year':
                    continue
                for unit in item['evidence']:
                    if unit not in source:
                        continue
                    key = (unit, date)
                    record = {'part': part, 'id': item['id'], 'personId': item['personId'],
                              'westernYear': year, 'source': source[unit]}
                    previous = anchor_items[key].setdefault(item['id'], record)
                    if previous != record:
                        raise ValueError(f'Multiple assignments of {item["id"]} at {unit}.')
    findings = []
    for (unit, date), assignments in sorted(anchor_items.items()):
        rows = list(assignments.values())
        years = {(row['westernYear']['era'], row['westernYear']['year']) for row in rows}
        if len(years) > 1:
            findings.append({'unit': unit, 'sourceDate': date, 'assignments': rows})
    return {'scope': first['scope'], 'stage': first['stage'], 'candidate': first['candidate'],
            'partCount': len(seen_parts), 'findings': findings}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('prompt', type=Path, nargs='+', help='One or more compact chronology prompt files')
    args = parser.parse_args()
    packets = [json.loads(path.read_text(encoding='utf-8').split('\n\n', 1)[1]) for path in args.prompt]
    print(json.dumps(screen(packets), ensure_ascii=False, indent=2))
