#!/bin/zsh
# Builds "Agent Deck.app" and installs it into ~/Applications.
set -euo pipefail
cd "$(dirname "$0")/.."

npx next build
# Omit previous desktop bundles and repository metadata copied by file tracing.
rm -rf .next/standalone/dist .next/standalone/.git

STAGE=dist/stage
rm -rf "$STAGE" && mkdir -p "$STAGE"
cp desktop/main.cjs desktop/ghostty.cjs desktop/preload.cjs desktop/package.json "$STAGE/"
cp -R .next/standalone "$STAGE/server"
mkdir -p "$STAGE/server/scripts"
cp scripts/{deck-terminal,browser-recheck,residents,resident-hosts,resident-transfer,resident-handoff,resident-publish,resident-repositories,resident-git,resident-mac,resident-outbound,resident-broker,resident-companions,resident-cloud,resident-codex,resident-native,resident-threads,resident-skills,resident-permissions,resident-projects,resident-access,resident-verification,resident-sessions,resident-approvals,resident-delivery,resident-location,resident-worktree,resident-node,resident-dependencies,resident-checkpoint,resident-tasks,resident-delegation,resident-plans,resident-execution,resident-routing,resident-provider,agent-runner,mission-board,mission-capacity,mission-quota,mission-worker,team-worker,verification,qa-plan}.mjs "$STAGE/server/scripts/"
# The detached worker loads Playwright dynamically, outside Next's dependency trace.
mkdir -p "$STAGE/server/node_modules/playwright-core"
cp -R node_modules/playwright-core/. "$STAGE/server/node_modules/playwright-core/"
mkdir -p "$STAGE/server/node_modules/semver"
cp -R node_modules/semver/. "$STAGE/server/node_modules/semver/"
mkdir -p "$STAGE/server/node_modules/smol-toml"
cp -R node_modules/smol-toml/. "$STAGE/server/node_modules/smol-toml/"
mkdir -p "$STAGE/server/.next"
cp -R .next/static "$STAGE/server/.next/static"
[ -d public ] && cp -R public "$STAGE/server/public"

ARCH=$(uname -m); [ "$ARCH" = "x86_64" ] && ARCH=x64
npx @electron/packager "$STAGE" "Agent Deck" \
  --platform=darwin --arch="$ARCH" --out=dist --overwrite \
  --electron-version="$(node -p "require('electron/package.json').version")" \
  --app-bundle-id=local.agentdeck \
  --icon=desktop/icon.icns \
  --extend-info=desktop/Info.extra.plist \
  --no-prune --asar=false

if [[ "${1:-}" == "--no-install" ]]; then
  echo "Built: $PWD/dist/Agent Deck-darwin-$ARCH/Agent Deck.app"
  exit 0
fi
mkdir -p ~/Applications
rm -rf ~/Applications/"Agent Deck.app"
cp -R "dist/Agent Deck-darwin-$ARCH/Agent Deck.app" ~/Applications/
echo "Installed: ~/Applications/Agent Deck.app"
