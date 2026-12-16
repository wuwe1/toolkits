import asyncio
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from aiohttp.test_utils import TestClient, TestServer

import drop

OWNER = "owner@example.org"
HEADERS = {"Tailscale-User-Login": OWNER, "Content-Type": "audio/mp4"}


class InboxTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.key = str(uuid4())
        self.audio = self.root / f"{self.key}.m4a"
        self.url = "/recordings/" + self.key
        self.calls = []
        self.client = await self.connect(self.recognize)

    def recognize(self, path):
        self.calls.append(path)
        return "你好"

    async def connect(self, recognize, *, phone_id=None):
        client = TestClient(TestServer(drop.application(self.root, OWNER, recognize, phone_id=phone_id)))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    @staticmethod
    def sample(hz=440):
        return subprocess.check_output([
            "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", f"sine=frequency={hz}:duration=0.12",
            "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"])

    async def wait_for(self, expected):
        async with asyncio.timeout(5):
            while drop.state(self.audio) != expected:
                await asyncio.sleep(0.01)

    async def test_owner_only_and_no_read_api(self):
        for headers in ({}, {"Tailscale-User-Login": "other@example.org"}):
            self.assertEqual((await self.client.put(self.url, headers=headers)).status, 403)
        self.assertEqual((await self.client.get("/", headers=HEADERS)).status, 200)
        self.assertEqual((await self.client.get(self.url, headers=HEADERS)).status, 405)

    async def test_paired_phone_can_open_and_upload(self):
        client = await self.connect(self.recognize, phone_id="paired")
        node = {"StableID": "paired", "Tags": ["tag:phone"], "Addresses": ["100.64.0.9/32", "fd7a::9/128"]}
        data = await asyncio.to_thread(self.sample)
        with patch("drop.subprocess.check_output", return_value=json.dumps({"Node": node})):
            headers = {"X-Forwarded-For": "100.64.0.9", "Content-Type": "audio/mp4"}
            self.assertEqual((await self.client.get("/", headers=headers)).status, 403)
            self.assertEqual((await client.get("/", headers=headers)).status, 200)
            headers["X-Forwarded-For"] = "fd7a::9"
            self.assertEqual((await client.put(self.url, headers=headers, data=data)).status, 201)
        await self.wait_for("ready")

    async def test_pairing_fails_closed(self):
        client = await self.connect(self.recognize, phone_id="paired")
        node = {"StableID": "paired", "Tags": ["tag:phone"], "Addresses": ["100.64.0.9/32"]}
        headers = {"X-Forwarded-For": "100.64.0.9"}
        for change in ({"StableID": "other"}, {"Tags": []}, {"Addresses": ["100.64.0.10/32"]}):
            with patch("drop.subprocess.check_output", return_value=json.dumps({"Node": node | change})):
                self.assertEqual((await client.get("/", headers=headers)).status, 403)
        with patch("drop.subprocess.check_output", side_effect=subprocess.TimeoutExpired("tailscale", 3)):
            self.assertEqual((await client.get("/", headers=headers)).status, 403)
        with patch("drop.subprocess.check_output") as whois:
            for bad in ({}, {"X-Forwarded-For": "100.64.0.9, 100.64.0.8"},
                        headers | {"Tailscale-User-Login": "other@example.org"}):
                self.assertEqual((await client.get("/", headers=bad)).status, 403)
            whois.assert_not_called()

    async def test_invalid_input_leaves_no_files(self):
        for url, data, code in [(self.url, b"", 400), (self.url, b"fake", 415), ("/recordings/bad", b"test", 400)]:
            response = await self.client.put(url, data=data, headers=HEADERS)
            self.assertEqual(response.status, code)
        with patch.object(drop, "LIMIT", 3):
            response = await self.client.put(self.url, data=b"oversize", headers=HEADERS)
            self.assertEqual(response.status, 413)
        self.assertEqual(list(self.root.iterdir()), [])

    async def test_concurrent_retries_publish_once(self):
        data = await asyncio.to_thread(self.sample)
        responses = await asyncio.gather(*(self.client.put(self.url, data=data, headers=HEADERS) for _ in range(2)))
        self.assertEqual(sorted(r.status for r in responses), [200, 201])
        for response in responses:
            self.assertEqual(await response.json(), {"id": self.key})
        await self.wait_for("ready")
        conflict = await self.client.put(self.url, data=await asyncio.to_thread(self.sample, 660), headers=HEADERS)
        self.assertEqual(conflict.status, 409)
        self.assertEqual(self.audio.read_bytes(), data)
        self.assertEqual(self.audio.with_suffix(".txt").read_text(), "你好\n")
        self.assertEqual(self.calls, [self.audio])

    async def test_restart_after_failed_transcription(self):
        await self.client.close()
        self.audio.write_bytes(await asyncio.to_thread(self.sample))
        failed = await self.connect(lambda _: "")
        await self.wait_for("failed")
        await failed.close()
        self.assertTrue(self.audio.exists())
        await self.connect(self.recognize)
        await self.wait_for("ready")
        self.assertFalse(self.audio.with_suffix(".failed").exists())
