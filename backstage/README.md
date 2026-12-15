# backstage

Every launchd job on this Mac in one window, as launchd and the plists state it: label, pid, last
exit code, what starts it, and the app or package manager it came from; the selected job's
`launchctl print` fields, plist keys, files and log in the inspector. Start, restart or stop a job;
a daemon asks for an administrator's password.

```sh
backstage        # opens Backstage.app
```

It reads `launchctl` and the plists in launchd's folders every five seconds while open. Apple's
own jobs are hidden until View → Show Apple's Jobs. macOS 14 or later.
