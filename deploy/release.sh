#!/usr/bin/env bash
# Release one image tag on the box, with a way back (20 Sep 2026).
#
#   ./release.sh <tag>        pull api+web at <tag>, start, wait for both health
#                             checks; on failure roll back to the last good tag
#   ./release.sh rollback     leave the release that is live now for the one
#                             before it, by hand
#
# Called by .github/workflows/deploy.yml over SSH after images are pushed;
# usable by hand from the Lightsail terminal too. The last tag that passed
# health is remembered in .last_good, so a bad build never becomes "current",
# and the one that was good before it in .prev_good.
#
# Run against a pretend docker by backend/tests/releaseScript.test.mjs.
set -euo pipefail
cd "$(dirname "$0")"

TAG="${1:?usage: release.sh <tag>|rollback}"
PREV="$(grep '^TAG=' .env | cut -d= -f2)"
LAST_GOOD="$(cat .last_good 2>/dev/null || true)"
PREV_GOOD="$(cat .prev_good 2>/dev/null || true)"

# WHERE "BACK" IS (27 Dec 2026)
#   This used to read .last_good and nothing else. But a release that passes
#   health IS the last good one from that moment, so the command released the
#   same tag onto itself and said "live" - on the one day it is needed, when a
#   build is healthy and still broken. So: from a release that never passed,
#   back is .last_good; from one that did, it is the one before it.
ROLLBACK=""
if [ "$TAG" = "rollback" ]; then
  ROLLBACK=1
  TAG="$LAST_GOOD"
  [ "$TAG" != "$PREV" ] || TAG="$PREV_GOOD"
  [ -n "$TAG" ] || { echo "no earlier release is remembered here - release its tag by hand: Actions > deploy > Run workflow, or ./release.sh <12-character sha>"; exit 1; }
  echo "▸ rolling back to $TAG"
fi

set_tag() { sed -i "s/^TAG=.*/TAG=$1/" .env; }
healthy() {
  # Both containers report healthy within ~90 s, or it did not work.
  for _ in $(seq 1 30); do
    a=$(docker inspect -f '{{.State.Health.Status}}' shopmaster-api-1 2>/dev/null || echo none)
    w=$(docker inspect -f '{{.State.Health.Status}}' shopmaster-web-1 2>/dev/null || echo none)
    [ "$a" = healthy ] && [ "$w" = healthy ] && return 0
    sleep 3
  done
  return 1
}

# Caddy is told about a changed Caddyfile here.
#
# The file is a bind mount, and the deploy workflow refreshes it from main on
# every run - but a changed file on disk is not a changed container, so
# `compose up` leaves Caddy running its old config. Validate first and only
# reload if it parses: a broken Caddyfile that is never loaded is harmless, one
# that is loaded takes the site down. If Caddy itself refuses the file on
# reload, it goes on serving the previous one.
#
# THE RESTART (27 Dec 2026)
#   A reload travels through Caddy's admin endpoint, and until today the
#   Caddyfile said `admin off`, so not one reload had ever worked. A Caddy that
#   started with it off cannot be told to turn it on - it has to start again,
#   once. That is the only case in which this restarts it.
refresh_caddy() {
  if ! docker compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
    echo "▸ caddy config did not validate - left as it was"
  elif docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
    echo "▸ caddy reloaded"
  elif docker compose exec -T caddy wget -q -O /dev/null http://127.0.0.1:2019/config/ >/dev/null 2>&1; then
    echo "▸ caddy refused the new config - it is still serving the previous one"
  elif docker compose restart -t 5 caddy >/dev/null 2>&1; then
    echo "▸ caddy restarted - its admin endpoint was off, so it could not be reloaded"
  else
    echo "▸ caddy could not be reloaded or restarted - look at: docker compose logs caddy"
  fi
}

# Keep the disk clean: the running release and the one before it stay, older
# ones go.
#
# `docker image prune` alone removed nothing (27 Dec 2026): it only takes
# images WITHOUT a tag, and every release has one. So the old tags are named
# here. An image a container uses is never on the list (and docker refuses it
# anyway). Forty at a time: the first clean-up finds months of releases, and
# the deploy that runs it must not hit its own ten-minute limit. The rest go
# with the next releases.
tidy_images() {
  local used old
  used="$(docker ps -a --format '{{.Image}}')" || return 0
  old="$(docker image ls --format '{{.Repository}}:{{.Tag}}' \
    | grep -E '/shopmaster-pro-(api|web):' \
    | grep -vE ":(<none>|$TAG|${PREV_GOOD:-$TAG})\$" \
    | grep -vxF "${used:-none}" \
    | head -n 40)"
  # Unquoted on purpose: one image per word.
  # shellcheck disable=SC2086
  [ -z "$old" ] || docker image rm $old
  docker image prune -f
}

echo "▸ release $TAG (current $PREV)"
set_tag "$TAG"
# Nothing has been started yet, so a pull that fails leaves the box as it was -
# .env included, or the next `compose up` by hand would look for a tag that is
# not there. A rollback goes on without it: that image is still on the disk,
# and the registry being away is no reason to stay on a broken release.
if ! docker compose pull --quiet; then
  if [ -z "$ROLLBACK" ]; then
    set_tag "$PREV"
    echo "✗ could not pull $TAG - nothing changed, still on $PREV"
    exit 1
  fi
  echo "▸ could not pull $TAG - using the copy on this box"
fi

# `up` inside the `if`, because it can fail (27 Dec 2026). The web waits for a
# healthy API, so when the API never gets there compose exits with an error -
# and `set -e` ended the script on that line, with the shop down and the
# rollback below never reached.
if docker compose up -d --remove-orphans && refresh_caddy && healthy; then
  if [ -n "$ROLLBACK" ] && [ "$LAST_GOOD" != "$TAG" ]; then
    # The release just left passed health and a person still judged it broken.
    # It is not a "good" one to come back to.
    PREV_GOOD=""
  elif [ "$LAST_GOOD" != "$TAG" ]; then
    PREV_GOOD="$LAST_GOOD"
  fi
  echo "$PREV_GOOD" > .prev_good
  echo "$TAG" > .last_good
  echo "✓ $TAG is live"
  # Housekeeping never turns a live release red.
  tidy_images >/dev/null 2>&1 || true
  exit 0
fi

# The containers' last words stay on the box (27 Dec 2026). What this script
# prints ends up in the Actions log, the repository is public, and the API's log
# names customers' orders. Taken now, because the way back below replaces the
# containers and their logs go with them.
FAILURE_LOG="$PWD/last-failure.log"
rm -f "$FAILURE_LOG"
(umask 077 && docker compose logs --tail=200 api web > "$FAILURE_LOG" 2>&1) || true
echo "✗ $TAG did not become healthy - why is on the box: $FAILURE_LOG"
LAST="${LAST_GOOD:-$PREV}"
if [ -n "$LAST" ] && [ "$LAST" != "$TAG" ]; then
  echo "▸ rolling back to $LAST"
  set_tag "$LAST"
  if docker compose up -d --remove-orphans && healthy; then
    echo "✓ back on $LAST"
  else
    echo "✗ rollback also unhealthy - look on the box: docker compose logs api web"
  fi
fi
exit 1
