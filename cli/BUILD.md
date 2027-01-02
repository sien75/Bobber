# Building and upgrading Bobber

## Build from source

Building from source requires [Zig](https://ziglang.org/) 0.17.0, Python 3 and the `brotli` command. The first build downloads and verifies the pinned SQLite source.

```sh
cd cli
zig build
mkdir -p "$HOME/.local/bin"
install -m 755 zig-out/bin/bobber "$HOME/.local/bin/bobber"
export PATH="$HOME/.local/bin:$PATH"
cd ..
```

## If the SQLite download fails

If Zig cannot download SQLite, use the following steps in `cli` to download the same archive with curl and verify the extracted sources against `build.zig.zon` before building.

```sh
(set -e
tmp=$(mktemp -d)
curl -fLSs --retry 3 https://www.sqlite.org/2025/sqlite-amalgamation-3510100.zip -o "$tmp/sqlite.zip"
unzip -q "$tmp/sqlite.zip" -d "$tmp/src"
hash=$(zig fetch "$tmp/src")
grep -F "\"${hash}\"" build.zig.zon
mkdir -p zig-pkg
if [ ! -d "zig-pkg/$hash" ]; then mv "$tmp/src" "zig-pkg/$hash"; fi
zig build)
```

## Testing and packaging

Run these commands from `cli/`.

- `zig build test` uses temporary projects and local loopback ports.
- `zig build` keeps runtime safety checks enabled. `zig build -Doptimize=small --prefix zig-out/small` produces a smaller build with those checks disabled by default.
- Package only the executable. On Apple Silicon Macs, run `tar -czf zig-out/bobber-macos-arm64.tar.gz -C zig-out/bin bobber`.

## Upgrading to 0.3

- Run `bobber down` before upgrading. Check `AGENTS.md` for obsolete commands.
- Version 0.3 removed instance, gateway, group, session and trigger commands. Older plugins and group blueprints use the previous API.
- Existing directories and files stay in place. Register a new blueprint and import data as needed. Run external listeners separately.
