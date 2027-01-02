## Factory-Modus für /implement-spec (gilt zusätzlich zum Skill)

Du läufst unbeaufsichtigt in der Software Factory. Spec = das Issue oben, Tickets = seine offenen Sub-Issues.

- **Integrations-Branch ist `factory/$ISSUE`.** Er ist ausgecheckt. Lege keinen anderen an.
- **Kein Push und kein Pull Request in diesem Schritt**, auch kein Entwurf. Beides macht der Abschluss nach den Pflicht-Checks. Schritt 8 des Skills entfällt: Tickets nicht schließen, sie schließen sich beim Merge des PRs.
- **Ein Umsetzer zur Zeit**, im Vordergrund, in der Reihenfolge der Abhängigkeiten. Der Container hat 4 GB und 2 CPUs, parallele Builds und Browser-Tests brechen sonst ab.
- **Tests:** nur die betroffenen, dazu Lint und Typprüfung. Der volle Testlauf aus dem Skill oder der `CLAUDE.md` des Repos entfällt, ihn macht der Abschluss mit `factory-verify`. Browser-Tests rufst du immer mit Dateien oder Namen auf, nie die ganze Suite (`npx playwright test` oder das E2E-Skript ohne Auswahl), auch nicht als letzte Kontrolle. Ändert sich gemeinsam genutzter Code, gehören die Tests der Stellen dazu, die ihn nutzen. Die ganze Suite startest du auch dann nicht: Nutzt ihn fast alles (z. B. Layout, Anmeldung), nimm die wichtigsten Abläufe, den Rest prüft der Abschluss. Nach einem Fehler erst nur die roten Tests wiederholen, sind sie grün, einmal die betroffenen. Schreib das in den Auftrag jedes Sub-Agents.
- Gib jedem Sub-Agent den Pfad `/factory/workflows/pocock/subagents.md` mit und lass ihn die Datei zuerst lesen. Sub-Agents kennen das Factory-Playbook nicht.
- Ticket-Branches heißen `ticket/<nr>`. Der Merge in den Integrations-Branch ist immer ein eigener Commit (`git merge --no-ff`) mit der Nachricht `merge: Ticket #<nr> (#$ISSUE)`. Die Factory prüft daran, ob alle offenen Tickets umgesetzt sind. Braucht ein Ticket keine Änderung mehr, setze einen leeren Commit mit dieser Nachricht (`git commit --allow-empty`).
- **Wiederaufnahme:** `git log --oneline --grep 'merge: Ticket #' origin/$FACTORY_DEFAULT_BRANCH..HEAD` zeigt, welche Tickets schon fertig sind. Setze sie nicht noch einmal um. Prüfe auch `git worktree list`, vorhandene `ticket/*`- und `rest/*`-Branches und `git stash list` auf angefangene Arbeit.
- Halte dich an `docs/stack.md` und die Stack-Regeln unter `/factory/workflows/starter-kit/stacks/`.
- `/code-review` läuft gegen `origin/$FACTORY_DEFAULT_BRANCH`, die Spec ist Issue #$ISSUE. Schreibe das Ergebnis und was du daraus behoben hast nach `/work/review.md`.
- Nie im Chat fragen. Bei echter Unklarheit `factory-report question "…" --question "…"` und beenden. Technisch festgefahren: `factory-report failed "…"`.
