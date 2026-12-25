# Chrome Web Store Listing — Bookmark Bar Manager

> Last Updated: 2026-12-25

## Store Listing

**Extension Name** [REQUIRED]
Bookmark Bar Manager

**Short Description** [REQUIRED]
Hide bookmark names per item, add separators, reorder items, and back up or sync original names across devices.

**Detailed Description** [REQUIRED]
Turn your Chrome bookmarks bar into a clean, compact icon bar while keeping every original bookmark name safely backed up.

FEATURES
• Hide or restore names per bookmark or folder — turn individual bookmarks and folders into compact icon-only shortcuts without losing their original titles
• Visual separators — insert vertical line, dot, blank space, or wide space separators anywhere in your bookmarks bar, from the popup, or via opt-in keyboard shortcuts
• Live bar preview — see how your bookmarks bar looks in Chrome at the top of Settings, and click any item to jump right to it
• Quick inline renaming — shorten long titles or restore missing names with one-click domain suggestions
• Duplicate indicator — highlights URLs that appear more than once across your bars
• Undo toasts — quickly undo hiding, restoring, removing a separator, renaming, or reordering right from the notification
• Side panel support — manage your bookmarks bar side-by-side next to any webpage
• Reorder with drag and drop or keyboard — organize bookmarks, folders, and separators right from the settings page or side panel
• Supports both account and local bookmarks bars — manage synced Google account bookmarks and device-only bookmarks separately in one place
• Safe duplicate handling — hide multiple bookmarks that share the same web address, even with different names
• Search and status filters — quickly find items by name, domain, hidden state, missing names, folders, or separators
• Bulk restore and hide — show or hide all bookmark names in one click (with a confirmation step)
• JSON backup export and import — save a local copy of all backed-up bookmark names (plus local folder names for this Chrome profile) before uninstalling or migrating bookmarks
• Cleanup and recovery tools — detect unused backups, restore missing names inline, and repair outdated separators
• Automatic English/German language and light/dark theme — adapts seamlessly to your browser settings

HOW TO USE
1. Click the Bookmark Bar Manager icon in the toolbar to quickly add a separator at the end, restore all hidden names, or open Settings.
2. In Settings, toggle any bookmark switch off to hide its name while saving the original, or toggle it back on to restore it.
3. Use the drag handle (⋮⋮) or press Space and arrow keys to reorder items directly inside your bar.
4. Before uninstalling the extension, click "Show all names" or export a JSON backup so you keep all original bookmark names.

PRIVACY
Bookmark Bar Manager has no ads, no analytics, no tracking, and no server of its own. Original bookmark names and their web addresses are saved in your Chrome browser and synced across your own devices through your Google account's Chrome Sync. Names from a local, unsynced bookmarks bar stay on your device. The developer receives none of your data. Separators are bookmarks to small static pages on GitHub Pages. These pages load once in a background tab when you first insert or repair a separator type, and whenever you click a separator. GitHub then receives your IP address and common browser data, as with any page view, but no bookmark names or addresses.

PERMISSIONS
• Bookmarks — lets the extension read, hide, restore, reorder, and add separators directly inside your bookmarks bars.
• Storage — saves your original bookmark names so they can be restored anytime and synced across your own devices (folder names and names from a local bookmarks bar stay on this device).
• Favicons — displays existing website icons inside the settings page and side panel so you can recognize icon-only bookmarks at a glance.
• Side Panel — lets you open the manager alongside your current webpage.

SUPPORT
Questions, bugs, or feedback? Open an issue at https://github.com/erieker/bookmark-bar-manager/issues.

Version 1.2.3: Clearer texts in English and German: one word per thing, buttons that say what they do, and error messages with a next step.

Version 1.2.2: Names from a local bookmarks bar now stay on your device. "Hide all" fills Chrome Sync up to its limit and says why the rest stays visible. Clearer error messages, headings and page areas for screen readers.

Version 1.2.1: Names stay saved when you move a hidden bookmark or edit its address. Backups restore completely and list anything that could not be imported. "Show all" can be undone, also in the popup. Better keyboard and screen reader support, stronger contrast, and more room for your bookmarks in the side panel. The default shortcut for a line is now Alt+Shift+L.

Version 1.2.0 — Added live bar preview, inline renaming with domain suggestions, dot & wide space separators, undo toasts, duplicate badges, folder hiding, side panel support, opt-in keyboard shortcuts, English/German localization, JSON backup export/import, bulk hide/show confirmations, search & filter, drag-and-drop/keyboard reordering, light/dark mode, orphaned backup cleanup, and outdated separator repair.

**Category** [REQUIRED]
Productivity

**Single Purpose** [REQUIRED]
Lets users hide and restore individual bookmark names on the Chrome bookmarks bar while organizing items with visual separators.

