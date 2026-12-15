#!/usr/bin/env bash
# Installs Session Manager on Linux (a Raspberry Pi too) or macOS, for this account, and sets it up:
#
#   bash install.sh worker <manager-address> [--code-stdin] [--roots ~/work,~/projects] [--name pi-kitchen] [--version v1.2.3] [--no-service]
#   bash install.sh manager [--port 7400] [--public-names manager.example.ts.net] [--version v1.2.3] [--no-service]
#   bash install.sh update [--version v1.2.3]
#
# Download it, read it, then run it (never pipe it into a shell unseen):
#   curl -fsSLo install-session-manager.sh https://raw.githubusercontent.com/carldavis352/SessionManager/master/deploy/install.sh
#   less install-session-manager.sh
#   bash install-session-manager.sh worker https://manager.example.ts.net:7443
#
# A worker asks for the pairing code (or reads it from stdin with --code-stdin): it is never on a
# command line, where it would be kept in shell history and shown to other programs.
#
# What it does: checks for Node.js 24 (and says how to get it), fetches the app into
# ~/.session-manager/app (the newest release unless --version or --ref names another; git, or a
# release tarball checked against the release's SHA256SUMS), installs its packages without running
# their install scripts (then builds only the terminal library), builds the dashboard for a manager,
# puts a `session-manager` command in ~/.local/bin, then runs `session-manager worker join` or
# `session-manager manager init` and installs the service. It never uses sudo itself, except to run a
# Node.js setup script you have been shown and agreed to.
#
#   --version vX.Y.Z   the release to install (default: the newest)
#   --ref <ref>        a branch or tag instead (SM_REF does the same)
#   SM_REPO            git repository to install from (default: the project's on GitHub)
#   SM_TARBALL         a release's .tar.gz to use instead of git; its SHA-256 must be listed in the
#                      SHA256SUMS file published beside it (SM_TARBALL_SUMS to give another address)
#   SM_APP_DIR         where the app goes (default: ~/.session-manager/app)
set -euo pipefail
umask 077

REPO=${SM_REPO:-https://github.com/carldavis352/SessionManager.git}
REF=${SM_REF:-}
APP_DIR=${SM_APP_DIR:-$HOME/.session-manager/app}
NODESOURCE=https://deb.nodesource.com/setup_26.x
SUMS_NAME=SHA256SUMS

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
  worker) [ $# -ge 1 ] || usage ;;
  manager | update) ;;
  *) usage ;;
esac

# Options this script takes for itself; the rest go to the session-manager command.
URL=""
CODE_FILE=""
SERVICE=yes
PASS=()
if [ "$ROLE" = worker ]; then URL=$1; shift; fi
while [ $# -gt 0 ]; do
  case $1 in
    --version) [ $# -ge 2 ] || usage; REF=$2; shift ;;
    --ref) [ $# -ge 2 ] || usage; REF=$2; shift ;;
    --no-service) SERVICE=no ;;
    --service) SERVICE=yes ;;
    --code-stdin)
      # Read now, before anything else can take stdin, into a file only this account can read.
      CODE_FILE=$(mktemp)
      trap 'rm -f "$CODE_FILE"' EXIT
      IFS= read -r code_line || true
      printf '%s\n' "$code_line" > "$CODE_FILE"
      unset code_line
      ;;
    *) PASS+=("$1") ;;
  esac
  shift
done
if [ "$ROLE" = worker ] && [[ ${PASS[0]:-} =~ ^[0-9A-Za-z]{4}-?[0-9A-Za-z]{4}-?[0-9A-Za-z]{4}-?[0-9A-Za-z]{4}$ ]]; then
  fail "leave the pairing code off the command line: it is asked for (or give --code-stdin and pipe it in)"
fi

# ---- Node.js 24 ----------------------------------------------------------------------------------
node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

if ! command -v node >/dev/null || [ "$(node_major)" -lt 24 ]; then
  say "Session Manager needs Node.js 24 or newer$(command -v node >/dev/null && echo " (this is $(node -v))")."
  if [ "$(uname -s)" = Darwin ]; then
    say "Install it with Homebrew (brew install node) or nvm (nvm install 26), then run this again."
    exit 1
  fi
  if command -v apt-get >/dev/null && command -v curl >/dev/null \
     && ask "Download NodeSource's setup script for Node.js 26, show it to you, and then decide whether to run it with sudo?"; then
    setup=$(mktemp)
    curl -fsSL "$NODESOURCE" -o "$setup"
    "${PAGER:-less}" "$setup" || true
    if ask "Run it with sudo, then install nodejs with apt-get?"; then
      sudo bash "$setup"
      sudo apt-get install -y nodejs
    fi
    rm -f "$setup"
  fi
  if ! command -v node >/dev/null || [ "$(node_major)" -lt 24 ]; then
    say "Get Node.js 26 (24 or newer works) one of these ways, then run this again:"
    say "  Debian, Ubuntu, Raspberry Pi OS: NodeSource ($NODESOURCE): download it, read it, run it with sudo, then sudo apt-get install -y nodejs"
    say "  any Linux, no sudo: nvm (https://github.com/nvm-sh/nvm), then: nvm install 26"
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

