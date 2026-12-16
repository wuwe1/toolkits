"""Print only the disagreements between two timed transcripts of one recording.

Input: JSON with units, words, segments or turns, or JSONL rows with start and
end in seconds and text. Output: JSONL for review with the first reading in
text and the alternative in note. No audio or transcript is modified.
"""

import argparse
from bisect import bisect_left
from dataclasses import dataclass
from difflib import SequenceMatcher
import json
import math
from pathlib import Path
import unicodedata


@dataclass(frozen=True)
class Token:
    start: float
    end: float
    text: str


def read(path):
    source = path.read_text(encoding="utf-8-sig")
    if path.suffix.lower() == ".jsonl":
        rows = [json.loads(line) for line in source.splitlines() if line.strip()]
    else:
        rows = json.loads(source)
        if isinstance(rows, dict):
            rows = next((rows[k] for k in ("units", "words", "segments", "turns") if rows.get(k)), None)
    if not isinstance(rows, list) or not rows:
        raise ValueError(f"{path} needs timed transcript rows")
    tokens = []
    for number, row in enumerate(rows, 1):
        if not isinstance(row, dict):
            raise ValueError(f"{path} row {number} needs an object")
        start, end = row.get("start"), row.get("end")
        text = row.get("text", row.get("word"))
        if not (isinstance(text, str) and text.strip() and
                all(type(t) in (int, float) and math.isfinite(t) for t in (start, end)) and 0 <= start <= end):
            raise ValueError(f"{path} row {number} needs text and 0 <= start <= end in seconds")
        tokens.append(Token(start, end, text))
    return sorted(tokens, key=lambda t: t.start)


def differences(a, b):
    # Overlap keeps a small timestamp offset from splitting words at minute boundaries.
    times = [[t.start for t in seq] for seq in (a, b)]
    for left in range(0, int(max((ts[-1] for ts in times if ts), default=0)) + 1, 60):
        x, y = [seq[bisect_left(ts, left - 3):bisect_left(ts, left + 63)]
                for ts, seq in zip(times, (a, b))]
        x, y = [[(c, t) for t in seq for c in unicodedata.normalize("NFKC", t.text).casefold()
                 if not c.isspace() and c not in "。！？、,!?"] for seq in (x, y)]
        matcher = SequenceMatcher(None, [c for c, _ in x], [c for c, _ in y], autojunk=False)
        for tag, i, j, k, l in matcher.get_opcodes():
            if tag == "equal":
                continue
            delta = [t for _, t in x[i:j] + y[k:l] if left <= t.start < left + 60]
            if delta:
                yield min(t.start for t in delta), max(t.end for t in delta)


def review(a, b):
    ranges = []
    for start, end in sorted(differences(a, b)):
        if ranges and start <= ranges[-1][1] + .6:
            ranges[-1][1] = max(end, ranges[-1][1])
        else:
            ranges.append([start, end])
    times = [[t.start for t in seq] for seq in (a, b)]
    for start, end in ranges:
        readings = []
        for ts, seq in zip(times, (a, b)):
            window = seq[bisect_left(ts, start - .35):bisect_left(ts, end + .35)]
            readings.append(''.join(t.text for t in window) or '〔无转录〕')
        if readings[0] != readings[1]:
            yield dict(start=start, end=max(end, round(start + .01, 4)), text=readings[0], note=readings[1])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("first", type=Path)
    parser.add_argument("second", type=Path)
    args = parser.parse_args()
    try:
        for row in review(read(args.first), read(args.second)):
            print(json.dumps(row, ensure_ascii=False))
    except (ValueError, OSError) as e:
        parser.error(str(e))


if __name__ == "__main__":
    main()
