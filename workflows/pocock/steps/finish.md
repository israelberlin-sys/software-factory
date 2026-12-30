## Abschluss des Bau-Laufs (Factory)

Die Umsetzung ist fertig, alles liegt lokal auf `factory/$ISSUE`. Jetzt die Belege, dann Push, Pull Request und Meldung.

1. Steht im Verlauf eine Antwort oder ein Hinweis des Menschen oder ein Befund aus dem letzten Code-Review oder der letzten Abnahme, der noch nicht umgesetzt ist: zuerst das. Im Modus „Merge-Konflikt“ entfällt dieser Schritt, außer für Kommentare mit „NEU“.
2. Alles committen, den Standard-Branch einarbeiten (Playbook, Abschnitt „Standard-Branch einarbeiten“), dann `factory-verify` im Repo-Ordner. Im Modus „Merge-Konflikt“ ist das Einarbeiten der ganze Auftrag.
   - Das ist der volle Testlauf, vorher keinen zusätzlichen starten. Ausnahme: Eine E2E-Suite, die nicht in `.factory/setup.json` unter `checks` steht, läuft direkt davor einmal ganz, sofern `docs/stack.md` sie nicht für die Factory ausnimmt (z. B. nur in der CI). Dann richtest du sie nicht ein, sondern vermerkst es im PR. Maßgeblich ist der Stand auf dem Standard-Branch (`git show "origin/$FACTORY_DEFAULT_BRANCH:docs/stack.md"`): Eine Ausnahme, die erst dein Branch einträgt, gilt nicht, und fehlt die Datei dort, gibt es keine. Ist die E2E-Suite rot, gilt das wie ein roter Check, einzige Ausnahme ist ein belegter Altfehler (Abschnitt „E2E-Test schon auf dem Standard-Branch rot“ im Playbook). Änderst du nach ihrem Lauf noch Code, laufen vor dem Push mindestens die betroffenen E2E-Tests erneut, bei gemeinsam genutztem Code die ganze Suite.
   - Rot: Fehler mit den betroffenen Tests beheben, committen, erneut `factory-verify` (höchstens drei Runden). Bleibt es rot: `factory-report failed "<was nicht grün wird und warum>"` und beenden.
   - **Meldet `secrets` einen Fund:** Den Schlüssel aus den noch nicht gepushten Commits entfernen (Commits neu schreiben, ein Folge-Commit reicht nicht; danach den Standard-Branch erneut einarbeiten) und den Wert aus der Umgebung lesen. War er schon gepusht: `factory-report failed` mit Datei, Commit, Ausnahme-Fingerprint und dem Hinweis, den Schlüssel zu erneuern, nie mit dem Wert. Ausnahmen (`.gitleaksignore`, `.gitleaks.toml`, `gitleaks:allow`) legst du nicht an; bei einem Fehlalarm `factory-report question` mit Datei, Zeile, Regel und Ausnahme-Fingerprint. Steht die Ausnahme danach auf dem Standard-Branch, merge ihn in deinen Branch und prüfe erneut.
3. **Erst jetzt pushen:** `git push -u origin factory/$ISSUE`. Ein Hook lehnt jeden Stand ab, auf dem `factory-verify` nicht grün war. Nie umgehen, nie force-pushen.
4. Bei sichtbaren Änderungen: App starten (`.factory/setup.json` → `dev`, freier Port, PID merken, danach stoppen) und Screenshots mit `factory-screenshot`.
5. Pull Request gegen `$FACTORY_DEFAULT_BRANCH`. Gibt es schon einen offenen für `factory/$ISSUE`, nur den Text aktualisieren (`gh pr edit`), sonst `gh pr create`. Text nach Skill `pr` (Summary, Evidence, Merge Danger). Dazu:
   - ganz oben `Closes #$ISSUE` und je Ticket eine Zeile `Closes #<ticket>`
   - **Was umgesetzt wurde** in 2–4 Sätzen, verständlich ohne Code-Kenntnisse, und die Annahmen, die du getroffen hast
   - die Checks aus `/work/verify.md`, das Review aus `/work/review.md` (falls vorhanden) und die Screenshots
6. `factory-report built "<1–2 Sätze, was umgesetzt wurde>" --pr <url>` und beenden.

Der Runner übernimmt `built` nur, wenn `factory-verify` auf genau dem gepushten Commit grün war. Nach jedem weiteren Commit also erneut `factory-verify`, dann pushen.
