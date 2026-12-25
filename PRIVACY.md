# Datenschutzerklärung / Privacy Policy — Bookmark Bar Manager

> Zuletzt aktualisiert / Last updated: 2026-12-25

---

## Deutsch

### Überblick
**Bookmark Bar Manager** hilft dir, die Namen einzelner Lesezeichen in deiner Chrome-Lesezeichenleiste auszublenden, Trenner einzufügen und deine Leiste zu ordnen. Der Entwickler betreibt **keinen eigenen Server** und erhebt **keine Nutzungsstatistiken, Werbe- oder Tracking-Daten**.

### Welche Daten verarbeitet werden
Wenn du den Namen eines Lesezeichens ausblendest, speichert die Erweiterung:
- die **URL (Adresse)** dieses Lesezeichens und
- den **ursprünglichen Namen (Titel)** dieses Lesezeichens.

Zusätzlich werden gespeichert:
- **ausgeblendete Ordnernamen** lokal auf diesem Gerät (`chrome.storage.local`, da Ordner keine URL für den geräteübergreifenden Abgleich haben),
- eine **Zuordnung pro Lesezeichen-ID** mit Name und Adresse lokal auf diesem Gerät (um doppelte URLs mit verschiedenen Namen zuverlässig auseinanderzuhalten und Namen aus einer lokalen Leiste zu sichern),
- **Statuswerte**, ob die jeweiligen Trenner-Favicons (`bar`, `dot`, `gap`, `wide`) bereits einmal geladen wurden,
- ein **Merker**, dass du den Hinweis auf der Einstellungsseite geschlossen hast, lokal auf diesem Gerät, sowie
- die optionale **Tastenkürzel-Einstellung** (`bbm_settings`, an/aus) in `chrome.storage.sync`.

