---
name: to-factory
description: Hand an approved feature spec to the Software Factory by creating a GitHub issue with the factory label that points to the spec. Use after /write-spec, once the spec is committed and pushed.
argument-hint: "PROJ-X or issue number of a /to-spec spec"
user-invocable: true
disable-model-invocation: true
---

# An die Software Factory übergeben

Übergibt eine fertige, vom Menschen abgenommene Spec an die Software Factory.

## Spec aus `/to-spec` (Argument ist eine Issue-Nummer)

Die Spec ist dann das Issue selbst und läuft über den Workflow `pocock`. Die Schritte unten entfallen.

1. `gh issue view <nummer> --json number,title,body,state,labels,url`: offen, noch ohne Label `factory`, mit den Abschnitten der Spec (Problem Statement, Solution, User Stories, Testing Decisions)? Sonst abbrechen und sagen, was fehlt.
2. `git fetch origin` und prüfen, dass `GLOSSARY.md` und `docs/adr/` auf dem Standard-Branch auf GitHub aktuell sind. Fehlt etwas: fragen, ob du committen und pushen sollst.
3. Fragen, ob der Nutzer die Spec im Issue gelesen hat und freigibt. Ohne klares Ja nicht weiter: Mit dem nächsten Schritt beginnt der Server.
4. Beide Labels in einem Befehl: `gh issue edit <nummer> --add-label pocock --add-label factory`
5. Issue-Link nennen. Den Issue-Text ab jetzt nicht mehr ändern, Ergänzungen als Kommentar.

## Schritte (Spec aus `/write-spec`, Argument PROJ-X)

1. **Spec finden:** `ls -d features/<PROJ-X>-*/` → darin muss `spec.md` liegen. Gibt es keine, abbrechen: „Für <PROJ-X> gibt es noch keine Spec. Erst `/write-spec`."

2. **Prüfen, dass die Spec auf GitHub liegt.** Die Factory liest sie vom Standard-Branch, nicht von deinem Rechner.
   - Standard-Branch: `gh repo view --json defaultBranchRef --jq .defaultBranchRef.name`
   - `git fetch origin` und prüfen, dass `spec.md` auf `origin/<standard-branch>` identisch ist: `git diff --quiet origin/<standard-branch> -- features/<ordner>/spec.md`
   - Ist sie lokal geändert, nicht committet oder nicht gepusht: dem Nutzer sagen, was fehlt, und fragen, ob du committen und pushen sollst. Nicht ungefragt pushen.

3. **Doppelte Übergabe vermeiden:** `gh issue list --label factory --state open --search "<PROJ-X> in:title" --json number,title`. Gibt es schon ein offenes Issue, dessen Link zeigen und abbrechen.

4. **Issue anlegen:**
   - Titel: `<PROJ-X>: <Feature-Name aus der Spec>`
   - Label: `factory`
   - Text:
     ```
     Spec: features/<ordner>/spec.md

     <ein Satz, worum es geht, aus den User Stories>

     **Akzeptanzkriterien (Kurzfassung):**
     - AK-1: …
     - AK-2: …

     _Die Spec ist der Vertrag. Die Factory baut danach und meldet sich hier bei Fragen._
     ```
   - Befehl: `gh issue create --label factory --title "…" --body-file <datei>`
   - `features/INDEX.md` hier **nicht** ändern. Der Status bleibt `Planned`, den Stand zeigen ab jetzt Issue und Board.

5. **Rückmeldung an den Nutzer:** Issue-Link und der Hinweis, dass die Factory es innerhalb einer Minute übernimmt. Fortschritt über die Labels am Issue bzw. das Board.
