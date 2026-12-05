#!/usr/bin/env bash
# Installs Session Manager on Linux (a Raspberry Pi too) or macOS, for this account, and sets it up:
#
#   bash install.sh worker <manager-address> <pairing-code> [--roots ~/work,~/projects] [--name pi-kitchen] [--no-service]
#   bash install.sh manager [--port 7400] [--public-names manager.example.ts.net] [--no-service]
#   bash install.sh update
#
# Download it, read it, then run it (never pipe it into a shell unseen):
#   curl -fsSLo install-session-manager.sh https://raw.githubusercontent.com/carldavis352/SessionManager/master/deploy/install.sh
#   less install-session-manager.sh
#   bash install-session-manager.sh worker http://manager.example.ts.net:7400 ABCD-EFGH-JKMN-PQRS
#
# What it does: checks for Node.js 24 (and says how to get it), fetches the app into
# ~/.session-manager/app (git, or a release tarball), installs its packages, builds the dashboard
# for a manager, puts a `session-manager` command in ~/.local/bin, then runs `session-manager worker
# join` or `session-manager manager init` and installs the service. It never uses sudo itself,
# except to run a Node.js setup script you have been shown and agreed to.
#
#   SM_REPO      git repository to install from (default: the project's on GitHub)
#   SM_REF       branch or tag (default: master)
#   SM_TARBALL   a .tar.gz of the app to use instead of git
#   SM_APP_DIR   where the app goes (default: ~/.session-manager/app)
set -euo pipefail

REPO=${SM_REPO:-https://github.com/carldavis352/SessionManager.git}
REF=${SM_REF:-master}
APP_DIR=${SM_APP_DIR:-$HOME/.session-manager/app}
NODESOURCE=https://deb.nodesource.com/setup_24.x

say() { printf '%s\n' "$*"; }
fail() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }
ask() { # ask "question" -> 0 for yes; no one to answer means no
  local answer
  [ -t 0 ] || return 1
  read -r -p "$1 [y/N] " answer || return 1
  [[ $answer == [yY]* ]]
}

usage() {
  sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
}

ROLE=${1:-}
[ -n "$ROLE" ] || usage
shift
case $ROLE in
  worker) [ $# -ge 2 ] || usage ;;
  manager | update) ;;
  *) usage ;;
esac

# ---- Node.js 24 ----------------------------------------------------------------------------------
node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

if ! command -v node >/dev/null || [ "$(node_major)" -lt 24 ]; then
  say "Session Manager needs Node.js 24 or newer$(command -v node >/dev/null && echo " (this is $(node -v))")."
  if [ "$(uname -s)" = Darwin ]; then
    say "Install it with Homebrew (brew install node@24) or nvm (nvm install 24), then run this again."
    exit 1
  fi
  if command -v apt-get >/dev/null && command -v curl >/dev/null \
     && ask "Download NodeSource's setup script for Node.js 24, show it to you, and then decide whether to run it with sudo?"; then
    setup=$(mktemp)
    trap 'rm -f "$setup"' EXIT
    curl -fsSL "$NODESOURCE" -o "$setup"
    "${PAGER:-less}" "$setup" || true
    if ask "Run it with sudo, then install nodejs with apt-get?"; then
      sudo bash "$setup"
      sudo apt-get install -y nodejs
    fi
  fi
  if ! command -v node >/dev/null || [ "$(node_major)" -lt 24 ]; then
    say "Get Node.js 24 one of these ways, then run this again:"
    say "  Debian, Ubuntu, Raspberry Pi OS: NodeSource ($NODESOURCE): download it, read it, run it with sudo, then sudo apt-get install -y nodejs"
    say "  any Linux, no sudo: nvm (https://github.com/nvm-sh/nvm), then: nvm install 24"
    exit 1
  fi
fi
NODE=$(command -v node)
say "Node.js $(node -v) ($NODE)"

