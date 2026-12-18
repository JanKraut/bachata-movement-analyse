# Konzept: Bachata Bewegungsanalyse

> Stand: Dezember 2026 · Status: Entwurf

## 1. Ziel

Bachata-Schüler sollen die richtige Hüftbewegung **zuhause** üben und selbst überprüfen können.

- Der Tanzlehrer stellt **Referenzvideos** bereit, die zeigen, wie die Bewegung aussehen soll.
- Der Schüler lädt ein **eigenes Video** hoch, in dem er die Übung tanzt.
- Die App vergleicht beide Bewegungen und gibt Rückmeldung:
  - **Stufe 1:** Ist die Bewegung richtig? (Gesamtscore und Score pro Merkmal)
  - **Stufe 2:** Wo ist sie falsch? (z. B. links richtig, rechts falsch) mit einer **Überlagerung von Soll und Ist** im Video.

**Leitprinzip:** Das Video des Schülers verlässt nie sein Gerät. Die gesamte Auswertung läuft lokal im Browser.

### Nicht-Ziele (vorerst)

- Paartanz bzw. mehrere Personen im Bild
- Bewertung von Armen, Styling, Footwork-Varianten oder Musikalität
- Live-Feedback per Kamera in Echtzeit (möglicher späterer Ausbau, siehe Phase 4)
- Benutzerkonten, Cloud-Speicher, Server-Auswertung

---

## 2. Nutzer und Anwendungsfälle

| Rolle | Was sie tun |
|---|---|
| **Tanzlehrer** | Nimmt Referenzvideos pro Übung auf, legt Tempo und Startzählzeit fest und gibt die Übung frei. |
| **Schüler** | Wählt eine Übung, sieht das Referenzvideo, nimmt sich auf, lädt das Video in die App und erhält Feedback. |

**Typischer Ablauf (Schüler):**

1. Übung wählen (z. B. „Grundschritt seitlich“).
2. Referenzvideo ansehen und die Aufnahme-Anleitung lesen.
3. Sich selbst filmen (Frontansicht, optional zusätzlich Seitenansicht).
4. Video in der App auswählen. Es wird **nur lokal** geöffnet.
5. Ergebnis ansehen: Score, Hinweise und Overlay-Wiedergabe.
6. Erneut üben und Ergebnisse vergleichen (optional lokal gespeichert).

---

## 3. Funktionsweise (Pipeline)

```
Video (lokal)
   │
   ▼
1. Pose-Erkennung pro Frame  ──►  33 Körperpunkte (x, y, z, Sichtbarkeit)
   │
   ▼
2. Aufbereitung: Glättung, Ausreißer entfernen, Normalisierung
   │
   ▼
3. Merkmale berechnen (Hüftverschiebung, Neigung, Knie, Isolation …)
   │
   ▼
4. Segmentierung in 8er-Zyklen (Takt)
   │
   ▼
5. Zeitliche Angleichung an die Referenz (Dynamic Time Warping)
   │
   ▼
6. Vergleich mit Toleranzbändern  ──►  Score und Fehler pro Zählzeit und Seite
   │
   ▼
7. Darstellung: Feedback-Text, Kurven, Skelett-Overlay
```

### 3.1 Pose-Erkennung

- **Empfehlung:** [MediaPipe Pose Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker) (`@mediapipe/tasks-vision`), läuft per WebAssembly und WebGL/GPU im Browser.
  - liefert 33 Landmarks, davon relevant: Schultern (11/12), Hüften (23/24), Knie (25/26), Knöchel (27/28), Fersen und Fußspitzen (29 bis 32)
  - liefert zusätzlich geschätzte **3D-Weltkoordinaten** (hilfreich für die Rotation, aber ungenau)
  - Modellvarianten *lite / full / heavy*: mehr Genauigkeit gegen mehr Rechenzeit
