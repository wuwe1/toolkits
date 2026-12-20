# skydive-reader

A small Mac window for reading Chinese text aloud with a local Qwen3-TTS voice.
Submit a passage with Return or **朗读**. Submit more while it plays. **停止** or Esc interrupts
playback and clears the queue. Expand **已读** to revisit completed passages, newest first.
History lasts until you close the window.

From the toolkits directory on Apple silicon, macOS 14 or later:

```sh
nix run --offline .#skydive-reader
nix run --offline .#skydive-reader -- --check
printf '我们开始吧。\n接下来，一起读论文。\n' | nix run --offline .#skydive-reader -- --stdin
```

For a local build with Xcode and no Nix daemon, run `./skydive-reader/build.sh` and then
`./skydive-reader/build/bin/skydive-reader`. The same flags work on that command. The app
bundle lives at `skydive-reader/build/Applications/SkydiveReader.app`.

## Local inputs

The package ships the Swift UI and the Python worker. It expects these existing local files:

- `~/.cache/uv/environments-v2/mlx-tts-4cf5c39ac12bf632/bin/python`, with mlx-audio 0.6.9,
  NumPy and sounddevice.
- The cached main snapshot of `mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16` under
  `~/.cache/huggingface/hub`, including the speech tokenizer.
- `~/Documents/Skydive/ganyu_01.wav`, paired with “你好，我们一起来读这篇论文吧。这篇文章想重新思考信息的含义。”

The worker runs offline. It loads the model and reference once, warms up silently and opens a
24 kHz mono Core Audio output via sounddevice before reporting ready. Each submission goes to
one `generate(stream=True, streaming_interval=0.16)` call. The interval describes the audio in
a regular chunk. Actual time to generate it depends on the Mac. The audio callback drains the
FIFO in order. A passage enters history after the stream clock reaches its last scheduled frame.

## Checks

Exit the window first to avoid loading a second model. `--check` speaks two passages, interrupts
the third and speaks a fourth. Expect done events for 1, 2 and 4, a stopped event after 3 starts,
then exit. Listen for dropouts and confirm the interruption. In the window, stop with another
passage queued and verify both unfinished passages stay out of history.

- `first_ms` measures synthesis start to first PCM block.
- `output_ms` estimates submission to the first frame at the DAC, including time in the queue.
  Device timestamps cannot measure acoustic onset or account for leading silence.
- `compute_ms` sums time spent advancing the generator. `generation_ms` includes waiting for
  space in the audio queue. `gaps` counts discontinuities longer than 2 ms within a passage.

With `--stdin`, send one passage per line. Use `/stop` to interrupt and clear, or `/quit`
or EOF to drain and exit.

`nix build --offline --no-link .#checks.aarch64-darwin.skydive-reader` checks the Swift model
and messages. To test the queue with numbered samples and no audio device, run
`~/.cache/uv/environments-v2/mlx-tts-4cf5c39ac12bf632/bin/python -B skydive-reader/Tests/test_reader.py`.
