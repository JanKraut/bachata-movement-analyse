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

**Ausprobieren ohne eigene Videos:** Auf „Demo with sample data“ klicken. Das zeigt das Ergebnis für künstliche Bewegungsdaten: im Modus „Hip movement“ Lehrer sauber, Schüler mit schwacher linker Seite; im Modus „Choreography & footwork“ eine 32er-Tradicional-Folge, in der der Schüler absichtlich ein paar Fehler macht.

**Ohne Lehrervideo (eingebaute Übungen):** Unter „Reference“ ist „Built-in exercise“ voreingestellt. Übung, Tempo und Startfuß wählen, nur das eigene Video hochladen, „Analyze“. Die Referenz wird aus dem Bewegungsmodell erzeugt (siehe unten).

**Mit Videos:**

1. Referenzvideo des Lehrers wählen („Reference“), Ansicht einstellen (Front/Rücken/Seite). Optional BPM und Zeitpunkt der ersten „1“ angeben.
2. Eigenes Video wählen, Ansicht einstellen.
3. „Analyze“. Die Erkennung läuft Bild für Bild und dauert je nach Gerät etwa so lange wie das Video oder kürzer.

**Für andere Geräte im WLAN (z. B. Handy):** `npm run build` und danach `npx vite preview --host`, dann die angezeigte Netzwerk-Adresse auf dem Handy öffnen.

### Was der PoC kann

| | |
|---|---|
| Pose-Erkennung | MediaPipe Pose Landmarker (lite/full), lokal per WebAssembly + GPU |
| Merkmale | Front/Rücken: Hüftneigung, Gewichtsverlagerung (Hüfte über Standbein), Oberkörper-Isolation (Schulterlinie), Kniebeugung links/rechts (mit MediaPipe-3D-Weltkoordinaten geschätzt, sonst Bildwinkel). Seite: Kniebeugung (beide Knie gemittelt), Auf und Ab der Hüfte, Oberkörperneigung |
| Zyklus | 8er-Zyklus automatisch aus der Bewegung erkannt (oder per BPM vorgegeben), Tempo und Startpunkt werden ausgeglichen. Seitenansicht: Schlag aus dem Auf und Ab pro Schritt, Zyklus = 8 Schläge |
| Bewertung | Score gesamt, **Seite links / rechts** (nur Front/Rücken), je Merkmal; Toleranz aus der natürlichen Streuung der Referenz. Seiten- und Frontansicht werden nicht miteinander verglichen |
| Feedback | Konkrete Hinweise auf Englisch, z. B. „On the left side your hip tilts too little: 4.6° instead of 9.0°“ |
| Overlay | Eigenes Skelett (Hüftlinie grün/gelb/rot) + Referenz-„Geist“ in derselben Zyklusphase, Zeitlupe, Sprung zur schwächsten Stelle |
| Kurven | Durchschnittszyklus Soll gegen Ist je Merkmal, mit markierten Problemstellen |

### Drei Reiter: eins nach dem anderen üben

Die App bewertet immer nur eine Sache: **Steps** (Schritte und Platzierung), **Beat** (Takt) oder **Hips** (Hüfte, Knie, Oberkörper). Das Ergebnis hebt den wichtigsten Hinweis hervor, alle weiteren sind eingeklappt.

**Beat** (`src/analysis/timing.ts`) prüft, ob die Füße auf den Zählzeiten der Musik landen: zu früh oder zu spät, einzelne Zählzeiten, schneller oder langsamer werdend, auf der falschen Zählzeit begonnen. Anders als im Reiter „Steps“ wird nichts zeitlich angeglichen. Fehlende oder falsch gesetzte Schritte zählen hier nicht, umgekehrt zählt das Timing nicht zum Score in „Steps“.

Woher die App die erste „1“ kennt:

