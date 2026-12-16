# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["aiohttp==3.14.5", "mlx-audio==0.6.10"]
# ///
import argparse
import asyncio
import contextlib
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from functools import cache
from ipaddress import ip_address
from pathlib import Path
from uuid import UUID

from aiohttp import web

INBOX = Path(os.getenv("DROP_INBOX", Path.home() / ".local/share/drop"))
LIMIT = 256 * 1024 * 1024
PORT = 7860


def recordings(root):
    return sorted(root.glob("*.m4a"), key=lambda p: p.stat().st_mtime_ns)


def state(audio):
    if audio.with_suffix(".txt").exists():
        return "ready"
    return "failed" if audio.with_suffix(".failed").exists() else "pending"


def describe(audio):
    stat = audio.stat()
    return dict(id=audio.stem, audio=str(audio), bytes=stat.st_size,
                received=datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
                status=state(audio))


@cache
def speech_model():
    from mlx_audio.stt import load

    return load("mlx-community/Qwen3-ASR-0.6B-8bit")


def transcribe(audio):
    with tempfile.TemporaryDirectory() as folder:
        wav = Path(folder) / "speech.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-protocol_whitelist", "file",
                        "-f", "mov", "-i", audio, "-vn", "-ac", "1", "-ar", "16000", wav], check=True)
        return speech_model().generate(str(wav), language="Chinese", chunk_duration=60).text.strip()


async def worker(queue, recognize):
    while True:
        audio = await queue.get()
        failed = audio.with_suffix(".failed")
        try:
            failed.unlink(missing_ok=True)
            text = await asyncio.to_thread(recognize, audio)
            if not text:
                raise ValueError("no speech detected")
            temporary = audio.with_suffix(".tmp")
            temporary.write_text(text + "\n", encoding="utf-8")
            temporary.replace(audio.with_suffix(".txt"))
        except Exception as error:
            failed.write_text(type(error).__name__)
            print(f"{audio.stem}: {error}", file=sys.stderr, flush=True)
        finally:
            queue.task_done()


