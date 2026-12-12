#!/usr/bin/env bash
# Trägt den eingeschränkten GitHub-Token für die Agent-Container ein. Als root auf dem Server ausführen.
# Die Eingabe bleibt unsichtbar und erscheint weder in der Ausgabe noch in der Befehls-Historie.
set -euo pipefail
FILE=/etc/software-factory/secrets.env
[ "$(id -u)" = 0 ] || { echo "Bitte mit sudo ausführen." >&2; exit 1; }
printf 'Fine-grained Token einfügen, dann Enter: '
read -rs T; echo
T=$(printf '%s' "$T" | tr -d '[:space:]')
case "$T" in github_pat_*) ;; *) echo "Abbruch: kein Fine-grained Token (github_pat_…)." >&2; exit 1 ;; esac
REPOS=$(printf 'Authorization: Bearer %s\n' "$T" | curl -fsS -H @- "https://api.github.com/user/repos?per_page=100" \
  | python3 -c 'import json,sys; print("\n".join("  %s%s" % (r["full_name"], "" if r["private"] else " (öffentlich, nur lesbar, falls nicht ausgewählt)") for r in json.load(sys.stdin)))') \
  || { echo "Abbruch: GitHub lehnt den Token ab." >&2; exit 1; }
# Muss dasselbe Konto sein wie beim Runner, sonst erkennt er die Meldungen der Factory nicht als seine
WHO=$(printf 'Authorization: Bearer %s\n' "$T" | curl -fsS -H @- https://api.github.com/user | python3 -c 'import json,sys; print(json.load(sys.stdin)["login"])')
RUNNER=$(HOME=/root gh api user --jq .login)
[ "$WHO" = "$RUNNER" ] || { echo "Abbruch: Token gehört $WHO, die Factory läuft als $RUNNER." >&2; exit 1; }
echo "Der Token sieht:"; echo "$REPOS"
printf 'So übernehmen? (ja/nein) '
read -r A
[ "$A" = ja ] || { echo "Abgebrochen, nichts geändert."; exit 1; }
umask 077
{ grep -v '^FACTORY_AGENT_GH_TOKEN=' "$FILE" || true; printf 'FACTORY_AGENT_GH_TOKEN=%s\n' "$T"; } > "$FILE.neu"
mv "$FILE.neu" "$FILE"
SINCE=$(date '+%Y-%m-%d %H:%M:%S')
systemctl restart software-factory
for _ in $(seq 30); do
  sleep 2
  STATE=$(journalctl -u software-factory --since "$SINCE" --no-pager | grep -o '"agentZugang":"[^"]*"' || true)
  [ -n "$STATE" ] && { echo "$STATE"; exit 0; }
done
echo "Start prüfen: journalctl -u software-factory -n 20"; exit 1
