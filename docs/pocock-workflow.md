# Matt Pococks Workflow in der Factory

Einzelne Features können nach dem Workflow von **Matt Pocock** laufen, mit seinen unveränderten Skills aus [mattpocock/skills](https://github.com/mattpocock/skills) (MIT). Gewählt wird **pro Issue** mit dem Label `pocock`. Alles ohne dieses Label läuft wie bisher.

> Dieser Fork weicht von der Anleitung im Original (AlexPEClub/software-factory) ab. Dort gilt der Workflow für alle Repos und Matts `ready-for-agent` heißt `factory`. Beides hier bitte **nicht** so einrichten.

## Ablauf

1. **Am Rechner:** `/grill-with-docs`, dann `/to-spec` in derselben Session. Beide tippst du selbst. Lege beim Grillen prüfbare Kriterien fest, die Abnahme testet danach. `GLOSSARY.md` und ADRs committen und pushen.
2. **Freigabe:** Die Spec liegt als Issue mit `ready-for-agent` auf GitHub. Die Factory rührt sie nicht an. Lies sie.
3. **Übergabe:** `/to-factory <issue-nummer>` oder von Hand, beide Labels in einem Befehl:

   ```bash
   gh issue edit <nummer> --add-label pocock --add-label factory
   ```

   Soll das Issue auf andere warten, gehört vorher eine eigene Zeile `Braucht: #120` in den Text.

4. **Server:** Prüfung → `/to-tickets` → `/implement-spec` → Pflicht-Checks → Push und Pull Request → Code-Review (falls `inspectModel` gesetzt ist) → unabhängige Abnahme.
5. **Du:** Pull Request prüfen und mergen, sobald das Issue `factory:review` trägt. Mit `autoMerge` übernimmt das der Runner, außer das Issue trägt `manuell`.

Der Workflow steht mit der Übernahme fest. Ein später gesetztes oder entferntes Label ändert ein laufendes Issue nicht. Nach einer Ablehnung wird neu entschieden.

## Einrichten

**Server** (einmal, als root, wenn kein Job läuft). Das alte Image bleibt als Rückweg. `workflow` in der Config bleibt `starter-kit`:

```bash
docker tag software-factory-job:latest software-factory-job:vor-pocock
factory-rollout
```

Repos mit eigener `.factory/Dockerfile` bekommen ihr Image beim nächsten Job neu gebaut.

**Rechner** (jeder einmal):

```bash
claude plugin install mattpocock-skills@claude-plugins-official
```

**Projekt** (einmal pro Repo, das Ergebnis kommt per Git auf alle Rechner): `/setup-matt-pocock-skills` mit GitHub als Tracker, den **Standard-Labels** und Single-Context. Dann committen, pushen und das Label anlegen:

```bash
gh label create pocock --color 0E8A8A --description "Factory: Workflow von Matt Pocock" --force
```

Der Agent-Token braucht wie bisher Contents, Issues und Pull requests.

## Gut zu wissen

- **Bugs und „Änderung:“-Aufträge** lehnt der Workflow ab, sie gehören auf den Standard-Weg.
- **Die Zerlegung in Tickets** entscheidet der Agent und schreibt sie zur Info ins Issue. Tickets haben kein Label und schließen sich beim Merge. Wird der Pull Request verworfen, schließt du sie von Hand.
- **Den Issue-Text während eines Laufs nicht ändern.** Er ist die Spec, der Runner stoppt sonst mit Hinweis. Ergänzungen als Kommentar. Wartet die Factory auf dich, darfst du ihn ändern, dein Kommentar danach bestätigt ihn. Der neue Text läuft dann wieder durch Prüfung und Zerlegung.
- **Gepusht wird erst nach grünem `factory-verify`.** Ein Git-Hook im Container lehnt alles andere ab. Eigene Git-Hooks des Projekts (z. B. husky) laufen im Bau deshalb nicht, es zählt, was in `.factory/setup.json` unter `checks` steht.
- **Ein Umsetzer zur Zeit,** passend zu 4 GB und 2 CPUs je Container. Große Specs können das Zeitlimit des Laufs erreichen. Ein Kommentar setzt beim unterbrochenen Schritt fort, fertige Tickets bleiben erhalten.
- **`/retro`** sieht nur Sessions auf deinem Rechner, nicht den Bau auf dem Server. Dafür gibt es `factory-improve`.
- **Vergleich:** `metrics.jsonl` führt den Workflow je Lauf im Feld `workflow`.
- **Zurück:** Label nicht mehr setzen.