# ---- Which version -------------------------------------------------------------------------------
# The newest release (the highest vX.Y.Z tag), unless one was named.
if [ -z "$REF" ] && [ -z "${SM_TARBALL:-}" ]; then
  command -v git >/dev/null || fail "git is needed (or give SM_TARBALL, a release .tar.gz)"
  REF=$(git ls-remote --tags --refs "$REPO" 'v*' 2>/dev/null | sed -n 's#.*refs/tags/\(v[0-9]*\.[0-9]*\.[0-9]*\)$#\1#p' | sort -t. -k1.2,1n -k2,2n -k3,3n | tail -n 1 || true)
  if [ -z "$REF" ]; then
    REF=master
    say "Warning: there is no release yet, so this installs the newest code on master, which has not been through a release."
  fi
fi
[ -n "$REF" ] && say "Installing ${REF}"
[[ -z "$REF" || $REF =~ ^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$ ]] || fail "--version/--ref must be a tag or branch name"

# ---- The app -------------------------------------------------------------------------------------
sha256_of() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

fetch_app() {
  mkdir -p "$(dirname "$APP_DIR")"
  chmod 700 "$(dirname "$APP_DIR")" 2>/dev/null || true
  if [ -n "${SM_TARBALL:-}" ]; then
    command -v curl >/dev/null || fail "curl is needed to download $SM_TARBALL"
    local tarball sums staging name expected actual
    tarball=$(mktemp)
    sums=$(mktemp)
    staging=$(mktemp -d)
    name=${SM_TARBALL##*/}
    curl -fsSL "$SM_TARBALL" -o "$tarball"
    curl -fsSL "${SM_TARBALL_SUMS:-${SM_TARBALL%/*}/$SUMS_NAME}" -o "$sums" || fail "could not download $SUMS_NAME for $name: not installing a file that cannot be checked"
    expected=$(awk -v n="$name" '$2 == n || $2 == "*" n { print $1 }' "$sums" | head -n 1)
    actual=$(sha256_of "$tarball")
    [ -n "$expected" ] || fail "$SUMS_NAME does not list $name"
    [ "$expected" = "$actual" ] || fail "$name does not match its SHA-256 in $SUMS_NAME: not installed"
    tar -xzf "$tarball" --strip-components=1 -C "$staging"
    rm -f "$tarball" "$sums"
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
  # A release is its tag: the repository says 0.0.0-development, so a copy made from a tag is stamped
  # with that version (a release tarball already is), and `session-manager manager pair` and the
  # dashboard then give join commands for the same version.
  if [ -z "${SM_TARBALL:-}" ] && [[ $REF =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    "$NODE" "$APP_DIR/scripts/stamp-version.ts" "$REF" "$APP_DIR" >/dev/null || say "Warning: could not record the version $REF in $APP_DIR/package.json."
  fi
  chmod -R go-w "$APP_DIR"
  say "Session Manager is in $APP_DIR"
}

install_packages() {
  local manager=$1
  cd "$APP_DIR"
  # No package's install script runs, except the terminal library's build, asked for by name.
  if [ "$manager" = yes ]; then
    # The dashboard is built with the development tools, which are removed again afterwards.
    npm ci --ignore-scripts --no-audit --no-fund --loglevel=error
    npm rebuild esbuild --no-audit --no-fund --loglevel=error
    npm run --silent build:web
    npm prune --omit=dev --no-audit --no-fund --loglevel=error
  else
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error
  fi
  if [ "$ROLE" = worker ] || [ -f "${SM_DATA_DIR:-$HOME/.session-manager}/worker.json" ]; then
    npm rebuild node-pty --no-audit --no-fund --loglevel=error || true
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
    fetch_app
    install_packages no
    install_command
    join=(worker join "$URL" "--$([ "$SERVICE" = yes ] && echo service || echo no-service)")
    [ -n "$CODE_FILE" ] && join+=(--code-file "$CODE_FILE")
    "${CLI[@]}" "${join[@]}" ${PASS[@]+"${PASS[@]}"}
    ;;
  manager)
    fetch_app
    install_packages yes
    install_command
    "${CLI[@]}" manager init ${PASS[@]+"${PASS[@]}"}
    if [ "$SERVICE" = yes ]; then
      data_args=()
      for ((i = 0; i < ${#PASS[@]}; i++)); do
        [ "${PASS[$i]}" = --data-dir ] && data_args=(--data-dir "${PASS[$((i + 1))]}")
      done
      "${CLI[@]}" service install --role manager ${data_args[@]+"${data_args[@]}"}
    fi
    ;;
esac
