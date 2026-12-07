#!/usr/bin/env bash
# Shared release/validation tool bootstrap. No registry login or publication.
set -euo pipefail
test "$(uname -s)" = Linux
test "$(uname -m)" = x86_64
version=v1.8.6
sha256=1fbe93fc0783c2394d8012c8d6e50a59e98cb2cc2d216264cc69f405d0e21340
url="https://github.com/modelcontextprotocol/registry/releases/download/$version/mcp-publisher_linux_amd64.tar.gz"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 15 --max-time 120 --output "$work/publisher.tar.gz" "$url"
printf '%s  %s\n' "$sha256" "$work/publisher.tar.gz" | sha256sum --check -
tar -xzf "$work/publisher.tar.gz" -C "$work" mcp-publisher
test -f "$work/mcp-publisher"
test ! -L "$work/mcp-publisher"
install -m 0755 "$work/mcp-publisher" ./mcp-publisher
./mcp-publisher --help >/dev/null
