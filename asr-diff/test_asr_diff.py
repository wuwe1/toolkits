import json
import tempfile
import unittest
from pathlib import Path

from asr_diff import read, review, Token


class DiffTest(unittest.TestCase):
    def test_equivalent_segmentations(self):
        with tempfile.TemporaryDirectory() as folder:
            a, b = Path(folder) / "a.json", Path(folder) / "b.jsonl"
            a.write_text(json.dumps({"units": [{"start": 59.9, "end": 59.9, "text": "下"},
                                               {"start": 60, "end": 60.2, "text": "雨。"}]}))
            b.write_text(json.dumps({"start": 60.1, "end": 61, "text": "下雨"}))
            self.assertEqual(list(review(read(a), read(b))), [])
            b.write_text('{"start":1,"end":0,"text":"雨"}')
            with self.assertRaisesRegex(ValueError, "row 1"):
                read(b)

    def test_disagreements(self):
        a = [Token(1, 2, "雨"), Token(9, 10, "风"), Token(22, 23, "晴")]
        b = [Token(1, 2, "雪"), Token(9, 10, "风")]
        self.assertEqual(list(review(a, b)), [
            dict(start=1, end=2, text="雨", note="雪"),
            dict(start=22, end=23, text="晴", note="〔无转录〕"),
        ])

    def test_preserves_numbers_and_case(self):
        a = [Token(59.95, 60.3, "A 3.5")]
        b = [Token(60, 60.4, "a 35")]
        self.assertEqual(list(review(a, b)), [
            dict(start=59.95, end=60.3, text="A 3.5", note="a 35"),
        ])

    def test_localizes_long_recordings(self):
        a = [Token(i, i + .5, "水") for i in range(3600)]
        b = a.copy()
        b[450] = Token(450, 450.5, "风")
        self.assertEqual(list(review(a, b)), [
            dict(start=450, end=450.5, text="水", note="风"),
        ])
