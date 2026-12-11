# ghostty-theme-picker

A macOS window listing the themes [Ghostty](https://ghostty.org) ships, each with a swatch of its
background, foreground and palette. Pick one for light mode and one for dark mode; Ghostty shows it
at once. Search by name; by default only themes of the mode being picked are listed.

    nix run 'github:wuwe1/toolkits?dir=ghostty-theme-picker'

It writes `theme = light:A,dark:B` to `~/.config/ghostty/theme` and sends Ghostty `SIGUSR2`, which
reloads its config. Ghostty's config has to include that file:

    config-file = ?theme

If `~/.config/ghostty/theme` is a symlink, it writes where the link points, so the theme can live
in a dotfiles repo. Tested with Ghostty 1.4 on macOS 26.
