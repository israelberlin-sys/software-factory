## Factory-Modus für /to-tickets (gilt zusätzlich zum Skill)

Du läufst unbeaufsichtigt in der Software Factory. Das Spec-Issue oben ist geprüft und freigegeben.

- **Schritt 4 „Quiz the user“ entfällt.** Es antwortet niemand. Entscheide Schnitt, Größe und Abhängigkeiten selbst nach den Regeln des Skills und veröffentliche direkt.
- Lege jedes Ticket als **Sub-Issue des Spec-Issues** an (`gh issue create --parent $ISSUE …`) und setze die Abhängigkeiten nativ (`--blocked-by`). Auch eine kleine Spec bekommt mindestens ein Ticket.
- **Setze an die Tickets kein Label** (auch nicht `factory`, `pocock` oder `ready-for-agent`). Die Factory arbeitet nur das Spec-Issue ab, die Tickets setzt der nächste Schritt um.
- Gibt es schon Sub-Issues (früherer Lauf), lege keine doppelten an. Gleiche sie mit der Spec und den Antworten im Verlauf ab, ergänze fehlende und schließe überholte mit einem Kommentar. Weicht die Spec inzwischen von schon umgesetzten Tickets ab (`git log --oneline --grep 'Ticket #' origin/$FACTORY_DEFAULT_BRANCH..HEAD`), lege für den Unterschied ein neues Ticket an.
- Ändere den Text des Spec-Issues nie.
- Zum Schluss schreibe die Zerlegung nach `/work/zerlegung.md`: nummerierte Liste mit Titel, Link zum Sub-Issue, „blockiert durch“ und einem Satz, was das Ticket liefert. Die Factory hängt sie ans Issue, kommentiere sie nicht selbst.
- Kein Code, keine Commits, kein Push in diesem Schritt.
- Kommst du nicht weiter (z. B. Spec widersprüchlich), melde `factory-report question "…" --question "…"` und beende.
