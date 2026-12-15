# backstage

Every launchd job on this Mac in one window: what it runs, when, who installed it, and how it is
doing, in plain words. Start, restart or stop a job; a daemon asks for an administrator's password.

```sh
backstage        # opens Backstage.app
```

It reads what `launchctl` and the plists in launchd's folders say, every five seconds while open.
launchd does not record when a job last ran, so "last wrote to its log" stands in for it. Apple's
own jobs are hidden until View → Show Apple's Jobs. macOS 14 or later.
