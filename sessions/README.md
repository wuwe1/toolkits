# sessions

Claude Code sessions across projects and terminals. Results print as JSON, errors as
`{"error": ...}` on stderr, so an agent can drive it as well as a person. `sessions` alone prints
the usage.

```sh
sessions resume                # pick a session from any project (fzf) and resume it in its directory
sessions save                  # write down the sessions running outside herdr, so their terminals can close
sessions restore [--dry-run]   # open them again as herdr workspaces; herdr restores them from then on
sessions shot 3 -t mocha       # the last 3 turns as one tall image, copied to the clipboard
```

`save` and `restore` need herdr; `shot` needs pandoc and typst, and macOS for
the clipboard. The Nix package brings fzf, herdr, pandoc and typst along.