- **Übungs-Beat der App:** wird in der Tonspur des Videos gesucht (`src/analysis/beat-sync.ts`), lokal im Browser. Der Beat muss im Video zu hören sein, am besten mit Einzähler. Ohne Einzähler klingen 1 und 5 gleich, dann wird diese Verwechslung nicht bemängelt.
- **Anderes Lied:** BPM eintragen und die erste „1“ an der Vorschau setzen.

Bis 0,08 s Abstand gilt als im Takt. Diese Toleranz und der Ausgleich für das Aufsetzen (`LANDING_DELAY`) stammen aus künstlichen Daten und müssen an echten Videos geprüft werden.

### Übungsseite und eingebaute Referenz (Bachata dominicana)

Die Übungsseite (`practice.html`, verlinkt oben auf der Startseite) zeigt eine animierte Figur von vorn (gespiegelt zum Mittanzen), von der Seite und von oben (Fußabdrücke, nächster Schritt), mit Zählzeiten, Ansage, Güira-/Bongo-Beat, Tempo 70–150 BPM, Gewichtsverteilung, Hüftneigung und Kniebeugung. Eine Knie-Zeitleiste pro Takt und Pfeile an den Knien zeigen, wann man sich aus dem Knie hochdrückt: Auf der Zählzeit weich aufsetzen, bis zum „&“ das Standbein strecken, das andere Knie gibt nach. Beim Tap bleibt das Standbein gestreckt. Dieses Knie-Modell (`src/analysis/knees.ts`) treibt auch Hüfthöhe und -neigung der eingebauten Referenz. Optional die Tracking-Punkte wie im Overlay der Analyse und „Stop after … counts“ zum Filmen.

| Übung | Zählzeiten | Fußarbeit | Hüfte |
|---|---|---|---|
| Basic side to side (Básico lateral) | 8 | ✓ | ✓ |
| Basic in place (Básico en el sitio) | 8 | ✓ | ✓ |
| Forward and back (Adelante y atrás) | 8 | ✓ | ✓ |
| Box (El cuadro) | 8 | ✓ | ✓ |
| Cross behind and in front (Cruzado) | 8 | ✓ | ✓ |
| Syncopated basic (Básico con síncopa) | 8 | ✓ | ✓ |
| Heel and toe taps (Golpes) | 16 | ✓ | – |
| Combination (= 32er-Demo) | 32 | ✓ | – |

**Eine Quelle für beides:** Die Übungen stehen in `src/analysis/exercises.ts`. Daraus erzeugt die Übungsseite die Animation und die Analyse die Referenz (`builtinReference`, über `synthChoreo`): gleiche Schritte, gleiche Zielpositionen (`target()` in `footwork-synth.ts`), gleiche Schrittgröße (`STEP_SCALE`, dominikanisch klein). Die Referenz wird in der Ansicht (Front, Rücken oder Seite) und im Bildformat des Schülervideos erzeugt, der Takt ist exakt bekannt. Für eine Aufnahme wird jede Übung auf 32 Zählzeiten wiederholt (8er-Übung 4×, 16er 2×).

**Grenzen:** Die Referenz ist ein Modell, kein Lehrer. Schrittfolge, Timing und Fußplatzierung sind aussagekräftig. Hüftneigung, Gewichtsverlagerung und Kniebeugung des Modells sind plausible Annahmen und sollten vom Tanzlehrer an echten Videos geprüft werden. Die Hüftanalyse braucht einen sich wiederholenden 8er-Zyklus, daher dort nur die 8er-Übungen.

### Modus „Choreography & footwork“ (Bachata Tradicional)

Oben auf der Seite wählbar. Für Schrittfolgen statt eines sich wiederholenden Grundschritts, z. B. Tradicional mit viel Fußarbeit (nur Solo-Aufnahmen).

