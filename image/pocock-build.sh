#!/usr/bin/env bash
# Bau im Workflow pocock: ruft Matt Pococks Skills nacheinander auf, jeden Schritt mit frischem Kontext.
# Sie dürfen nur per /befehl gestartet werden, deshalb macht das die Factory und nicht der Agent.
#   tickets → implement → finish      neuer Bau
#   change  → finish                  Rückgabe aus der Abnahme oder Änderungswunsch
# Den Einstieg liest es aus /work/pocock-step: Der Runner schreibt ihn bei neuem Bau, Rückgabe und Änderungswunsch,
# danach hält jeder Schritt ihn aktuell. So geht es nach Rückfrage, Fehler oder Abbruch beim unterbrochenen Schritt weiter.
# Aufruf vom entrypoint im Repo-Ordner: pocock-build.sh <playbook>. Erwartet: REPO, ISSUE, BRANCH, MODEL, FACTORY_DEFAULT_BRANCH.
set -uo pipefail
ROOT="${FACTORY_ROOT:-/factory}" WORK="${FACTORY_WORK:-/work}"
WF="$ROOT/workflows/pocock" STEP_FILE="$WORK/pocock-step"
PLAYBOOK="${1:?}" ISSUE_URL="https://github.com/$REPO/issues/$ISSUE"
log() { echo "[factory] $*"; }

# claude -p bricht Hintergrund-Agenten sonst 10 Minuten nach der letzten Runde ab
export CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=2700000
# Sub-Agents starten keine weiteren (/code-review ruft sich sonst selbst auf), und höchstens zwei laufen gleichzeitig
export CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1 CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS=2
# Pushen erst nach grünem factory-verify (image/hooks/pre-push), auch in den Worktrees der Sub-Agents
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0="$ROOT/hooks"
# Worktrees im Repo-Ordner sind keine uncommitteten Änderungen
EXCLUDE=$(git rev-parse --git-path info/exclude); mkdir -p "$(dirname "$EXCLUDE")"
grep -qxF '/.claude/worktrees/' "$EXCLUDE" 2>/dev/null || echo '/.claude/worktrees/' >> "$EXCLUDE"

: > "$WORK/claude.jsonl"; : > "$WORK/claude.err"
CODE=0 STEP_START=0 # STEP_START = Zeilen in claude.jsonl vor dem aktuellen Schritt

# Hat der Agent einen Endstand gemeldet (Rückfrage, Fehlschlag …)? Dann folgt kein weiterer Schritt.
reported_end() {
  case "$(jq -r '.status // empty' "$WORK/status.json" 2>/dev/null)" in question|failed|rejected|approved|accepting|review) return 0 ;; esac
  return 1
}