- **Alternative:** TensorFlow.js MoveNet (nur 17 Punkte, 2D, sehr schnell).
- Das Video wird **Frame für Frame offline** ausgewertet (kein Echtzeitzwang), z. B. per `requestVideoFrameCallback` oder Seek-Schleife. Ein 30-Sekunden-Video mit 30 fps ergibt etwa 900 Frames.

### 3.2 Aufbereitung

- Punkte mit geringer Sichtbarkeit verwerfen und Lücken interpolieren
- Glätten (z. B. One-Euro-Filter oder Savitzky-Golay)
- **Normalisierung:**
  - Ursprung = Hüftmittelpunkt (Mittel aus 23/24)
  - Skalierung = Rumpflänge (Schultermitte zu Hüftmitte), damit Körpergröße und Kameraabstand egal sind
- **Rückansicht:** Bild spiegeln und links/rechts tauschen, danach ist sie wie eine Frontansicht vergleichbar.

### 3.3 Merkmale

| Merkmal | Ansicht | Berechnung (vereinfacht) |
|---|---|---|
| **Seitliche Hüftverschiebung** | Front | x-Position der Hüftmitte relativ zur Mitte zwischen den Füßen |
| **Hüftneigung (Hip Drop/Pop)** | Front | Winkel der Linie Hüfte links zu Hüfte rechts gegenüber der Horizontalen |
| **Isolation Oberkörper** | Front | Bewegung der Schulterlinie im Verhältnis zur Hüftlinie (Oberkörper soll ruhig bleiben) |
| **Gewichtsverlagerung** | Front | Lage der Hüftmitte über Standbein bzw. Spielbein |
| **Kniebeugung** | Front und Seite | Winkel Hüfte–Knie–Knöchel, links und rechts getrennt |
| **Beckenkippung / Haltung** | Seite | Winkel Schulter–Hüfte–Knie, Verschiebung der Hüfte vor/zurück |
| **Hüftrotation** | Front (3D) | Tiefendifferenz der Hüftpunkte bzw. scheinbare Hüftbreite (nur grob) |
| **Timing** | alle | Zeitpunkt der Extremwerte (z. B. maximale Neigung auf dem Tap) relativ zur Zählzeit |

> Welche Merkmale für den Lehrer wirklich entscheidend sind, wird mit ihm festgelegt (siehe offene Fragen).

### 3.4 Takt und Segmentierung

Bachata läuft in **8er-Zyklen** (z. B. 1-2-3-Tap, 5-6-7-Tap). Für den Vergleich müssen Schüler- und Referenzvideo auf Zählzeiten abgebildet werden.

- **Variante A (MVP):** Periodizität aus dem Hüftsignal selbst schätzen (Autokorrelation). Das funktioniert ohne Musik.
- **Variante B:** Beat-Erkennung aus der Tonspur (Web Audio API, Onset-Detection).
- **Variante C:** Der Schüler tanzt zu einem Übungstrack der App mit bekanntem BPM-Wert. Das ist am zuverlässigsten.

### 3.5 Vergleich und Bewertung

- **Dynamic Time Warping (DTW)** pro Zyklus gleicht Tempo-Unterschiede aus.
- Abweichung pro Merkmal, **pro Zählzeit** und **pro Seite** (Bewegung nach links bzw. nach rechts).
- **Toleranzbänder aus der Referenz:** Der Lehrer tanzt mehrere Wiederholungen. Daraus ergibt sich für jedes Merkmal ein Mittelwert ± Streuung. Abweichungen innerhalb der natürlichen Streuung des Lehrers gelten als „richtig“.
- Score pro Merkmal von 0 bis 100 %, Gesamtscore gewichtet nach Merkmal (Gewichte legt der Lehrer fest).

### 3.6 Feedback und Visualisierung

**Stufe 1: Bewertung**
- Ampel und Gesamtscore
- Score pro Merkmal, z. B. „Hüftneigung 82 %, Isolation 55 %, Timing 70 %“

