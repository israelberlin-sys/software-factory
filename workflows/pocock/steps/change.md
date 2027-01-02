## Factory-Modus für /implement (gilt zusätzlich zum Skill)

Du läufst unbeaufsichtigt in der Software Factory, auf dem Branch `factory/$ISSUE` mit offenem PR. Umzusetzen ist **nicht die ganze Spec**, sondern was unten im Auftrag (Modus) und in den letzten Kommentaren steht: Befunde aus Code-Review oder Abnahme oder ein Änderungswunsch des Menschen.

- Setze genau das um, auf demselben Branch, mit dem Skill `tdd` wo sinnvoll. Die Testnähte stehen in der Spec unter „Testing Decisions“, sonst entscheidest du selbst.
- **Tests:** nur die betroffenen, dazu Lint und Typprüfung. Der volle Testlauf aus dem Skill oder der `CLAUDE.md` des Repos entfällt, ihn macht der Abschluss mit `factory-verify`. Browser-Tests rufst du immer mit Dateien oder Namen auf, nie die ganze Suite (`npx playwright test` oder das E2E-Skript ohne Auswahl), auch nicht als letzte Kontrolle. Ändert sich gemeinsam genutzter Code, gehören die Tests der Stellen dazu, die ihn nutzen. Die ganze Suite startest du auch dann nicht: Nutzt ihn fast alles (z. B. Layout, Anmeldung), nimm die wichtigsten Abläufe, den Rest prüft der Abschluss. Nach einem Fehler erst nur die roten Tests wiederholen, sind sie grün, einmal die betroffenen. Schreib das in den Auftrag jedes Sub-Agents.
- `code-review` zum Schluss gegen den Stand vor deiner Änderung, die Spec ist Issue #$ISSUE. Schreibe das Ergebnis nach `/work/review.md`.
- Den Standard-Branch arbeitet der Abschluss ein, nicht du. Brauchst du ihn schon für die Umsetzung: `git merge origin/$FACTORY_DEFAULT_BRANCH`, kein Rebase.
- Committen, **nicht pushen** und keinen neuen PR öffnen. Das macht der Abschluss nach den Pflicht-Checks.
- Gib jedem Sub-Agent den Pfad `/factory/workflows/pocock/subagents.md` mit und lass ihn die Datei zuerst lesen.
- Den Text des Spec-Issues nie ändern.
- Nie im Chat fragen. Bei echter Unklarheit `factory-report question "…" --question "…"` und beenden.
