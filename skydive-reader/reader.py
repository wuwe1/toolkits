"""离线共读。每行一段。/stop 清空并中断，/quit 或 EOF 播完退出。"""
import os
import sys
import time
from time import monotonic as now

BOOT = now()
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                  HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")
import argparse
from collections import deque
from dataclasses import dataclass
import json
from pathlib import Path
from queue import Queue, Empty
from threading import Event, Thread

import numpy as np

HOME = Path.home()
CACHE = HOME / ".cache/huggingface/hub/models--mlx-community--Qwen3-TTS-12Hz-0.6B-Base-bf16"
REF = HOME / "Documents/Skydive/ganyu_01.wav"
TRANSCRIPT = "你好，我们一起来读这篇论文吧。这篇文章想重新思考信息的含义。"
RATE = 24000
INTERVAL = 0.16  # 2 codec frames at 12.5 Hz
PROTOCOL = sys.stdout


def emit(event, **data):
    print(json.dumps(dict(event=event, **data), ensure_ascii=False),
          file=PROTOCOL, flush=True)


def ms(seconds):
    return round(1000 * seconds)


def model_source():
    snapshot = CACHE / "snapshots" / (CACHE / "refs/main").read_text().strip()
    for p in (REF, snapshot / "model.safetensors", snapshot / "speech_tokenizer/model.safetensors"):
        if not p.is_file():
            raise FileNotFoundError(str(p))
    from mlx_audio.tts.utils import load_model
    from mlx_audio.utils import load_audio

    model = load_model(snapshot)
    if (model.config.tts_model_type != "base" or model.sample_rate != RATE
            or model.tokenizer is None or not model.speech_tokenizer.has_encoder):
        raise RuntimeError("Base 模型、分词器或参考音频编码器不可用")
    reference = load_audio(str(REF), sample_rate=RATE)

    def generate(text):
        for r in model.generate(text=text, lang_code="chinese", ref_audio=reference,
                                ref_text=TRANSCRIPT, stream=True, streaming_interval=INTERVAL):
            if not r.is_streaming_chunk or r.sample_rate != RATE:
                raise RuntimeError("没有获得预期的 24 kHz 原生流式音频")
            pcm = np.array(r.audio, dtype=np.float32, copy=True).reshape(-1)
            if pcm.size:
                yield pcm
    return generate


@dataclass
class Job:
    id: int
    text: str
    submitted: float
    buffer: object
    started: float = 0
    first: float = 0
    finished: float = 0
    compute: float = 0
    chunks: int = 0
    samples: int = 0
    sent: int = 0
    first_dac: float | None = None
    last_dac: float = 0
    gaps: int = 0
    announced: bool = False


class Buffer:
    """One producer and one PortAudio consumer. Retire the whole FIFO on Stop."""
    def __init__(self):
        self.blocks = deque()
        self.cancel = Event()
        self.offset = 0
        self.underflows = 0

    def render(self, out, frames, clock, flags):
        out.fill(0)
        if flags.output_underflow:
            self.underflows += 1
        pos = 0
        while pos < frames and self.blocks and not self.cancel.is_set():
            job, pcm = self.blocks[0]
            n = min(frames - pos, len(pcm) - self.offset)
            out[pos:pos+n, 0] = pcm[self.offset:self.offset+n]
            dac = clock.outputBufferDacTime + pos / RATE
            if job.first_dac is None:
                # Convert PortAudio's host clock into the submitter's time base.
                job.first_dac = now() + (dac - clock.currentTime)
            elif dac - job.last_dac > 0.002:
                job.gaps += 1
            job.last_dac = dac + n / RATE
            job.sent += n
            pos += n
            self.offset += n
            if self.offset == len(pcm):
                self.blocks.popleft()
                self.offset = 0


def produce(tasks, messages, source):
    """Keep all MLX work on this one thread, including silent warm-up."""
    try:
        generate = source()
        t = now()
        count = sum(1 for _ in generate("你好。"))
        if not count:
            raise RuntimeError("预热未返回音频")
        messages.put(("warm", ms(now() - t)))
        while (job := tasks.get()) is not None:
            buf = job.buffer
            if buf.cancel.is_set():
                continue
            job.started = now()
            it = generate(job.text)
            try:
                while not buf.cancel.is_set():
                    t = now()
                    pcm = next(it, None)
                    job.compute += now() - t
                    if pcm is None:
                        if not job.chunks:
                            raise RuntimeError(f"第 {job.id} 段没有生成音频")
                        job.finished = now()
                        break
                    if not job.chunks:
                        job.first = now()
                    job.chunks += 1
                    job.samples += len(pcm)
                    # Bound look-ahead to about 2.5 s, without dropping any frames.
                    while len(buf.blocks) >= 16 and not buf.cancel.wait(.008):
                        pass
                    if not buf.cancel.is_set():
                        buf.blocks.append((job, pcm))
            finally:
                it.close()
    except Exception as e:
        messages.put(("error", f"{type(e).__name__} · {e}"))


