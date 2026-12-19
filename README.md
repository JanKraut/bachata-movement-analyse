# Bachata Bewegungsanalyse

Web-App, mit der Bachata-Schüler ihre **Hüftbewegung zuhause überprüfen** können.

Der Tanzlehrer stellt Referenzvideos bereit (Front- und Seitenansicht). Der Schüler lädt ein eigenes Tanzvideo hoch. Per Pose-Erkennung wird das Video **komplett lokal im Browser** ausgewertet, ohne Upload.

- **Stufe 1:** Feedback, ob die Bewegung stimmt (Score pro Merkmal)
- **Stufe 2:** Fehleranalyse links/rechts mit Soll/Ist-Overlay

**Sprache:** Die Web-App ist immer auf **Englisch**. Alle sichtbaren Texte (Oberfläche, Feedback, Fehlermeldungen, Diagramme) werden auf Englisch geschrieben, Zahlen im englischen Format (`4.6°`, `66%`). Details in [CLAUDE.md](CLAUDE.md). Diese Dokumentation bleibt auf Deutsch.

**Live-Demo:** <https://jankraut.github.io/bachata-movement-analyse/> (wird bei jedem Push auf `main` automatisch neu gebaut)

## Dokumentation

- [Konzept](docs/KONZEPT.md): Ziel, Funktionsweise, Architektur, Phasen, offene Fragen
- [Aufnahme-Anleitung](docs/AUFNAHME-ANLEITUNG.md): So werden Referenz- und Übungsvideos aufgenommen

## Proof of Concept starten

Voraussetzung: [Node.js](https://nodejs.org) ab Version 20.

```bash
npm install
npm run dev
```

Dann im Browser <http://localhost:5173> öffnen (am besten Chrome oder Edge).

Beim ersten Start lädt `npm run dev` einmalig das Pose-Modell (ca. 15 MB) nach `public/models/` und kopiert die WebAssembly-Laufzeit nach `public/mediapipe/`. Danach liefert die App alles selbst aus. Zur Laufzeit gibt es **keine** Verbindung zu fremden Servern.

**Ausprobieren ohne eigene Videos:** Auf „Demo with sample data“ klicken. Das zeigt das Ergebnis für künstliche Bewegungsdaten (Lehrer sauber, Schüler mit schwacher linker Seite).

**Mit Videos:**

1. Referenzvideo des Lehrers wählen („Reference“), Ansicht einstellen (Front/Rücken). Optional BPM und Zeitpunkt der ersten „1“ angeben.
2. Eigenes Video wählen, Ansicht einstellen.
3. „Analyze“. Die Erkennung läuft Bild für Bild und dauert je nach Gerät etwa so lange wie das Video oder kürzer.

**Für andere Geräte im WLAN (z. B. Handy):** `npm run build` und danach `npx vite preview --host`, dann die angezeigte Netzwerk-Adresse auf dem Handy öffnen.

### Was der PoC kann

| | |
|---|---|
| Pose-Erkennung | MediaPipe Pose Landmarker (lite/full), lokal per WebAssembly + GPU |
| Merkmale | Hüftneigung, Gewichtsverlagerung (Hüfte über Standbein), Oberkörper-Isolation (Schulterlinie), Kniebeugung links/rechts |
| Zyklus | 8er-Zyklus automatisch aus der Bewegung erkannt (oder per BPM vorgegeben), Tempo und Startpunkt werden ausgeglichen |
| Bewertung | Score gesamt, **Seite links / rechts**, je Merkmal; Toleranz aus der natürlichen Streuung der Referenz |
| Feedback | Konkrete Hinweise auf Englisch, z. B. „On the left side your hip tilts too little: 4.6° instead of 9.0°“ |
| Overlay | Eigenes Skelett (Hüftlinie grün/gelb/rot) + Referenz-„Geist“ in derselben Zyklusphase, Zeitlupe, Sprung zur schwächsten Stelle |
| Kurven | Durchschnittszyklus Soll gegen Ist je Merkmal, mit markierten Problemstellen |

### Grenzen (bewusst, Phase 0)

- Nur Front- und Rückenansicht, die Seitenansicht folgt in Phase 3.
- Die Auswertung läuft im Haupt-Thread. Bei langen Videos reagiert die Seite währenddessen träge (Ausbau: Web Worker).
- Die Hüftpunkte werden geschätzt. Weite Kleidung und schlechtes Licht verschlechtern das Ergebnis.
- Die Schwellwerte für Score und Hinweise sind erste Annahmen und müssen mit dem Tanzlehrer an echten Videos kalibriert werden.

## Datenschutz

Videos verlassen nie das Gerät. Dreifach abgesichert:

1. **Selbst gehostet:** Modell und WebAssembly-Laufzeit kommen vom eigenen Server, nicht von einem CDN.
2. **Content-Security-Policy** (`connect-src 'self'`): Der Browser verweigert jede Verbindung zu fremden Servern.
3. **Fetch-Filter:** MediaPipe enthält eine eingebaute Nutzungsstatistik, die an `odml.pa.googleapis.com` senden will und sich nicht abschalten lässt. Die App lehnt solche Anfragen ab, bevor sie das Gerät verlassen.

Selbst prüfen: Entwicklertools öffnen (F12), Tab „Netzwerk“, dann analysieren. Es erscheinen nur Anfragen an die eigene Adresse.

## Entwicklung

```bash
npm test          # Analyse-Logik mit synthetischen Bewegungsdaten testen
npm run typecheck
npm run build     # statische Seite nach dist/
```

```
src/
├── analysis/   Merkmale, Glättung, Zykluserkennung, Vergleich, Feedback (ohne DOM, getestet)
├── pose/       MediaPipe-Anbindung und Bild-für-Bild-Auswertung des Videos
├── render/     Kurven, Skelett, Overlay-Player
└── main.ts     Oberfläche
scripts/setup-assets.mjs   Modell + WebAssembly nach public/ legen
tests/                      Vitest
```