### Wie Daten gespeichert und übertragen werden
- **Chrome Sync (`chrome.storage.sync`):** URL und ursprünglicher Titel ausgeblendeter Lesezeichen sowie die optionale Tastenkürzel-Einstellung werden über deinen Browser im **Google-Konto-Sync** gespeichert und zwischen deinen eigenen angemeldeten Chrome-Geräten synchronisiert. Dabei werden diese Daten ausschließlich über die Server von Google im Rahmen von Chrome Sync übertragen. Ab Chrome 134 gilt das nur für Lesezeichen, die Chrome selbst synchronisiert. Namen und Adressen aus einer lokalen Leiste bleiben auf deinem Gerät. Hat eine Version bis 1.2.1 solche Namen schon in Chrome Sync gesichert, bleiben sie dort, bis du sie wieder einblendest oder umbenennst.
- **Lokaler Speicher (`chrome.storage.local`):** Ausgeblendete Ordnernamen, die gerätespezifische ID-Zuordnung und die Cache-Flags verbleiben ausschließlich lokal auf deinem Gerät.
- **Favicons (`favicon`-Berechtigung):** Website-Symbole werden ausschließlich innerhalb der Einstellungsseite direkt aus dem lokalen Favicon-Cache von Chrome geladen. Dafür wird keine Verbindung zu den Webseiten aufgebaut.
- **Kein eigener Server:** Der Entwickler betreibt keinen Server für die Erweiterung. Die Seiten der Erweiterung selbst dürfen keine Netzwerkverbindungen aufbauen (`connect-src 'none'`).
- **Statische Trenner-Seiten:** Trenner verweisen auf die statischen, trackingfreien HTML-Seiten `bar.html`, `dot.html`, `gap.html` und `wide.html` unter `https://erieker.github.io/bookmark-bar-manager/` (GitHub Pages), damit Chrome Linien-, Punkt- und Leerraum-Favicons ohne Erweiterungs-Icon anzeigt und Trenner auch nach Neuinstallationen erhalten bleiben. Diese Seiten setzen keine Cookies und laden keine externen Ressourcen, der Entwickler erhält keine Daten.
- **Aufruf der Trenner-Seiten bei GitHub:** Damit Chrome das passende Symbol kennt, öffnet die Erweiterung beim ersten Einfügen oder Reparieren jeder Trennerart einmal kurz die zugehörige Seite in einem Hintergrund-Tab. Auch ein Klick auf einen Trenner in der Leiste lädt diese Seite. Dabei erhält GitHub als Betreiber von GitHub Pages wie bei jedem Seitenaufruf deine IP-Adresse und übliche Browserdaten (zum Beispiel Browser und Betriebssystem). Namen oder Adressen deiner Lesezeichen werden dabei nicht übertragen. Es gilt die [Datenschutzerklärung von GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

### Weitergabe an Dritte
Der Entwickler erhält keine Daten von dir und gibt keine weiter. Deine gesicherten Namen und Adressen liegen nur in deinem Browser und in deinem Google-Konto (Chrome Sync). Beim Laden einer Trenner-Seite erhält GitHub die oben genannten Verbindungsdaten.

### Speicherdauer und deine Kontrollmöglichkeiten
- Du kannst jederzeit einzelne oder alle ausgeblendeten Namen wiederherstellen (Schalter aktivieren oder **„Alle Namen einblenden“**). Dabei werden die zugehörigen Sicherungseinträge automatisch entfernt.
- Verschiebst du ein ausgeblendetes Lesezeichen aus der Leiste oder änderst seine Adresse, bleibt der Name gesichert.
- Über **„Aufräumen“** kannst du verwaiste Sicherungen gelöschter Lesezeichen entfernen. Vorher siehst du, welche Namen gelöscht werden.
- Über **„Backup exportieren“** und **„Backup importieren“** kannst du deine gesicherten Namen lokal als JSON-Datei sichern oder wieder einspielen. Die Datei enthält Namen und Adressen, bei Ordnern den Namen und Prüfsummen des Inhalts. Sie wird nirgendwohin übertragen.
- Beim Deinstallieren der Erweiterung löscht Chrome die gespeicherten Daten der Erweiterung automatisch.

### Änderungen dieser Datenschutzerklärung
Sollten sich Funktionen oder Datenflüsse ändern, wird diese Seite mit neuem Aktualisierungsdatum angepasst.

### Kontakt
Support & Datenschutz-Anfragen: https://github.com/erieker/bookmark-bar-manager/issues

---

## English

### Overview
**Bookmark Bar Manager** lets you hide individual bookmark names on the Chrome bookmarks bar, add visual separators, and reorder items. The developer operates **no backend server** and collects **no analytics, advertising, or tracking data**.

### What Data Is Handled
Only when you hide a bookmark's name, the extension stores:
- the bookmark's **URL**, and
- the bookmark's **original title**.

Additionally stored:
- **hidden folder names** strictly on this device (`chrome.storage.local`, since folders have no URL for cross-device matching),
- a **mapping per bookmark ID** with name and address, strictly on this device (to reliably distinguish duplicate URLs with different titles and to save names from a local bar),
- one-time **separator cache flags** indicating whether each separator favicon (`bar`, `dot`, `gap`, `wide`) has been cached,
- a **flag** that you dismissed the notice on the settings page, strictly on this device, and
- the opt-in **keyboard shortcuts preference** (`bbm_settings`, on/off) in `chrome.storage.sync`.

### How Data Is Stored and Transmitted
- **Chrome Sync (`chrome.storage.sync`):** URLs and original titles of hidden bookmarks plus the opt-in keyboard shortcuts toggle are saved in your browser's **Chrome Sync** storage so they can be restored across your own signed-in Chrome devices. This transmits those entries solely through Google's Chrome Sync infrastructure. From Chrome 134 on, this only applies to bookmarks that Chrome itself syncs. Names and addresses from a local bar stay on your device. If a version up to 1.2.1 already saved such names in Chrome Sync, they stay there until you show or rename them.
- **Local storage (`chrome.storage.local`):** Hidden folder names, the per-device ID mapping, and separator cache flags remain strictly on your local device.
- **Favicons (`favicon` permission):** Existing website icons are read directly from Chrome's local favicon cache to render them on the extension's settings page. This does not contact the websites.
- **No developer server:** The developer runs no server for the extension. The extension's own pages are not allowed to open network connections (`connect-src 'none'`).
- **Static separator pages:** Separators point to `bar.html`, `dot.html`, `gap.html`, and `wide.html` at `https://erieker.github.io/bookmark-bar-manager/` (GitHub Pages), so Chrome displays clean separator favicons without showing the extension's icon and separators survive reinstalls. These pages set no cookies and load no external resources, and the developer receives no data.
- **Loading the separator pages from GitHub:** So that Chrome knows the matching icon, the extension briefly opens the page of each separator type once in a background tab when you first insert or repair that type. Clicking a separator in the bar loads that page as well. As with any page view, GitHub, which runs GitHub Pages, then receives your IP address and common browser data (for example browser and operating system). Names or addresses of your bookmarks are not transmitted. The [GitHub Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) applies.

### Data Sharing
The developer receives no data from you and never sells, rents, or shares any. Your saved names and addresses exist only in your browser and in your Google account (Chrome Sync). When a separator page loads, GitHub receives the connection data described above.

### Data Retention and User Controls
- Restore individual bookmark names with their toggle, or click **"Show all names"** to restore everything and delete the corresponding backup entries.
- If you move a hidden bookmark out of the bar or edit its address, its name stays saved.
- Remove unused entries for deleted bookmarks via **"Clean up"**. You see which names will be deleted first.
- With **"Export backup"** and **"Import backup"** you can save your saved names to a local JSON file or load them again at any time. The file contains names and addresses, and for folders the name and checksums of the contents. It is not transmitted anywhere.
- Uninstalling the extension removes all extension storage automatically.

### Changes to This Policy
Any future changes to how data is handled will be reflected on this page with an updated date.

### Contact
Support & privacy inquiries: https://github.com/erieker/bookmark-bar-manager/issues
