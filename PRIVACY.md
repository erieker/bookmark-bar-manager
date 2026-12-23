# Datenschutzerklärung / Privacy Policy — Bookmark Bar Manager

> Zuletzt aktualisiert / Last updated: 2026-12-23

---

## Deutsch

### Überblick
**Bookmark Bar Manager** (Entwickler: Eugen Rieker) hilft dir, die Namen einzelner Lesezeichen in deiner Chrome-Lesezeichenleiste auszublenden, Trenner einzufügen und deine Leiste zu ordnen. Der Entwickler betreibt **keinen eigenen Server** und erhebt **keine Nutzungsstatistiken, Werbe- oder Tracking-Daten**.

### Welche Daten verarbeitet werden
Wenn du den Text eines Lesezeichens ausblendest, speichert die Erweiterung:
- die **URL (Adresse)** dieses Lesezeichens und
- den **ursprünglichen Namen (Titel)** dieses Lesezeichens.

Zusätzlich werden gespeichert:
- **versteckte Ordnernamen** lokal auf diesem Gerät (`chrome.storage.local`, da Ordner keine URL für den geräteübergreifenden Abgleich haben),
- eine kleine **Zuordnung pro Lesezeichen-ID** lokal auf diesem Gerät (um doppelte URLs mit verschiedenen Namen zuverlässig auseinanderzuhalten),
- **Statuswerte**, ob die jeweiligen Trenner-Favicons (`bar`, `dot`, `gap`, `wide`) bereits einmal geladen wurden, sowie
- die optionale **Tastenkürzel-Einstellung** (`bbm_settings`, an/aus) in `chrome.storage.sync`.

### Wie Daten gespeichert und übertragen werden
- **Chrome Sync (`chrome.storage.sync`):** URL und ursprünglicher Titel ausgeblendeter Lesezeichen sowie die optionale Tastenkürzel-Einstellung werden über deinen Browser im **Google-Konto-Sync** gespeichert und zwischen deinen eigenen angemeldeten Chrome-Geräten synchronisiert. Dabei werden diese Daten ausschließlich über die Server von Google im Rahmen von Chrome Sync übertragen.
- **Lokaler Speicher (`chrome.storage.local`):** Versteckte Ordnernamen, die gerätespezifische ID-Zuordnung und die Cache-Flags verbleiben ausschließlich lokal auf deinem Gerät.
- **Favicons (`favicon`-Berechtigung):** Website-Symbole werden ausschließlich innerhalb der Einstellungsseite direkt aus dem lokalen Favicon-Cache von Chrome geladen. Es werden keine externen Anfragen an Webseiten oder Drittanbieter ausgelöst.
- **Kein externer Server:** Die Erweiterung selbst baut keine Netzwerkverbindungen zu Servern des Entwicklers oder von Drittanbietern auf (`connect-src 'none'`).
- **Statische Trenner-Seiten:** Trenner verweisen auf die statischen, trackingfreien HTML-Seiten `bar.html`, `dot.html`, `gap.html` und `wide.html` unter `https://erieker.github.io/bookmark-bar-manager/` (GitHub Pages), damit Chrome Linien-, Punkt- und Leerraum-Favicons ohne Erweiterungs-Icon anzeigt und Trenner auch nach Neuinstallationen erhalten bleiben. Keine Cookies, keine externen Ressourcen, keine Datenerhebung.

### Weitergabe an Dritte
Es erfolgt **keine** Weitergabe, kein Verkauf und keine Auswertung deiner Daten durch den Entwickler oder Dritte.

### Speicherdauer und deine Kontrollmöglichkeiten
- Du kannst jederzeit einzelne oder alle ausgeblendeten Namen wiederherstellen (Schalter aktivieren oder **„Alle einblenden“**). Dabei werden die zugehörigen Sicherungseinträge automatisch entfernt.
- Über **„Aufräumen“** kannst du verwaiste Sicherungen gelöschter Lesezeichen entfernen.
- Über **„Backup exportieren“** / **„Backup importieren“** kannst du deine gesicherten Namen lokal als JSON-Datei sichern oder wieder einspielen.
- Beim Deinstallieren der Erweiterung löscht Chrome die gespeicherten Daten der Erweiterung automatisch.

### Änderungen dieser Datenschutzerklärung
Sollten sich Funktionen oder Datenflüsse ändern, wird diese Seite mit neuem Aktualisierungsdatum angepasst.

### Kontakt
Eugen Rieker  
Support & Datenschutz-Anfragen: https://github.com/erieker/bookmark-bar-manager/issues

---

## English

### Overview
**Bookmark Bar Manager** (developer: Eugen Rieker) lets you hide individual bookmark names on the Chrome bookmarks bar, add visual separators, and reorder items. The developer operates **no backend server** and collects **no analytics, advertising, or tracking data**.

### What Data Is Handled
Only when you hide a bookmark's name, the extension stores:
- the bookmark's **URL**, and
- the bookmark's **original title**.

Additionally stored:
- **hidden folder names** strictly on this device (`chrome.storage.local`, since folders have no URL for cross-device matching),
- a small **per-device ID mapping** (to reliably distinguish duplicate URLs with different titles),
- one-time **separator cache flags** indicating whether each separator favicon (`bar`, `dot`, `gap`, `wide`) has been cached, and
- the opt-in **keyboard shortcuts preference** (`bbm_settings`, on/off) in `chrome.storage.sync`.

### How Data Is Stored and Transmitted
- **Chrome Sync (`chrome.storage.sync`):** URLs and original titles of hidden bookmarks plus the opt-in keyboard shortcuts toggle are saved in your browser's **Chrome Sync** storage so they can be restored across your own signed-in Chrome devices. This transmits those entries solely through Google's Chrome Sync infrastructure.
- **Local storage (`chrome.storage.local`):** Hidden folder names, the per-device ID mapping, and separator cache flags remain strictly on your local device.
- **Favicons (`favicon` permission):** Existing website icons are read directly from Chrome's local favicon cache to render them on the extension's settings page. No external network requests are made.
- **No external servers:** The extension enforces `connect-src 'none'` and never connects to developer or third-party servers.
- **Static separator pages:** Separators point to `bar.html`, `dot.html`, `gap.html`, and `wide.html` at `https://erieker.github.io/bookmark-bar-manager/` (GitHub Pages), so Chrome displays clean separator favicons without showing the extension's icon and separators survive reinstalls. These pages set no cookies, load no external resources, and collect no data.

### Data Sharing
Data is **never** sold, rented, or shared with third parties, and is never used for advertising or unrelated purposes.

### Data Retention and User Controls
- Restore individual bookmark names with their toggle, or click **"Alle einblenden" (Show all)** to restore everything and delete the corresponding backup entries.
- Remove unused entries for deleted bookmarks via **"Aufräumen" (Clean up)**.
- Export or import a local JSON backup of your saved bookmark names at any time.
- Uninstalling the extension removes all extension storage automatically.

### Changes to This Policy
Any future changes to how data is handled will be reflected on this page with an updated date.

### Contact
Eugen Rieker  
Support & privacy inquiries: https://github.com/erieker/bookmark-bar-manager/issues