| | |
|---|---|
| Bein-Zuordnung | Links/rechts wird über die Bewegung verfolgt, nicht über die Lage im Bild: Gekreuzte Füße (Hook) bleiben richtig zugeordnet, kurzes Vertauschen durch das Pose-Modell wird korrigiert |
| Schritte | Ein Fuß schwingt und setzt auf. **Schritt oder Tap** entscheidet das Gewicht: Bewegt sich danach derselbe Fuß weiter und bleibt die Hüfte über dem anderen Fuß, war es ein Tap |
| Platzierung | Seitlich, vorn, hinten, Füße zusammen, vorn/hinten kreuzen (relativ zum Standbein). Schrittgrößen werden an der **Beinlänge** gemessen, damit unterschiedliche Körpergrößen und Proportionen (z. B. längere Beine) fair verglichen werden |
| Zeitliche Angleichung | Erst Tempo und Start fürs ganze Video, dann Feinabgleich per Dynamic Time Warping. Tempo und Startpunkt dürfen abweichen |
| Bewertung | Score gesamt, Schritte, Fußplatzierung (Rhythmus nur als Zusatzinfo, siehe Reiter „Beat“); je Schritt mit Zählzeit (aus BPM oder aus den Schritten des Lehrers geschätzt) |
| Feedback | Z. B. „Count 2 at 0:11.0 (right foot): should be crossing behind, yours is a step to the side.“, fehlende Schritte, falscher Fuß, Tap statt Schritt, systematisch zu spät, zu kleine Schritte, Verdacht auf gespiegeltes Video (Selfie-Kamera) |
| Darstellung | Schritt-Zeitleiste (Lehrer oben, Schüler unten), Overlay mit farbigen Füßen und Referenz-Geist, Sprung zur nächsten Problemstelle, Tabelle aller Schritte |

**Stand:** Entwickelt und getestet mit künstlichen Bewegungsdaten (32 Zählzeiten: Seitschritt, Vor/Zurück, Hook, Box) inklusive Rauschen und vertauschter Bein-Labels. An echten Tradicional-Videos ist der Modus noch **nicht kalibriert**. Annahmen, die geprüft werden müssen:

- Die Tiefe (vorn/hinten) wird aus der Bildhöhe geschätzt (`DEPTH_GAIN` in `src/analysis/footwork.ts`, Annahme: Kamera auf Kniehöhe). Seitlich ist deutlich genauer als vorn/hinten.
- Schwellen für Fußgeschwindigkeit, Tap-Erkennung (Hüfte über dem Standbein) und Platzierungs-Kategorien.
- Braucht 30 Bilder/s; bei 15 Bildern/s gehen kurze Taps am Platz verloren (die Einstellung „Fast“ ist in diesem Modus gesperrt).

### Grenzen (bewusst, Phase 0)

- Seitenansicht nur im Modus Hüftbewegung. Links/rechts ist von der Seite nicht zuverlässig unterscheidbar, deshalb dort nur seitenunabhängige Merkmale. Noch nicht an echten Seitenvideos kalibriert (Toleranzen für Auf und Ab und Haltung sind Annahmen).
- Eine schräg gestellte Kamera (bis etwa 12°) wird in der Front- und Rückenansicht aus Fuß- und Körperlinie erkannt und herausgerechnet (`src/analysis/level.ts`). In der Seitenansicht geht das nicht, dort das Handy gerade ausrichten.
- Kniebeugung von vorn ist eine 3D-Schätzung des Pose-Modells, genauer ist die Seitenansicht.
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
├── analysis/   Merkmale, Glättung, Zykluserkennung, Vergleich, Feedback, Übungen (ohne DOM, getestet)
├── practice/   Übungsseite (animierte Figur, Beat)
├── pose/       MediaPipe-Anbindung und Bild-für-Bild-Auswertung des Videos
├── render/     Kurven, Skelett, Overlay-Player
└── main.ts     Oberfläche der Analyse
scripts/setup-assets.mjs   Modell + WebAssembly nach public/ legen
tests/                      Vitest
```