step_text() {
  local t; t=$(cat "$WF/steps/$1.md")
  t=${t//'$FACTORY_DEFAULT_BRANCH'/"$FACTORY_DEFAULT_BRANCH"}
  t=${t//'$ISSUE'/"$ISSUE"}
  printf '%s' "$t"
}

# Schritt, /befehl (oder leer). Rückgabe 0 = es geht weiter
run_step() {
  local prompt
  echo "$1" > "$STEP_FILE"
  STEP_START=$(wc -l < "$WORK/claude.jsonl")
  log "Schritt $1 ${2:+($2)}"
  prompt="${2:+$2 $ISSUE_URL

}$(step_text "$1")

$(cat "$WORK/prompt.md")"
  # Matts Skills sind Nutzer-Skills; die eingebauten gleichen Namens (code-review) sind hier abgeschaltet
  # Über stdin, damit der Auftrag nicht in der Befehlszeile steht (siehe entrypoint.sh)
  claude -p \
    --append-system-prompt-file "$PLAYBOOK" \
    --add-dir "$ROOT/workflows" \
    --settings '{"disableBundledSkills":true}' \
    --model "$MODEL" \
    --dangerously-skip-permissions \
    --output-format stream-json --verbose \
    >> "$WORK/claude.jsonl" 2>> "$WORK/claude.err" < <(printf '%s' "$prompt")
  CODE=$?
  [ $CODE -eq 0 ] || return 1
  reported_end && return 1
  if bg_stopped; then
    factory-report failed "Im Schritt $1 hat Claude Code Hintergrund-Agenten nach 45 Minuten Wartezeit abgebrochen. Der Schritt ist unvollständig."
    return 1
  fi
}

# Meldung von Claude Code selbst, nicht Text, den ein Agent nur gelesen hat
bg_stopped() {
  grep -q "Background tasks still running" "$WORK/claude.err" && return 0
  jq -Rr 'fromjson? | select(.type == "system") | tostring' "$WORK/claude.jsonl" | grep -c "Background tasks still running" >/dev/null
}

tickets() {
  local n
  factory-report architecture "Spec wird in Tickets zerlegt (/to-tickets)" >/dev/null
  rm -f "$WORK/zerlegung.md"
  run_step tickets /to-tickets || return 1
  n=$(gh issue view "$ISSUE" -R "$REPO" --json subIssues --jq '.subIssues.totalCount' 2>/dev/null)
  if ! [[ "$n" =~ ^[1-9][0-9]*$ ]]; then
    factory-report failed "Nach /to-tickets hat das Issue keine Sub-Issues. Darf der Token der Factory Issues anlegen und verknüpfen?"
    return 1
  fi
  # Mit Marker, damit spätere Läufe die Zerlegung nicht für eine Aussage des Menschen halten
  if [ -s "$WORK/zerlegung.md" ]; then
    { echo "<!-- software-factory:tickets:build -->"; echo "### 🧩 Zerlegung in Tickets"; echo; cat "$WORK/zerlegung.md"; } \
      | FACTORY_COMMENT=1 gh issue comment "$ISSUE" -R "$REPO" --body-file - >/dev/null || log "Zerlegung konnte nicht kommentiert werden"
  fi
}

implement() {
  factory-report implementing "Tickets werden umgesetzt (/implement-spec)" >/dev/null
  run_step implement /implement-spec || return 1
  save_worktrees
  local open n missing=""
  if ! open=$(gh issue view "$ISSUE" -R "$REPO" --json subIssues --jq '.subIssues.nodes[] | select(.state == "OPEN") | .number'); then
    factory-report failed "Die Tickets ließen sich nach der Umsetzung nicht abfragen."
    return 1
  fi
  for n in $open; do
    git log --first-parent --format=%s "origin/$FACTORY_DEFAULT_BRANCH..refs/heads/$BRANCH" | grep -ciE "ticket[ /#]*$n([^0-9]|\$)" >/dev/null || missing="$missing #$n"
  done
  if [ -n "$missing" ]; then
    factory-report failed "Nach /implement-spec fehlen Tickets auf dem Branch:$missing. Ein Kommentar setzt dort fort."
    return 1
  fi
}

change() {
  factory-report implementing "Befunde bzw. Änderungswunsch werden umgesetzt (/implement)" >/dev/null
  run_step change /implement
}

# Übrig gebliebene Worktrees der Sub-Agents stören Lint und Tests. Ihre Commits bleiben auf den Branches,
# Uncommittetes kommt in den Stash. Lässt es sich nicht sichern, bleibt der Worktree stehen.
save_rest() {
  local s sha name; name=$(basename "$1")
  s=$(git -C "$1" status --porcelain) && sha=$(git -C "$1" rev-parse HEAD) || return 1
  # Commits ohne Branch wären nach dem Entfernen nicht mehr erreichbar
  git -C "$1" symbolic-ref -q HEAD >/dev/null || git branch -f "rest/$name-${sha:0:7}" "$sha" || return 1
  [ -z "$s" ] || git -C "$1" stash push -q -u -m "Rest aus $name"
}
save_worktrees() {
  git worktree prune
  git worktree list --porcelain | sed -n 's/^worktree //p' | tail -n +2 | while IFS= read -r w; do
    save_rest "$w" || { log "Worktree $w nicht gesichert, bleibt stehen"; continue; }
    git worktree remove --force --force "$w" # zweimal: auch gesperrte
  done
}

finish() {
  save_worktrees
  factory-report verifying "Pflicht-Checks und Pull Request" >/dev/null
  run_step finish ""
}

case "$(cat "$STEP_FILE" 2>/dev/null)" in
  implement) implement && finish ;;
  change) change && finish ;;
  finish) finish ;;
  *) tickets && implement && finish ;;
esac

# Eine Gesamtzeile für den Runner: Kosten, Runden und Dauer aller Schritte zusammen. Ein Aufruf kann mehrere
# result-Zeilen schreiben (Hintergrund-Agenten), die Kosten darin sind je Sitzung aufgelaufen.
LAST=$(tail -n "+$((STEP_START + 1))" "$WORK/claude.jsonl" | jq -Rrs '[split("\n")[] | fromjson? | select(.type == "result")] | last.result // ""')
TOTAL=$(jq -Rc 'fromjson? | select(.type == "result")' "$WORK/claude.jsonl" | jq -s -c --arg last "$LAST" '{type: "result", subtype: "factory-total",
  is_error: (to_entries | group_by(.value.session_id // .key) | map(last.value.is_error // false) | any), num_turns: (map(.num_turns // 0) | add // 0),
  duration_ms: (map(.duration_ms // 0) | add // 0), total_cost_usd: (to_entries | group_by(.value.session_id // .key) | map(map(.value.total_cost_usd // 0) | max) | add // 0),
  result: $last}')
echo "$TOTAL" >> "$WORK/claude.jsonl"
exit $CODE