# The terminal library (node-pty) is compiled on Linux: it needs a compiler.
if [ "$(uname -s)" = Linux ] && [ "$ROLE" != manager ]; then
  missing=()
  for tool in python3 make g++; do command -v "$tool" >/dev/null || missing+=("$tool"); done
  if [ ${#missing[@]} -gt 0 ]; then
    fail "the terminal library is built on install and needs ${missing[*]}. On Debian, Ubuntu or Raspberry Pi OS: sudo apt-get install -y python3 make g++"
  fi
fi

# ---- The app -------------------------------------------------------------------------------------
fetch_app() {
  mkdir -p "$(dirname "$APP_DIR")"
  chmod 700 "$(dirname "$APP_DIR")" 2>/dev/null || true
  if [ -n "${SM_TARBALL:-}" ]; then
    command -v curl >/dev/null || fail "curl is needed to download $SM_TARBALL"
    local tarball staging
    tarball=$(mktemp)
    staging=$(mktemp -d)
    curl -fsSL "$SM_TARBALL" -o "$tarball"
    tar -xzf "$tarball" --strip-components=1 -C "$staging"
    rm -f "$tarball"
    [ -f "$staging/package.json" ] || fail "$SM_TARBALL does not hold the app (no package.json)"
    rm -rf "$APP_DIR.old"
    [ -d "$APP_DIR" ] && mv "$APP_DIR" "$APP_DIR.old"
    mv "$staging" "$APP_DIR"
    rm -rf "$APP_DIR.old"
  elif [ -d "$APP_DIR/.git" ]; then
    git -C "$APP_DIR" fetch --quiet --depth 1 origin "$REF"
    git -C "$APP_DIR" checkout --quiet --force FETCH_HEAD
  else
    command -v git >/dev/null || fail "git is needed (or give SM_TARBALL, a release .tar.gz)"
    [ -e "$APP_DIR" ] && fail "$APP_DIR exists and is not a git checkout: move it away first"
    git clone --quiet --depth 1 --branch "$REF" "$REPO" "$APP_DIR"
  fi
  say "Session Manager is in $APP_DIR"
}

install_packages() {
  local manager=$1
  cd "$APP_DIR"
  if [ "$manager" = yes ]; then
    # The dashboard is built with the development tools, which are removed again afterwards.
    npm ci --no-audit --no-fund --loglevel=error
    npm run --silent build:web
    npm prune --omit=dev --no-audit --no-fund --loglevel=error
  else
    npm ci --omit=dev --no-audit --no-fund --loglevel=error
  fi
  if [ "$ROLE" = worker ] || [ -f "${SM_DATA_DIR:-$HOME/.session-manager}/worker.json" ]; then
    "$NODE" -e "require('node-pty')" 2>/dev/null || say "Warning: the terminal library (node-pty) did not load; sessions cannot start until it does (npm rebuild node-pty)."
  fi
}

install_command() {
  local bin=$HOME/.local/bin
  mkdir -p "$bin"
  printf '#!/bin/sh\nexec "%s" "%s/src/cli/main.ts" "$@"\n' "$NODE" "$APP_DIR" > "$bin/session-manager"
  chmod 755 "$bin/session-manager"
  case ":$PATH:" in
    *":$bin:"*) ;;
    *) say "Add $bin to your PATH to type session-manager anywhere (or use $bin/session-manager)." ;;
  esac
}

CLI=("$NODE" "$APP_DIR/src/cli/main.ts")

case $ROLE in
  update)
    fetch_app
    data=${SM_DATA_DIR:-$HOME/.session-manager}
    install_packages "$([ -f "$data/manager.json" ] && echo yes || echo no)"
    install_command
    for part in manager worker; do
      [ -f "$data/$part.json" ] && "${CLI[@]}" service restart --role "$part"
    done
    say "Updated."
    ;;
  worker)
    url=$1 code=$2
    shift 2
    service=--service
    args=()
    for arg in "$@"; do
      case $arg in
        --no-service) service=--no-service ;;
        --service) ;;
        *) args+=("$arg") ;;
      esac
    done
    fetch_app
    install_packages no
    install_command
    "${CLI[@]}" worker join "$url" "$code" "$service" ${args[@]+"${args[@]}"}
    ;;
  manager)
    service=yes
    args=()
    for arg in "$@"; do
      case $arg in
        --no-service) service=no ;;
        *) args+=("$arg") ;;
      esac
    done
    fetch_app
    install_packages yes
    install_command
    "${CLI[@]}" manager init ${args[@]+"${args[@]}"}
    if [ "$service" = yes ]; then
      data_args=()
      for ((i = 0; i < ${#args[@]}; i++)); do
        [ "${args[$i]}" = --data-dir ] && data_args=(--data-dir "${args[$((i + 1))]}")
      done
      "${CLI[@]}" service install --role manager ${data_args[@]+"${data_args[@]}"}
    fi
    ;;
esac
