# sessions

Agent sessions across projects and terminals, and an archive that keeps them. Results print as JSON, errors as
`{"error": ...}` on stderr, so an agent can drive it as well as a person. `sessions` alone prints
the usage.

```sh
sessions resume                # pick a session from any project (fzf) and resume it in its directory
sessions save                  # write down the sessions running outside herdr, so their terminals can close
sessions restore [--dry-run]   # open them again as herdr workspaces; herdr restores them from then on
sessions shot 3                # the last 3 turns as one tall image, copied to the clipboard
sessions capture               # keep every Claude Code, Codex and Pi session file; run it every few minutes
sessions capture --check       # rebuild each file from the archive and compare it with the log
```

`save` and `restore` need herdr; `shot` needs pandoc and typst, and macOS for
the clipboard. `shot` draws in Ghostty's colors and font, so the picture looks like the terminal
it came from; code is highlighted with the 16 terminal colors. The Nix package brings fzf, herdr, pandoc and typst along.
