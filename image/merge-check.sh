#!/usr/bin/env bash
# Letzte Prüfung vor dem automatischen Merge: genau der Commit MERGE_SHA, ohne Agent.
# Der Runner holt den Quellcode vorher nach /work/repo. Dieser Container bekommt keine Zugangsdaten.
# Ergebnis: /work/verify.json (von factory-verify) und der Exit-Code.
set -euo pipefail
WORKDIR="${FACTORY_WORK:-/work}"
cd "$WORKDIR/repo"
git checkout --quiet --detach "${MERGE_SHA:?}"
[ "$(git rev-parse HEAD)" = "$MERGE_SHA" ] || { echo "Falscher Commit ausgecheckt." >&2; exit 2; }
# Wie im Job-Container: Tests dürfen selbst committen
git config --global user.name "Software Factory"
git config --global user.email "factory@localhost"

INSTALL=$(jq -r '.install // empty' .factory/setup.json)
if [ -n "$INSTALL" ]; then
  echo "[merge-check] Installation: $INSTALL"
  bash -lc "$INSTALL" > "$WORKDIR/setup.log" 2>&1 </dev/null || { echo "Installation fehlgeschlagen." | tee -a "$WORKDIR/setup.log" >&2; exit 3; }
fi
# Fester Pfad: Was die Installation in den PATH legt, darf das Prüfprogramm nicht überdecken
exec "${FACTORY_VERIFY:-/usr/local/bin/factory-verify}"
