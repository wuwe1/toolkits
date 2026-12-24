# toolkits

Small tools, each in its own directory. One flake builds them all:

    nix run github:wuwe1/toolkits#<tool>
    nix profile install github:wuwe1/toolkits#<tool>

- [asr](asr): speech to text on Apple silicon, one model (Qwen3-ASR) for every program: `asr-server`, the OpenAI Audio API with the model kept loaded, and `asr` for files
- [canvas](canvas): living documentation on a zoomable canvas: adapters (shell commands) print what a project's code, tests and running app say, `canvas.json` says what goes on which page, and it is redrawn as the code changes. Not in the flake: run `node canvas/server/canvas.ts` from a checkout, after `npm ci`
- [drop](drop): one directory as a web page on your tailnet: browse it, play its recordings, and drop files, folders, pasted images, text or a new recording into its `inbox`. It has no login: put it behind `tailscale serve` (`drop -listen unix:/run/drop.sock directory`).
- [gh-attachment](gh-attachment): upload images or videos as GitHub user attachments and print their URLs, with gh's token
- [health](health): what a Linux machine would want you to know, on demand over ssh: failed units, nearly full disks, ZFS pools (exits 1 when one is wrong)
- [ghostty-theme-picker](ghostty-theme-picker): pick Ghostty's light and dark theme, and see it at once (macOS)
- [macctl](macctl): operate macOS apps via JSON, including background AX controls and Numbers tables
- [mirror](mirror): what Syncthing is doing with this machine's folders, on one terminal screen: what has arrived, what is on its way, and why a folder has stopped. Into a pipe it is one line a folder, for scripts and agents
- [peek](peek): record a single window or keep windows, videos, files, herdr panes or the camera in a floating stack (macOS)
- [proxies](proxies): the nodes of a Clash/mihomo subscription: `proxies speed` measures each through mihomo itself (download speed, latency, UDP answers; a table or JSON), `proxies convert` prints them as sing-box outbounds
- [quicklook](quicklook): Finder's Quick Look panel from the terminal (macOS)
- [sessions](sessions): Claude Code sessions across projects and terminals: resume, save and restore into herdr, render as an image
- [skydive-reader](skydive-reader): read Chinese passages aloud in order with a local Qwen3 voice and revisit finished cards (Apple silicon)
- [skypipe](skypipe): send a file or a command's output into a running Skydive session as your next message (macOS)