**Stufe 2: Fehlerdiagnose**
- Seitenvergleich: „Nach rechts: gut. Nach links: Hüfte kippt nur zu etwa 40 % der Referenz.“
- Konkrete Hinweise aus Regeln, z. B. „Oberkörper bewegt sich mit, Schultern ruhig halten“.
- **Skelett-Overlay:** Das Referenzskelett liegt halbtransparent als „Geist“ über dem eigenen Video, ausgerichtet an Hüftmitte und Rumpflänge und zeitlich per DTW synchronisiert.
- Farbige Markierung der Körpersegmente (grün / gelb / rot) je nach Abweichung.
- Kurvendiagramm Soll gegen Ist (z. B. Hüftneigung über die 8 Zählzeiten).
- Zeitlupe, Loop pro Zählzeit, Sprung zur schlechtesten Stelle.

---

## 4. Offene Fragen und Empfehlungen

### 4.1 Wie viele Referenzvideos braucht es?

**Empfehlung pro Übung:**

| | Minimum (MVP) | Empfohlen |
|---|---|---|
| Ansichten | 1 (Front) | 2 (Front und Seite) |
| Tempi | 1 (Übungstempo) | 2 (langsam und normal) |
| Wiederholungen je Video | mind. 4 Zyklen à 8 Zählzeiten | 8 Zyklen |
| **Videos pro Übung** | **1** | **4** |

- Mehrere Zyklen in **einem** Video reichen. Daraus werden Mittelwert und Toleranz berechnet, separate Videos pro Wiederholung sind nicht nötig.
- Eine gespiegelte Variante ist nicht nötig: Ein 8er-Zyklus enthält beide Seiten.
- Für das MVP genügen **1 bis 3 Übungen**, also 1 bis 12 Videos.
- Gespeichert werden pro Referenz das Video (zum Ansehen) und eine kleine JSON-Datei mit den extrahierten Punkten und Toleranzen.

### 4.2 Welche Videoansichten sind am besten?

| Ansicht | Nutzen | Priorität |
|---|---|---|
| **Front** | Seitliche Hüftbewegung, Hüftneigung, Isolation, Links/Rechts-Vergleich | **Hoch (MVP)** |
| **Rücken** | Wie Front, nach Spiegelung gleichwertig. Für Schüler oft angenehmer, weil sie die Bewegung des Lehrers „von hinten“ nachtanzen. | Alternative zur Front |
| **Seite** | Kniebeugung, Gewichtsverlagerung vor/zurück, Haltung, Beckenkippung | Mittel (Phase 2/3) |
| Diagonal (45°) | Schwer vergleichbar, keine eindeutigen Achsen | Nicht empfohlen |

- Front und Seite werden **getrennt aufgenommen**. Es braucht keine zwei Kameras und keine Synchronisation, denn jede Aufnahme wird mit der passenden Referenzansicht verglichen.
- Wichtig ist, dass Lehrer und Schüler **dieselbe Ansicht** und einen ähnlichen Kamerawinkel verwenden (siehe [Aufnahme-Anleitung](AUFNAHME-ANLEITUNG.md)).

### 4.3 Wird lokal verarbeitet? Ist das datenschutzkonform?

**Technisch: ja, vollständig lokal machbar.**

- Pose-Modell und WebAssembly-Laufzeit werden **vom eigenen Server ausgeliefert** (kein Google-CDN o. Ä.) und vom Browser gecacht. Als PWA funktioniert die Auswertung danach sogar offline.
- Das Video wird per Datei-Auswahl nur als lokale `Blob`-URL geöffnet und **nie übertragen**.
- **Technisch abgesichert** durch eine Content-Security-Policy, z. B. `connect-src 'self'`. Damit kann die Seite gar keine Daten an fremde Server senden. Prüfbar im Netzwerk-Tab der Browser-Entwicklertools.
- Keine Analytics, keine Tracker, keine externen Fonts.
- **Erkenntnis aus dem PoC:** MediaPipe (`@mediapipe/tasks-vision`) enthält eine eingebaute Nutzungsstatistik, die an `odml.pa.googleapis.com` senden will. Dafür gibt es keine Option zum Abschalten. Die CSP blockiert das zuverlässig. Zusätzlich lehnt ein Fetch-Filter in der App solche Anfragen vorab ab. Bei jedem Update der Bibliothek erneut prüfen.
- Optional: Ergebnisse und Verlauf nur lokal im Browser speichern (IndexedDB), und zwar nur Kennzahlen bzw. Punkte, nicht das Video.

