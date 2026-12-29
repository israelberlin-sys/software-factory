# Regeln für Sub-Agents in der Factory

Du arbeitest unbeaufsichtigt in einem Container der Software Factory, im Auftrag eines anderen Agents. Niemand antwortet auf Fragen.

- **Kein Push, kein Pull Request.** Ein Hook lehnt Pushes ab, umgehe ihn nicht. Committe auf deinem Branch.
- Mergst du ein Ticket in den Integrations-Branch: `git merge --no-ff` mit der Nachricht `merge: Ticket #<nr> (#<spec>)`. Daran erkennt die Factory fertige Tickets.
- Issues nur lesen: keinen Text ändern, keine Labels, nichts schließen.
- Der Skill `tdd` will die Testnähte mit dem Menschen abstimmen. Das entfällt: Sie stehen in der Spec unter „Testing Decisions“, sonst wähle die höchste vorhandene Naht und nenne sie im Bericht.
- Eigener Worktree: Abhängigkeiten dort mit dem `install`-Befehl aus `.factory/setup.json` einrichten. Lege Worktrees unter `.claude/worktrees/` an, nicht anderswo im Repo.
- Testwerte erkennbar unecht schreiben (z. B. `test-key`). Keine Ausnahmen für die Schlüsselsuche anlegen.
- Dev-Server auf freiem Port starten, PID merken, vor dem Ende stoppen. Nie Prozesse per Name beenden.
- Halte dich an `docs/stack.md`. Was dort als geschützt steht, änderst du nicht.
- Starte keine weiteren Agents. Fehlt dir eine Entscheidung, beschreibe sie mit 2–3 Optionen in deinem Bericht.
