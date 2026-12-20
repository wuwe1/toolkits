# What a Linux machine would want you to know, on demand: run it over ssh (from a phone, say) when
# you look. Silence from the machine says more than any of it: it is off or off the network.
# Exits 1 when something below is wrong, so a script can ask too.
{
  lib,
  writeShellApplication,
  coreutils,
  gawk,
  procps,
  systemd,
}:
writeShellApplication {
  name = "health";
  # procps first: coreutils has an uptime too, without -p
  runtimeInputs = [
    procps
    coreutils
    gawk
    systemd
  ];
  text = ''
    bad=0
    echo "$(hostname): $(uptime -p), load $(cut -d' ' -f1-3 /proc/loadavg)"

    failed=$(systemctl --failed --no-legend --plain | awk '{print $1}')
    if [ -n "$failed" ]; then bad=1; echo "✗ failed units: $(echo "$failed" | tr '\n' ' ')"; else echo "✓ no failed units"; fi
    mine=$(systemctl --user --failed --no-legend --plain 2>/dev/null | awk '{print $1}')
    if [ -n "$mine" ]; then bad=1; echo "✗ failed units of $(id -un): $(echo "$mine" | tr '\n' ' ')"; fi

    full=$(df -P -x tmpfs -x devtmpfs -x overlay -x efivarfs | awk 'NR > 1 && $5 + 0 >= 90 {print $6 " " $5}')
    if [ -n "$full" ]; then bad=1; echo "✗ nearly full: $(echo "$full" | tr '\n' ',')"; else echo "✓ every disk under 90%"; fi

    # zpool only where ZFS is: it is not on this PATH, the system's is
    if command -v zpool >/dev/null; then
      pools=$(zpool status -x)
      if [ "$pools" = "all pools are healthy" ]; then echo "✓ $pools"; else bad=1; echo "✗ $pools"; fi
    fi
    exit "$bad"
  '';
  meta.platforms = lib.platforms.linux;
}
