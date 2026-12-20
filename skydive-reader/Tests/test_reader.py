"""Deterministic transport tests only. No audio device, MLX, playback or simulated speed claim."""
import sys
import io
import time
import threading
from pathlib import Path
from types import SimpleNamespace
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import reader as r

events = []
finished_stop = threading.Event()
playing = threading.Event()
finished_two = threading.Event()
calls = []
samples = []
aborts = []
def emit(event, **data):
    events.append((event, data.get("id")))
    if event == "done" and data["id"] == 2:
        finished_two.set()
    if event == "playing" and data["id"] == 3:
        playing.set()
    if event == "stopped":
        finished_stop.set()

def source():
    def generate(text):
        calls.append(text)
        k = {"你好。": 9, "我们一起读。": 1, "这是第二段。": 2, "请停止这一段。": 3,
             "不要播放。": 4, "重新开始。": 5}[text]
        for i in range(60 if k == 3 else 4):
            yield np.arange(997, dtype=np.float32) + k * 100000 + i * 997
    return generate

class Sink:
    def __init__(self, callback):
        self.callback = callback
        self.active = False
        self.time = 0
    def start(self):
        self.active = True
        self.thread = threading.Thread(target=self.consume)
        self.thread.start()
    def consume(self):
        while self.active:
            n = 353
            block = np.full((n, 1), -1, dtype=np.float32)
            clock = SimpleNamespace(outputBufferDacTime=self.time, currentTime=self.time)
            self.callback(block, n, clock, SimpleNamespace(output_underflow=False))
            samples.extend(block[block != 0].tolist())
            self.time += n / r.RATE
            time.sleep(.002)
    def abort(self, **kw):
        self.active = False
        self.thread.join()
        aborts.append(len(samples))
    def close(self): pass

def commands(messages, gui):
    def say(idx, text):
        messages.put(("say", dict(id=idx, text=text)))
    say(1, "我们一起读。")
    say(2, "这是第二段。")
    if not finished_two.wait(3):
        messages.put(("error", "two did not drain"))
        return
    say(3, "请停止这一段。")
    say(4, "不要播放。")
    if not playing.wait(3):
        messages.put(("error", "no playback"))
        return
    messages.put(("stop", {}))
    if not finished_stop.wait(3):
        messages.put(("error", "missing stop acknowledgement"))
        return
    say(5, "重新开始。")
    messages.put(("drain", {}))

r.emit = emit
r.run(source=source, output=Sink, reader=commands)
assert events == [('ready',None),('playing',1),('done',1),('playing',2),('done',2),
                  ('playing',3),('stopped',None),('playing',5),('done',5),('exit',None)], events
assert calls == ["你好。","我们一起读。","这是第二段。","请停止这一段。","重新开始。"], calls
N = 997 * 4
assert 0 < aborts[0]-N*2 < 60*997
expected = [*range(100000,100000+N), *range(200000,200000+N),
            *range(300000,300000+aborts[0]-2*N), *range(500000,500000+N)]
assert samples == expected
print("PASS fake PCM: two complete; interrupted third; queued fourth cancelled; fifth complete; exit")
events.clear()
calls.clear()
samples.clear()
sys.stdin = io.StringIO("我们一起读。\n这是第二段。\n/quit\n不要播放。\n")
r.run(source=source, output=Sink)
assert samples == expected[:2*N] and events == [('ready', None),('playing',1),('done',1),
                                               ('playing',2),('done',2),('exit',None)]
print("PASS stdin: 2 x 3988 unique samples in order and /quit drains")