def read_input(messages, gui):
    try:
        for line in sys.stdin:
            if gui:
                cmd = json.loads(line)
                messages.put((cmd["op"], cmd))
            else:
                s = line.strip()
                if s == "/quit":
                    break
                if s == "/stop":
                    messages.put(("stop", {}))
                elif s:
                    messages.put(("say", {"text": s, "at": time.time()}))
        messages.put(("quit" if gui else "drain", {}))
    except Exception as e:
        messages.put(("error", str(e)))


def output_stream(callback):
    import sounddevice as sd
    return sd.OutputStream(samplerate=RATE, channels=1, dtype="float32",
                           blocksize=0, latency="low", callback=callback)


def run(gui=False, check=False, source=model_source, output=output_stream, reader=read_input):
    tasks, messages = Queue(), Queue()
    pending = deque()
    buf = Buffer()
    stream = None
    seq = 0
    draining = False
    worker = Thread(target=produce, args=(tasks, messages, source), daemon=True)
    worker.start()

    def say(cmd):
        nonlocal seq
        text = cmd["text"].strip()
        if text:
            seq += 1
            submitted = now() - (time.time() - cmd.get("at", time.time()))
            job = Job(cmd.get("id", seq), text, submitted, buf)
            pending.append(job)
            tasks.put(job)

    def stop():
        nonlocal buf
        buf.cancel.set()
        stream.abort(ignore_errors=False)
        pending.clear()
        buf = Buffer()
        stream.start()
        emit("stopped")

    def callback(*args):
        buf.render(*args)

    def update():
        while pending:
            j = pending[0]
            if j.first_dac is not None and not j.announced:
                emit("playing", id=j.id, first_ms=ms(j.first - j.started),
                     output_ms=ms(j.first_dac - j.submitted))
                j.announced = True
            if not (j.finished and j.sent == j.samples and stream.time >= j.last_dac):
                break
            pending.popleft()
            emit("done", id=j.id, chunks=j.chunks, samples=j.sent, audio_ms=ms(j.sent/RATE),
                 first_ms=ms(j.first-j.started), output_ms=ms(j.first_dac-j.submitted),
                 compute_ms=ms(j.compute), generation_ms=ms(j.finished-j.started),
                 gaps=j.gaps, underflows_total=buf.underflows)

    try:
        kind, arg = messages.get()
        if kind == "error":
            raise RuntimeError(arg)
        stream = output(callback)
        stream.start()
        emit("ready", startup_ms=ms(now()-BOOT), warmup_ms=arg)
        if check:
            say({"text": "你好，我们开始吧。"})
            say({"text": "接下来，一起读论文。"})
        else:
            Thread(target=reader, args=(messages, gui), daemon=True).start()
        while True:
            if not stream.active:
                raise RuntimeError("音频设备已停止，请检查输出设备并重新启动")
            update()
            if check:
                if seq == 2 and not pending:
                    say({"text": "这一段用来测试停止按钮，现在应该听到中断。"})
                elif seq == 3:
                    if not pending:
                        raise RuntimeError("第三段过早结束，未验证中断")
                    first = pending[0].first_dac
                    if first is not None and now() >= first + .22:
                        stop()
                        say({"text": "已经恢复。"})
                        draining = True
            if draining and not pending:
                break
            try:
                kind, cmd = messages.get(timeout=.01)
            except Empty:
                continue
            if kind == "say":
                say(cmd)
            elif kind == "stop":
                update()
                stop()
            elif kind == "drain":
                draining = True
            elif kind == "quit":
                break
            elif kind == "error":
                raise RuntimeError(cmd)
        emit("exit")
    finally:
        buf.cancel.set()
        tasks.put(None)
        if stream is not None:
            stream.abort()
            stream.close()
        worker.join(timeout=2)


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    mode = args.add_mutually_exclusive_group()
    mode.add_argument("--gui", action="store_true")
    mode.add_argument("--check", action="store_true", help="连续两段，打断第三段，再读一句")
    options = args.parse_args()
    sys.stdout = sys.stderr  # Keep library diagnostics out of the event channel.
    try:
        run(options.gui, options.check)
    except KeyboardInterrupt:
        emit("interrupted")
        sys.exit(130)
    except Exception as exc:
        emit("error", message=str(exc))
        sys.exit(1)
