# Bachata Bewegungsanalyse

Web-App, mit der Bachata-Schüler ihre **Hüftbewegung zuhause überprüfen** können.

Der Tanzlehrer stellt Referenzvideos bereit (Front- und Seitenansicht). Der Schüler lädt ein eigenes Tanzvideo hoch. Per Pose-Erkennung wird das Video **komplett lokal im Browser** ausgewertet, ohne Upload.

- **Stufe 1:** Feedback, ob die Bewegung stimmt (Score pro Merkmal)
- **Stufe 2:** Fehleranalyse links/rechts mit Soll/Ist-Overlay

## Dokumentation

- [Konzept](docs/KONZEPT.md): Ziel, Funktionsweise, Architektur, Phasen, offene Fragen
- [Aufnahme-Anleitung](docs/AUFNAHME-ANLEITUNG.md): So werden Referenz- und Übungsvideos aufgenommen

## Status

Konzeptphase, noch kein Code.

## Datenschutz

Videos verlassen nie das Gerät des Nutzers. Pose-Modell und Laufzeit werden selbst gehostet, eine Content-Security-Policy verhindert technisch jede Übertragung an Dritte.
