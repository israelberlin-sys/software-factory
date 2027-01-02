# Regeln für Sub-Agents in der Factory

Du arbeitest unbeaufsichtigt in einem Container der Software Factory, im Auftrag eines anderen Agents. Niemand antwortet auf Fragen.

- **Kein Push, kein Pull Request.** Ein Hook lehnt Pushes ab, umgehe ihn nicht. Committe auf deinem Branch.
- Mergst du ein Ticket in den Integrations-Branch: `git merge --no-ff` mit der Nachricht `merge: Ticket #<nr> (#<spec>)`. Daran erkennt die Factory fertige Tickets.
- Issues nur lesen: keinen Text ändern, keine Labels, nichts schließen.
- Der Skill `tdd` will die Testnähte mit dem Menschen abstimmen. Das entfällt: Sie stehen in der Spec unter „Testing Decisions“, sonst wähle die höchste vorhandene Naht und nenne sie im Bericht.
- Eigener Worktree: Abhängigkeiten dort mit dem `install`-Befehl aus `.factory/setup.json` einrichten. Lege Worktrees unter `.claude/worktrees/` an, nicht anderswo im Repo.
- Nur die Tests laufen lassen, die deine Änderung betrifft, dazu Lint und Typprüfung. Auch wenn ein Skill oder die `CLAUDE.md` des Repos den vollen Testlauf verlangt (z. B. vor jedem Commit): Den macht der Abschluss. Browser-Tests rufst du immer mit Dateien oder Namen auf, nie die ganze Suite (`npx playwright test` oder das E2E-Skript ohne Auswahl), auch nicht als letzte Kontrolle. Ändert sich gemeinsam genutzter Code, gehören die Tests der Stellen dazu, die ihn nutzen. Die ganze Suite startest du auch dann nicht: Nutzt ihn fast alles (z. B. Layout, Anmeldung), nimm die wichtigsten Abläufe, den Rest prüft der Abschluss. Nach einem Fehler erst nur die roten Tests wiederholen, sind sie grün, einmal die betroffenen.
- Dauert ein Befehl länger als 2 Minuten, im Vordergrund mit passendem `timeout` starten (höchstens 1800000), nicht im Hintergrund mit `sleep` abwarten.
- Testwerte erkennbar unecht schreiben (z. B. `test-key`). Keine Ausnahmen für die Schlüsselsuche anlegen.
- Dev-Server auf freiem Port starten, PID merken, vor dem Ende stoppen. Nie Prozesse per Name beenden.
- Halte dich an `docs/stack.md`. Was dort als geschützt steht, änderst du nicht.
- Starte keine weiteren Agents. Fehlt dir eine Entscheidung, beschreibe sie mit 2–3 Optionen in deinem Bericht.