async def check_audio(path):
    process = await asyncio.create_subprocess_exec(
        "ffprobe", "-v", "error", "-protocol_whitelist", "file", "-f", "mov",
        "-select_streams", "a:0", "-show_entries", "stream=codec_type",
        "-of", "csv=p=0", path, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    out, _ = await process.communicate()
    if process.returncode or out.strip() != b"audio":
        raise web.HTTPUnsupportedMediaType()


def fingerprint(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").digest()


def is_paired_phone(address, phone_id):
    try:
        ip = ip_address(address)
        raw = subprocess.check_output(["tailscale", "whois", "--json", str(ip)],
                                      timeout=3, stderr=subprocess.DEVNULL)
        node = json.loads(raw)["Node"]
        return (node["StableID"] == phone_id and "tag:phone" in node["Tags"]
                and f"{ip}/{ip.max_prefixlen}" in node["Addresses"])
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError):
        return False


def application(root, owner, recognize=transcribe, *, phone_id=None):
    queue = asyncio.Queue()

    async def run(_):
        for audio in recordings(root):
            if state(audio) != "ready":
                queue.put_nowait(audio)
        task = asyncio.create_task(worker(queue, recognize))
        try:
            yield
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    @web.middleware
    async def authorize(request, handler):
        logins = request.headers.getall("Tailscale-User-Login", [])
        if owner and logins == [owner]:
            return await handler(request)
        # Serve replaces X-Forwarded-For and omits the login for tagged nodes.
        addresses = request.headers.getall("X-Forwarded-For", [])
        if not logins and phone_id and len(addresses) == 1:
            if await asyncio.to_thread(is_paired_phone, addresses[0], phone_id):
                return await handler(request)
        raise web.HTTPForbidden(text="Drop: this Tailscale device is not authorized.",
                                headers={"Cache-Control": "no-store"})

    async def upload(request):
        try:
            key = UUID(request.match_info["id"])
        except ValueError:
            raise web.HTTPBadRequest()
        if request.content_type != "audio/mp4":
            raise web.HTTPUnsupportedMediaType()
        if (request.content_length or 0) > LIMIT:
            raise web.HTTPRequestEntityTooLarge(max_size=LIMIT, actual_size=request.content_length)
        audio = root / f"{key}.m4a"
        with tempfile.NamedTemporaryFile(dir=root, prefix=".upload-") as temp:
            async for block in request.content.iter_chunked(128 * 1024):
                if temp.tell() + len(block) > LIMIT:
                    raise web.HTTPRequestEntityTooLarge(max_size=LIMIT, actual_size=temp.tell() + len(block))
                temp.write(block)
            if not temp.tell():
                raise web.HTTPBadRequest()
            temp.flush()
            os.fsync(temp.fileno())
            await check_audio(temp.name)
            try:
                os.link(temp.name, audio)
            except FileExistsError:
                if await asyncio.to_thread(fingerprint, Path(temp.name)) != await asyncio.to_thread(fingerprint, audio):
                    raise web.HTTPConflict()
                return web.json_response({"id": str(key)})
        queue.put_nowait(audio)
        return web.json_response({"id": str(key)}, status=201)

    async def index(_):
        return web.FileResponse(Path(__file__).with_name("index.html"), headers={
            "Cache-Control": "no-store", "Content-Security-Policy":
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
            "connect-src 'self'; media-src blob:; frame-ancestors 'none'"})

    app = web.Application(middlewares=[authorize])
    app.cleanup_ctx.append(run)
    app.router.add_get("/", index)
    app.router.add_put("/recordings/{id}", upload)
    return app


def serve(root):
    status = json.loads(subprocess.check_output(["tailscale", "status", "--json"]))
    host = status["Self"]["DNSName"].rstrip(".")
    owner = status["User"][str(status["Self"]["UserID"])]["LoginName"]
    proxy = f"http://127.0.0.1:{PORT}"
    config = json.loads(subprocess.check_output(["tailscale", "serve", "status", "--json"]))
    route = (config or {}).get("Web", {}).get(host + ":443", {}).get("Handlers", {}).get("/")
    if not owner or not host or not route or route.get("Proxy") != proxy:
        sys.exit(f"Check Tailscale identity and route. Expected: tailscale serve --bg --https=443 {proxy}")
    print(f"Drop  https://{host}/  →  {root}", flush=True)
    pairing = Path.home() / ".config/drop/phone-id"
    phone_id = pairing.read_text().strip() if pairing.is_file() else None
    web.run_app(application(root, owner, phone_id=phone_id), host="127.0.0.1", port=PORT, access_log=None)


def main():
    parser = argparse.ArgumentParser(
        prog="drop",
        description="Private iPhone voice inbox for an Apple silicon Mac.",
        epilog="Open the printed URL in Safari or enter it in Drop on iPhone. "
               "Use the same Tailscale account or pair one tag:phone device by saving "
               "its Tailscale StableID in ~/.config/drop/phone-id before starting the server. "
               "Recordings and transcripts stay in ~/.local/share/drop (override with DROP_INBOX). "
               "Run drop read to print the newest transcript.",
    )
    commands = parser.add_subparsers(required=True, dest="command")
    commands.add_parser("serve", help=f"Receive M4A and transcribe locally. Set up tailscale serve --bg --https=443 http://127.0.0.1:{PORT} first.")
    commands.add_parser("list", help="List local recordings and transcription status as JSON lines, oldest first.")
    read = commands.add_parser("read", help="Read a local transcript by recording ID, or latest.")
    read.add_argument("id", nargs="?", default="latest")
    args = parser.parse_args()
    os.umask(0o077)
    INBOX.mkdir(mode=0o700, parents=True, exist_ok=True)
    if args.command == "serve":
        return serve(INBOX)
    items = recordings(INBOX)
    if args.command == "list":
        for item in items:
            print(json.dumps(describe(item), ensure_ascii=False))
        return
    audio = next((p for p in reversed(items) if args.id in {"latest", p.stem}), None)
    if audio is None:
        parser.error("Recording not found. Run drop list.")
    if state(audio) != "ready":
        sys.exit(f"{audio.stem}: {state(audio)}. Restart drop serve to retry failed transcriptions.")
    print(audio.with_suffix(".txt").read_text(encoding="utf-8"), end="")


if __name__ == "__main__":
    main()
