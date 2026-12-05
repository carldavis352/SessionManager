#!/usr/bin/env bash
# Run on the manager's computer: installs (or updates) the worker on other Linux or macOS computers
# you can reach over ssh, such as a Raspberry Pi, each joined with a pairing code of its own and
# started as a service.
#
#   deploy/install-remote.sh pi-kitchen workstation            # ssh names (from ~/.ssh/config, or user@host)
#   deploy/install-remote.sh pi-kitchen -- --roots ~/work      # anything after -- goes to `worker join`
#   deploy/install-remote.sh --update pi-kitchen               # bring an installed one up to date
#
# For each computer it makes a pairing code here (`session-manager manager pair`), copies
# deploy/install.sh there over ssh and runs it, sending the code over the ssh connection's input
# (never on a command line, here or there). The code is good once and for 15 minutes; no token is
# ever copied. The computer gets the same release as this manager when it is one. Each computer
# needs Node.js 24 (install.sh says how) and, on Linux, python3, make and g++.
#
#   SM_MANAGER_URL  the address computers reach this manager at (default: its tailnet name, https when served so)
#   SM_REPO, SM_REF, SM_TARBALL  passed on to install.sh there
set -euo pipefail
cd "$(dirname "$0")/.."

UPDATE=no
TARGETS=()
JOIN_ARGS=()
while [ $# -gt 0 ]; do
  case $1 in
    --update) UPDATE=yes ;;
    --) shift; JOIN_ARGS=("$@"); break ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) TARGETS+=("$1") ;;
  esac
  shift
done
[ ${#TARGETS[@]} -gt 0 ] || { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

CLI=(node src/cli/main.ts)
PASS_ENV=""
for name in SM_REPO SM_REF SM_TARBALL; do
  [ -n "${!name:-}" ] && PASS_ENV+="$name=$(printf '%q' "${!name}") "
done

for TARGET in "${TARGETS[@]}"; do
  echo "=== $TARGET"
  # The script goes over the connection into a file there and runs from it.
  REMOTE=$(ssh -o BatchMode=yes -o ConnectTimeout=15 "$TARGET" 'f=$(mktemp) && cat > "$f" && echo "$f"' < deploy/install.sh)
  RUN="bash $(printf '%q' "$REMOTE")"
  CLEAN="rc=\$?; rm -f $(printf '%q' "$REMOTE"); exit \$rc"
  if [ "$UPDATE" = yes ]; then
    ssh -o BatchMode=yes "$TARGET" "${PASS_ENV}${RUN} update; ${CLEAN}" < /dev/null
    continue
  fi
  NAME=${TARGET##*@}
  NAME=${NAME%%.*}
  PAIRED=$("${CLI[@]}" manager pair --name "$NAME" ${SM_MANAGER_URL:+--url "$SM_MANAGER_URL"})
  CODE=$(printf '%s\n' "$PAIRED" | sed -n 's/^Pairing code[^:]*: \([0-9A-Z-]*\)$/\1/p')
  URL=$(printf '%s\n' "$PAIRED" | sed -n 's/^Manager address used: \([^ ]*\).*$/\1/p')
  VERSION=$(printf '%s\n' "$PAIRED" | sed -n 's/.*--version \(v[0-9][0-9.]*\).*/\1/p' | head -n 1)
  [ -n "$CODE" ] && [ -n "$URL" ] || { echo "Could not make a pairing code for $TARGET:" >&2; echo "$PAIRED" >&2; exit 1; }
  QUOTED=""
  for arg in "$URL" --code-stdin --name "$NAME" --service ${VERSION:+--version "$VERSION"} ${JOIN_ARGS[@]+"${JOIN_ARGS[@]}"}; do
    QUOTED+=" $(printf '%q' "$arg")"
  done
  printf '%s\n' "$CODE" | ssh -o BatchMode=yes "$TARGET" "${PASS_ENV}${RUN} worker${QUOTED}; ${CLEAN}"
  unset CODE PAIRED
done
