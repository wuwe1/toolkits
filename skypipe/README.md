# skypipe

Send text into a running Skydive session (OpenAI's voice-and-screen agent for macOS) as the next
thing you say, so it can read files and command output instead of looking at them on the screen.

```sh
git log --oneline -20 | skypipe --label "git log"
skypipe notes.md
```

Skydive has no tool for reading files and no API for its input; it does see the screen and type.
Tell it, in its custom instructions, to run `<command> | skypipe` in a terminal when it needs to
read something: the output arrives as its next input, headed `[skypipe: <label>]`.

Skydive's composer must be open and empty. Text longer than `--limit` characters (default 8000,
or `SKYPIPE_LIMIT`) goes as numbered pieces. The terminal that runs `skypipe` needs Accessibility
permission. The clipboard and the frontmost app are put back afterwards.

What arrives is read as if you had said it, so a file that gives orders can steer Skydive.
