---
name: to-factory
description: Check a feature spec, a bug or a small change and hand it over to the Software Factory as a GitHub issue with the factory label, including prerequisites it has to wait for. Use after /write-spec, once the spec is committed and pushed, or directly for bugs and small changes.
argument-hint: "PROJ-X, issue number, or a short description of a bug or small change"
user-invocable: true
disable-model-invocation: true
---

# An die Software Factory übergeben

Prüft einen Auftrag und übergibt ihn an die Software Factory. Was hier auffällt, kostet keine Ablehnung auf dem Server.

## Welcher Weg?

- **`PROJ-X`** → „Feature mit Spec“
- **Nummer eines Issues** → `gh issue view <nummer> --json number,title,body,state,labels,url`. Hat der Text die Abschnitte einer Spec aus `/to-spec` (Problem Statement, Solution, User Stories, Testing Decisions), gilt „Spec aus `/to-spec`“. Steht dort eine Zeile `Spec: features/…`, gilt „Feature mit Spec“ mit diesem Issue statt eines neuen, `PROJ-X` steht im Pfad. Sonst „Fehler oder kleine Änderung“.
- **Freier Text** → „Fehler oder kleine Änderung“. Beschreibt er neues Verhalten: an `/write-spec` verweisen und aufhören.

Ist das Issue geschlossen, das sagen und aufhören. Hat es schon das Label `factory`, nicht noch einmal übergeben: Steht es auf `factory:rejected`, den Mangel mit den Prüfungen unten beheben und dem Nutzer sagen, dass ein kurzer Kommentar im Issue die Factory neu prüfen lässt. Sonst den Stand nennen und aufhören.

## Prüfungen für jeden Weg

**Reihenfolge:** Erst muss der Text des Issues fertig sein, dann kommt das Label `factory`. Ab dem Label beginnt der Server innerhalb einer Minute.

1. **Verbotene Pfade.** Auf dem Stand von GitHub lesen: `git fetch origin`, dann `git show origin/<standard-branch>:.factory/setup.json` (Feld `protected`, reguläre Ausdrücke, kann fehlen) und `docs/stack.md`. Verlangt der Auftrag eine Änderung an einem solchen Pfad oder einen Dienst, den der Stack nicht vorsieht, kann die Factory ihn so nicht fertigstellen. Dem Nutzer sagen, welcher Teil das ist, und vorschlagen, ihn herauszunehmen und von Hand zu machen. Nicht übergeben, bevor das geklärt ist.
2. **Voraussetzungen.** Braucht der Auftrag etwas, das noch nicht gemergt ist?
   - Features aus dem Abschnitt „Abhängigkeiten“ der Spec: Issue suchen mit `gh issue list --label factory --state all --limit 500 --json number,title,state,stateReason,labels`. Der Titel muss mit genau `<PROJ-X>:` beginnen, `PROJ-1` ist nicht `PROJ-10`.
   - Fertig ist ein Issue mit Label `factory:done` oder eines, das als umgesetzt geschlossen ist.
   - Nicht fertig → in den Text des neuen Issues kommt eine eigene Zeile, genau in dieser Form und ohne weiteren Text: `Braucht: #120, #121`. Das Issue wartet dann in „Neu“ und startet von selbst, sobald alle genannten fertig sind.
   - Gibt es für eine Voraussetzung kein Issue: im Code auf dem Standard-Branch nachsehen, ob sie schon gebaut ist. Wenn nicht, dem Nutzer sagen, dass diese zuerst übergeben werden muss, und aufhören.
   - Ändert ein offenes Issue mit Label `factory` erkennbar dieselbe zentrale Datei, dem Nutzer vorschlagen, auch darauf mit `Braucht:` zu warten. Das erspart einen Merge-Konflikt. Er entscheidet.
   - Nur Nummern aus diesem Repo. Nie das eigene Issue nennen und keine Kreise bilden (A wartet auf B, B auf A).
3. **Ein Thema je Issue.** Sind es zwei unabhängige Themen, zwei Issues vorschlagen.

## Spec aus `/to-spec` (Argument ist eine Issue-Nummer)

Die Spec ist dann das Issue selbst und läuft über den Workflow `pocock`. Die Wege unten entfallen.

1. Das Issue ist offen und hat alle Abschnitte der Spec? Sonst abbrechen und sagen, was fehlt. Dann die „Prüfungen für jeden Weg“. Eine nötige Zeile `Braucht: #…` kommt jetzt ganz oben in den Text, mit Zustimmung des Nutzers, denn der Text ist die Spec.
2. `git fetch origin` und prüfen, dass `GLOSSARY.md` und `docs/adr/` auf dem Standard-Branch auf GitHub aktuell sind. Fehlt etwas: fragen, ob du committen und pushen sollst.
3. Fragen, ob der Nutzer die Spec im Issue gelesen hat und freigibt. Ohne klares Ja nicht weiter: Mit dem nächsten Schritt beginnt der Server.
4. Beide Labels in einem Befehl: `gh issue edit <nummer> --add-label pocock --add-label factory`
5. Issue-Link nennen. Den Issue-Text ab jetzt nicht mehr ändern, Ergänzungen als Kommentar. Ausnahme: Solange das Issue in „Neu“ wartet, darf die Zeile `Braucht:` geändert werden.