**Datenschutz (DSGVO), Einschätzung:**

- Werden die Videos der Schüler nicht an den Betreiber übertragen, verarbeitet der Betreiber diese Daten nicht. Das ist die datenschutzfreundlichste Variante.
- Das Webhosting selbst verarbeitet trotzdem IP-Adressen in Server-Logs, daher braucht es eine kurze **Datenschutzerklärung** und ein **Impressum**.
- **Referenzvideos des Lehrers:** Seine schriftliche **Einwilligung** zur Veröffentlichung bzw. Bereitstellung an Schüler ist nötig (Recht am eigenen Bild).
- Sollen die Referenzvideos nicht öffentlich sein, braucht es einen einfachen Zugangsschutz (z. B. Kurs-Link oder Passwort).

> Hinweis: Das ist eine technische Einschätzung, keine Rechtsberatung. Vor einer Veröffentlichung sollte die Datenschutzerklärung fachkundig geprüft werden.

---

## 5. Architektur

### 5.1 Technik (Vorschlag)

- **Frontend:** Statische Web-App / PWA, TypeScript und Vite (alternativ Vanilla JS)
- **Pose:** `@mediapipe/tasks-vision` (Pose Landmarker), Modelle selbst gehostet
- **Darstellung:** Canvas 2D für das Overlay, eine schlanke Chart-Bibliothek oder eigenes Canvas für Kurven
- **Hosting:** beliebiger statischer Host (z. B. GitHub Pages, Netlify, eigener Webspace) mit gesetzten Security-Headern
- **Kein Backend** nötig. Referenz-Pakete liegen als statische Dateien bei.

### 5.2 Module

```
src/
├── input/          Video laden, Frames auslesen
├── pose/           MediaPipe-Wrapper, Landmark-Extraktion (Web Worker)
├── signal/         Glättung, Normalisierung, Spiegelung
├── features/       Merkmalsberechnung
├── rhythm/         Zyklus-/Taktsegmentierung
├── compare/        DTW, Toleranzen, Scoring
├── feedback/       Regeln → Hinweistexte
├── render/         Skelett-Overlay, Kurven, Player-Steuerung
├── references/     Laden der Referenz-Pakete
└── teacher/        (Lehrer-Werkzeug) Referenz aufbereiten und exportieren
```

### 5.3 Referenz-Paket (Datenformat, Entwurf)

```
references/grundschritt-seitlich/
├── front.mp4                 Referenzvideo zum Ansehen
├── front.pose.json           Extrahierte Landmarks pro Frame
├── side.mp4
├── side.pose.json
└── exercise.json             Metadaten und Toleranzen
```

```json
{
  "id": "grundschritt-seitlich",
  "name": "Grundschritt seitlich",
  "bpm": 120,
  "views": ["front", "side"],
  "firstCountAtSec": 2.4,
  "features": {
    "hipTilt": { "weight": 0.35, "perCount": [{ "mean": 4.2, "std": 1.1 }] },
    "hipShift": { "weight": 0.25, "perCount": [] },
    "isolation": { "weight": 0.2, "perCount": [] },
    "timing": { "weight": 0.2 }
  }
}
```

Das **Lehrer-Werkzeug** ist eine Seite derselben App: Video laden, Startzählzeit setzen, Zyklen prüfen, Gewichte wählen und das Paket exportieren. Die Verarbeitung läuft ebenfalls lokal.

