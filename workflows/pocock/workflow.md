# Workflow: Matt Pocock

Nutzt die Skills aus [mattpocock/skills](https://github.com/mattpocock/skills) (MIT-Lizenz) unverändert und auf festem Stand (`image/Dockerfile`). Alles Factory-Eigene steht in diesem Ordner und in `image/pocock-build.sh`. Einrichtung und Bedienung: `docs/pocock-workflow.md` im Factory-Repo.

Gilt nur für Issues mit dem zusätzlichen Label `pocock`, und nur für Features mit Spec. Bugs und kleine Änderungen laufen über den Standard-Workflow.

## Ablage

- **Spec:** das GitHub Issue selbst (Vorlage aus `/to-spec`). Die Factory ändert den Issue-Text nie, der Runner prüft das.
- **Tickets:** Sub-Issues des Spec-Issues mit nativen Abhängigkeiten, ohne Label.
- **Domänen-Doku:** `GLOSSARY.md` und `docs/adr/` im Repo. **Konfiguration der Skills:** `docs/agents/*.md`.
- **Stack und Prüfbefehle:** `docs/stack.md` und `.factory/setup.json`. Stack-Regeln: `/factory/workflows/starter-kit/stacks/<name>.md`.

## Zuordnung zu den Factory-Phasen

- **Prüfung** (eigener Lauf, entwickelt nichts): vollständige Spec, prüfbar, widerspruchsfrei, im Stack? Bei Freigabe Testszenarien nach `/scenarios/scenarios.md` (außerhalb des Repos).
- **Bau** (`image/pocock-build.sh`, jeder Schritt mit frischem Kontext, Anweisungen in `steps/`):
  1. `tickets`: `/to-tickets` ohne Rückfrage; die Zerlegung kommt zur Info ins Spec-Issue
  2. `implement`: `/implement-spec`, lokal auf `factory/<nummer>`, inkl. `/code-review`
  3. `finish`: `factory-verify`, erst dann Push, Pull Request und Meldung `built`
- **Rückgabe aus Code-Review oder Abnahme, Änderungswunsch:** `change` (`/implement` mit den Befunden), dann `finish`.
- **Nach Rückfrage, Fehler oder Abbruch:** weiter beim unterbrochenen Schritt.
- **Code-Review** (nur mit `inspectModel`, eigener Lauf, anderes Modell): nur Code lesen. Blockierende Befunde → zurück in den Bau (max. 2 Runden in Folge).
- **Abnahme** (eigener Lauf, neuer Agent): Spec, Kriterien der Tickets und Testszenarien im Browser. Bestanden → **Review**, sonst zurück in den Bau (max. 2 Runden).

Sub-Agents kennen das Playbook nicht. Ihre Regeln stehen in `subagents.md`.