**Primary Language** [REQUIRED]
English (localized in English & German via `_locales/en` and `_locales/de`)

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `icons/icon128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 or 640×400 | ⬜ Not created | |
| Screenshot 2 [RECOMMENDED] | 1280×800 or 640×400 | ⬜ Not created | |
| Screenshot 3 [RECOMMENDED] | 1280×800 or 640×400 | ⬜ Not created | |
| Small Promo Tile [RECOMMENDED] | 440×280 | ⬜ Not created | |
| Marquee Promo Tile | 1400×560 | ⬜ Not created | |

### Screenshot Notes
- Screenshot 1: Settings page showing the bookmarks list with hidden (icon-only) bookmarks, visible toggles, search/filter toolbar, and separators.
- Screenshot 2: Before/after comparison of a crowded Chrome bookmarks bar transformed into a clean icon-only bar with separators.
- Screenshot 3: Dark mode view + toolbar popup opened next to the bookmarks bar (showing quick separator insertion and "Show all names").
- Icon note: `icons/icon128.png` is freshly rendered and matches all store dimension requirements (`16×16`, `48×48`, `128×128`).

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `bookmarks` | permissions | Required to list bookmarks in the user's bookmarks bar(s) (both Google account-synced and local-only bars), clear/restore individual bookmark titles, reorder items, insert/remove separator bookmarks, and repair outdated separators. |
| `storage` | permissions | Required to persist original bookmark titles and the opt-in keyboard shortcuts toggle across the user's devices via Chrome Sync (`chrome.storage.sync`), and to keep hidden folder names, names of bookmarks that Chrome does not sync, a per-device mapping of bookmark IDs, and separator favicon cache flags locally (`chrome.storage.local`). |
| `favicon` | permissions | Required to display existing website favicons next to bookmarks on the extension's own settings page and side panel so users can visually identify icon-only bookmarks whose names are currently hidden. |
| `sidePanel` | permissions | Required to let users open the Bookmark Bar Manager inside Chrome's native side panel alongside their active webpage (via the popup button or keyboard shortcut). |

No `host_permissions`, `tabs`, `<all_urls>`, or content scripts are requested.

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** Yes (only bookmark titles and URLs of items whose names the user chooses to hide — plus an opt-in boolean setting for keyboard shortcuts — are stored in `chrome.storage.sync`, which transmits them to Google's servers as part of Chrome Sync, never to the developer; hidden folder names and, from Chrome 134 on, names from a local bookmarks bar stay strictly local in `chrome.storage.local`). The separator pages on GitHub Pages load once per separator type and on every click on a separator. GitHub then receives the IP address and user agent of that page view, no bookmark data.

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | — | No |
| Health info | No | No | — | No |
| Financial info | No | No | — | No |
| Authentication info | No | No | — | No |
| Personal communications | No | No | — | No |
| Location | No | No | — | No |
| Web history | No | No | — | No |
| User activity | No | No | — | No |
| Website content | Yes (only URLs & user-visible titles of bookmarks the user hides) | Yes (to user's own Google account via Chrome Sync only; never to developer servers) | Restoring hidden bookmark names across the user's devices | No |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
`https://erieker.github.io/bookmark-bar-manager/privacy.html`

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name** [REQUIRED]
`[PUBLISHER-DISPLAY-NAME]` (project or product name, no personal name)

**Contact Email** [REQUIRED]
`[YOUR-EMAIL@DOMAIN.DE]` (replace with your monitored Google Developer account email)

**Support URL / Email** [RECOMMENDED]
`https://github.com/erieker/bookmark-bar-manager/issues`

**Homepage URL** [RECOMMENDED]
`https://erieker.github.io/bookmark-bar-manager/`

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.2.3 | 2026-12-25 | Clearer texts in both languages: distinct filter and button names, "name" and "hidden" throughout, singular and plural, no jargon, storage meter in percent of the limit that is reached first. | Draft |
| 1.2.2 | 2026-12-25 | Names of local-only bookmarks are saved on this device only; "Hide all" counts the Chrome Sync quota beforehand and names the reason for the rest; translated Chrome errors; no length limit for names; landmarks and headings; old separator page removed from the package; license and automatic tests. | Draft |
| 1.2.1 | 2026-12-24 | Names survive moving out of the bar, edited addresses, and new local IDs; complete backup restore with a list of rejected entries; privacy texts name the page load at GitHub Pages; new default shortcut Alt+Shift+L; undo for "Show all" and uninstall warning in the popup; keyboard, screen reader, contrast, target size, and side panel fixes; tests. | Draft |
| 1.2.0 | 2026-12-23 | Store-ready release: live bar preview, inline rename with domain suggestions, dot & wide space separators, undo toasts, duplicate badges, folder hiding, side panel, opt-in keyboard shortcuts, EN/DE i18n, JSON backup export/import, bulk hide/show with confirmations, search & filter, drag-and-drop/keyboard reordering, light/dark mode, orphaned backup cleanup, outdated separator repair, and review/a11y fixes. | Draft |
| 1.1.0 | 2026-12-23 | Simultaneous Google account & local bookmarks bar support, duplicate URLs with distinct names, 32-bit hash collision probing, live bookmark refresh. | Local |
| 1.0.8 | 2026-12-23 | Dynamic bookmarks bar ID lookup (Chrome 134+), idempotent legacy migration, separator favicon warmup & history-back fix, accessibility & typo fixes. | Local |
| 1.0.7 | 2026-12-10 | URL-keyed storage in `chrome.storage.sync`, input validation, serialized state queue. | Local |

## Review Notes

### Known Issues / Limitations
- **Page load at GitHub Pages:** Inserting or repairing the first separator of each type opens its page once in an inactive tab so Chrome caches the favicon. The tab closes itself. This is the only page load the extension triggers.
- **Separator hosting on GitHub Pages:** Separators point to `bar.html`, `dot.html`, `gap.html`, and `wide.html` at `https://erieker.github.io/bookmark-bar-manager/` (static, cookie-free, no tracking, hosted in `docs/` of the public repo). This prevents Chromium from rendering the extension manifest icon next to separators and ensures separators never break after reinstalls or Store ID changes.
- **Uninstalling deletes Chrome Sync data for the extension:** Users are warned directly in the settings page and given both a one-click "Show all names" button and JSON backup export/import.
- **Localized UI:** Shipped in English (`default_locale: "en"`) and German via `_locales/`.
- **Packaging:** Use `package-extension.ps1` so `CHROMEWEBSTORE.md`, `PRIVACY.md`, `LICENSE`, `tests/`, `.github/`, `package-extension.ps1`, and `dist/` are excluded from the upload ZIP.

### Rejection History
(None yet)
