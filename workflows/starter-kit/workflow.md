# Workflow: Starter Kit

Basiert auf dem [AI Coding Starter Kit](https://github.com/AlexPEClub/ai-coding-starter-kit) von Alex Sprogis, angepasst für die Factory.

## Aufgabenteilung

- **Du (lokal mit Claude Code):** Spec schreiben mit `/write-spec` (Interview), prüfen, auf den Standard-Branch pushen, mit `/to-factory` an die Factory übergeben. Die Spec ist die Basis für alles und wird von dir abgenommen.
- **Factory (auf dem Server):** Architektur, Umsetzung, QA, Pull Request.
- **Du:** Pull Request prüfen und mergen.

Die lokalen Skills liegen unter `local-skills/` im Factory-Repo. Kopiere sie in `.claude/skills/` deines Projekts.

## Ablage

Pro Feature ein Ordner, Spec, Architektur und Testbericht getrennt:

```
features/
  INDEX.md                         Übersicht aller Features + nächste freie ID
  PROJ-3-genre-sortierung/
    spec.md                        WAS: User Stories, Akzeptanzkriterien, Edge Cases (Vertrag, von dir)
    design.md                      WIE: Komponenten, Datenmodell, Tech-Entscheidungen (Factory)
    qa-report.md                   ERGEBNIS: Testlauf gegen die Akzeptanzkriterien (Factory)
```

## Zuordnung zu den Factory-Phasen

- **Prüfung** (eigener, kurzer Lauf, baut nichts)
  - Feature: Spec vorhanden? Jedes Akzeptanzkriterium testbar? Widerspruchsfrei, passend zum Stack, Voraussetzungen erfüllt?
  - Bug: Ist klar, was falsch ist und was stattdessen passieren soll?
  - Kleine Änderung (Titel beginnt mit `Änderung:`): ohne Spec zulässig, Grenzen stehen im Playbook
  - Bei Freigabe: Testszenarien für die Abnahme schreiben (`/scenarios/scenarios.md`, außerhalb des Repos, der Entwickler-Agent sieht sie nie)
  - Ergebnis: **Freigegeben**, **Rückfrage** oder **Abgelehnt** (ein Feature ohne Spec wird immer abgelehnt)
- **Bau** (startet automatisch, sobald ein Platz frei ist)
  - Schritt **Architektur** → Skill `architecture` → `design.md` (Bug und kleine Änderung: Ist nachstellen, roter Test)
  - Schritt **Umsetzung** → Skill `build` (Bug und kleine Änderung: nur das Nötige)
  - Schritt **Tests** → Skill `qa` → `qa-report.md`
  - Ergebnis: Pull Request → **Code-Review** (nur mit `inspectModel`: eigener Lauf, anderes Modell, liest nur den Code) → **Abnahme**
- **Abnahme** (eigener Lauf, neuer Agent, entwickelt nichts)
  - Kennt nur Spec (sonst das Issue), Testszenarien und den PR-Branch. Startet die App und testet jedes Szenario im Browser.
  - Bestanden → **Review**. Nicht bestanden → Befunde zurück in die Entwicklung (max. 2 Runden, danach Review mit „Bitte genau prüfen")

## Status auf dem Board

Neu → In Prüfung → (Rückfrage | Abgelehnt) → Freigegeben → In Arbeit (Schritt: Architektur · Umsetzung · Tests) → (Code-Review) → Abnahme → Review → Fertig. Technische Fehler: Fehlgeschlagen (ein Kommentar startet einen neuen Versuch).

## Status in `features/INDEX.md`

`Roadmap` (noch ohne Spec) → `Planned` (Spec fertig), beides pflegst du lokal. Ab der Übergabe zeigen Issue und Board den Stand. Die Factory ändert die Datei nicht: Sonst kollidieren alle offenen Pull Requests an dieser einen Tabelle.

## Einen anderen Workflow verwenden

Die Factory ist nicht an diesen Workflow gebunden. Ein Workflow ist ein Ordner unter `workflows/<name>/` mit
- `workflow.md`: welcher Skill in welcher Stage läuft und wo Ergebnisse abgelegt werden
- `skills/`: die Skills (werden im Job-Container als Nutzer-Skills installiert)

Das Playbook (`playbooks/factory.md`) bleibt gleich: Stages melden, bei Unklarheit fragen, Checks, PR. Auswahl über `workflow` in der Factory-Config.
