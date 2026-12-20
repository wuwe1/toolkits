# Mac icons

![Skydive Reader, Ghostty Theme Picker, Peek and Quick Look at 256, 32 and 16 pixels](preview.png)

From left to right, a blue speech bubble, a color-shifting Ghostty ghost with a terminal
prompt, two purple cards and a folded orange document. Backstage and Drop keep their
existing artwork and build steps.

Run `Icons/make-icons.sh` from the repository root on a Mac. The Swift packer reads the four
tiles of [Artwork.png](Artwork.png) in row order, fits their continuous corners to an 824-pixel
body on a transparent 1024-pixel canvas, and adds a soft shadow. The original tiles are about
560 pixels across, so the largest representation is upscaled. If the layout changes, update
the pixel bounds in `make-icons.swift`.

The packer writes each app's `Icon/AppIcon.icns`, checks that ImageIO can decode all ten
standard and Retina representations, and regenerates this preview from those entries.
The Nix packages use the packed icons directly.

`bundle.sh` installs each bundle and its command. Peek and Quick Look remain accessory apps
launched with arguments from the terminal. Their bundles live under libexec and have no
persistent Dock tile.