## Fehler oder kleine Änderung (ohne Spec)

Maßgeblich sind die Grenzen im Abschnitt „Kleine Änderung“ des Factory-Playbooks. Hier vorab prüfen, was sonst zur Ablehnung führt:

1. **Was ist es?** Fehler: Etwas verhält sich anders als vorgesehen. Kleine Änderung: Etwas Vorhandenes soll sich anders verhalten. Alles andere ist ein Feature → `/write-spec`.
2. **Ist und Soll** stehen konkret da: Seite oder Ablauf, was heute passiert, was stattdessen passieren soll. Bei Fehlern dazu, wie man ihn auslöst. Fehlt etwas, den Nutzer fragen, nicht selbst ausdenken.
3. **Grenzen, nur bei kleinen Änderungen:** genau ein abgegrenztes Verhalten; keine neue Seite, kein neuer Ablauf, kein neuer Dienst, keine neue Abhängigkeit, keine Änderung am Datenmodell, nichts an Anmeldung, Rechten oder dem Löschen von Daten. Eine Grenze überschritten → `/write-spec`, sagen welche.
4. **Freitext:** Ändert der Auftrag, wie frei geschriebener Text gedeutet wird, müssen erlaubte Form und Umgang mit allem anderen feststehen (Spec des Features, früheres Issue oder Antwort des Nutzers). Beides ins Issue schreiben.
5. **Prüfungen für jeden Weg** von oben. Doppelte vermeiden: `gh issue list --label factory --state open --json number,title` nach demselben Thema durchsehen.
6. **Titel und Text** dem Nutzer zeigen und sein Ja abwarten:
   - Fehler: Titel sagt, was falsch ist, ohne Vorsatz. Kleine Änderung: Titel beginnt genau mit `Änderung: `, sonst verlangt die Factory eine Spec.
   - Text:
     ```
     Braucht: #120

     **Ist:** …
     **Soll:** …
     **So löst man es aus:** … (nur bei Fehlern)
     ```
     Die Zeile `Braucht:` nur, wenn es offene Voraussetzungen gibt.
7. **Übergeben:** neu mit `gh issue create --label factory --title "…" --body-file <datei>`. Gibt es das Issue schon: zuerst `gh issue edit <nummer> --title "…" --body-file <datei>`, danach in einem eigenen Befehl `gh issue edit <nummer> --add-label factory`. Nie das Label `pocock` setzen, jener Workflow lehnt Fehler und kleine Änderungen ab. Hängt es schon am Issue, vorher mit `--remove-label pocock` entfernen.
8. Rückmeldung wie unten in Schritt 6.

## Feature mit Spec (aus `/write-spec`, Argument PROJ-X)

1. **Spec finden:** `ls -d features/<PROJ-X>-*/` → darin muss `spec.md` liegen. Gibt es keine, abbrechen: „Für <PROJ-X> gibt es noch keine Spec. Erst `/write-spec`."

2. **Prüfen, dass die Spec auf GitHub liegt.** Die Factory liest sie vom Standard-Branch, nicht von deinem Rechner.
   - Standard-Branch: `gh repo view --json defaultBranchRef --jq .defaultBranchRef.name`
   - `git fetch origin` und prüfen, dass `spec.md` auf `origin/<standard-branch>` identisch ist: `git diff --quiet origin/<standard-branch> -- features/<ordner>/spec.md`
   - Ist sie lokal geändert, nicht committet oder nicht gepusht: dem Nutzer sagen, was fehlt, und fragen, ob du committen und pushen sollst. Nicht ungefragt pushen.

3. **Doppelte Übergabe vermeiden:** `gh issue list --label factory --state open --search "<PROJ-X> in:title" --json number,title`. Gibt es schon ein offenes Issue, dessen Link zeigen und abbrechen.

4. **Prüfungen für jeden Weg** von oben, gegen die ganze Spec.

5. **Issue anlegen:**
   - Titel: `<PROJ-X>: <Feature-Name aus der Spec>`
   - Label: `factory`
   - Text:
     ```
     Spec: features/<ordner>/spec.md
     Braucht: #120

     <ein Satz, worum es geht, aus den User Stories>

     **Akzeptanzkriterien (Kurzfassung):**
     - AK-1: …
     - AK-2: …

     _Die Spec ist der Vertrag. Die Factory baut danach und meldet sich hier bei Fragen._
     ```
   - Die Zeile `Braucht:` nur, wenn es offene Voraussetzungen gibt.
   - Befehl: `gh issue create --label factory --title "…" --body-file <datei>`
   - Gibt es das Issue schon (Aufruf mit Nummer): kein neues anlegen. Zuerst `gh issue edit <nummer> --title "…" --body-file <datei>`, danach in einem eigenen Befehl `gh issue edit <nummer> --add-label factory`.
   - `features/INDEX.md` hier **nicht** ändern. Der Status bleibt `Planned`, den Stand zeigen ab jetzt Issue und Board.

6. **Rückmeldung an den Nutzer:** Issue-Link und der Hinweis, dass die Factory es innerhalb einer Minute übernimmt, sobald ein Platz frei ist. Mit `Braucht:` stattdessen: worauf es wartet und dass es danach von selbst startet. Fortschritt über die Labels am Issue bzw. das Board.