---

## 6. Umsetzung in Phasen

| Phase | Inhalt | Ergebnis / Abnahme |
|---|---|---|
| **0: Machbarkeit** ✅ PoC | Ein Lehrer- und ein Schülervideo (Front), Landmarks extrahieren, Hüftneigung und -verschiebung als Kurven gegenüberstellen. Umgesetzt inkl. erster Version von Score, Links/Rechts und Overlay (siehe README). | Offen: Test mit echten Tanzvideos des Lehrers, Schwellwerte kalibrieren |
| **1: Score (MVP)** | Normalisierung, Zyklus-Erkennung, DTW, Toleranzen, Score pro Merkmal, einfache Hinweise | Schüler erhält in unter ~1 Minute eine plausible Bewertung, alles lokal |
| **2: Fehlerdiagnose** | Links/Rechts-Auswertung, Skelett-Overlay mit Farbmarkierung, Zeitlupe/Loop, Sprung zum Fehler | Lehrer bestätigt, dass die markierten Stellen fachlich stimmen |
| **3: Seitenansicht und Lehrer-Werkzeug** | Seitliche Merkmale, Referenz-Pakete selbst erstellen, mehrere Übungen | Lehrer kann neue Übungen ohne Entwickler anlegen |
| **4: Ausbau (optional)** | Live-Kamera-Modus, Übungstracks mit festem BPM, lokaler Fortschrittsverlauf | – |

---

## 7. Risiken und Grenzen

| Risiko | Auswirkung | Gegenmaßnahme |
|---|---|---|
| Hüftpunkte werden nur **geschätzt** (keine Marker), besonders ungenau bei weiter Kleidung oder Röcken | Rauschen, falsche Fehler | Aufnahme-Anleitung (eng anliegende Kleidung), Glättung, Qualitätscheck vor der Auswertung |
| 2D-Video: **Rotation und Beckenkippung** schwer messbar | Merkmale nur grob | Seitenansicht ergänzen, Rotation nur als Hinweis und nicht im Score |
| Unterschiedliche **Kamerawinkel** zwischen Lehrer und Schüler | Verzerrte Vergleiche | Klare Aufnahmevorgaben, Winkelprüfung (z. B. Schulterbreite zu Rumpflänge) |
| **Tempo-Unterschiede**, unsaubere Zyklen | Falsche Zuordnung der Zählzeiten | DTW, Übungstrack mit festem BPM |
| **Leistung** auf älteren Smartphones | Lange Wartezeit | Lite-Modell, Auswertung im Web Worker, Fortschrittsanzeige, kurze Clips (20 bis 40 s) |
| Mehrere Personen im Bild | Falsche Person erkannt | Hinweis „allein im Bild“, größte bzw. zentrale Person wählen |
| Stil-Unterschiede (Dominican, Sensual, Moderna) | „Falsch“ ist stilabhängig | Referenz des eigenen Lehrers ist der Maßstab, Übungen nach Stil getrennt |

---

## 8. Noch zu klären

- [ ] Welche Übungen kommen ins MVP (z. B. Grundschritt seitlich, Grundschritt vor/zurück, Hüft-Isolation)?
- [ ] Welche Merkmale sind für den Lehrer entscheidend, und wie stark sollen sie gewichtet werden?
- [ ] Tanzt der Schüler zu eigener Musik oder zu einem Übungstrack der App?
- [ ] Sollen die Referenzvideos öffentlich oder nur für Kursteilnehmer zugänglich sein?
- [ ] Zielgeräte: vor allem Smartphone oder auch Desktop?
- [ ] Sprache der App (Deutsch, weitere?)
- [ ] Hosting und Domain, Verantwortlicher für Impressum und Datenschutzerklärung
- [ ] Einwilligung des Tanzlehrers zur Nutzung der Videos
