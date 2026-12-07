# Translate — Estensione per Chrome, Chromium e Firefox

Estensione Manifest V3 per tradurre testo selezionato, testo nel popup e intere pagine web **sul posto**, preservando il DOM originale (SPA, React/Vue, link e formattazione) senza ricaricare la pagina né usare proxy.

> Progetto open-source indipendente, non affiliato a Google, Mozilla, Microsoft, Translated S.r.l. o DeepL SE.

## Compatibilità browser
- **Chrome / Brave / Edge / Opera / Vivaldi (Chromium ≥ 121)**
- **Firefox Desktop e Firefox per Android (Gecko ≥ 128)**, con `browser_specific_settings` e `data_collection_permissions` configurati nel `manifest.json`.

## Servizi supportati (4 API ufficiali)
1. **MyMemory** *(predefinito — gratuito, plug and play, senza chiave API)* — API pubblica di Translated S.r.l. (Italia). Email facoltativa per aumentare il limite giornaliero.
2. **Google Cloud Translation API v2** *(con chiave API dell'utente, quota gratuita mensile)*.
3. **DeepL API Free / Pro** *(con chiave API dell'utente, piano Free 500k caratteri/mese)*.
4. **Microsoft Azure Translator API v3** *(con chiave API dell'utente + regione opzionale, piano gratuito F0 2M caratteri/mese)*.

Nessun endpoint non ufficiale e nessun invio automatico verso fornitori non selezionati dall'utente.

## Caratteristiche principali
- **Interfaccia scura moderna** con pannello impostazioni integrato, chip di cambio rapido servizio, popup responsive e pillola/scheda in pagina isolata via Shadow DOM.
- **Velocità e coerenza**: deduplicazione in batch, coalescing delle richieste concorrenti, cache LRU in memoria (8.000 voci), rilevamento coerente della lingua di pagina (`P.sourceLang`) e percorso rapido in testo puro.
- **Rispetto della privacy**: rispetta `translate="no"`, `.notranslate`, `code`, `pre` e campi modificabili; nessuna telemetria o cookie.

## Scorciatoie da tastiera
- **Globali (browser)**:
  - `Alt+Shift+T` — Apri il popup **T**ranslate
  - `Alt+Shift+P` — Traduci la **P**agina / mostra l'originale
  - `Alt+Shift+S` — Traduci il testo **S**elezionato
- **Nel popup**:
  - `Ctrl+Enter` / `Cmd+Enter` — Traduci subito il testo inserito
  - `Alt+S` — Inverti lingue (**S**wap)
  - `Alt+P` — Traduci **P**agina / mostra l'originale
  - `Esc` — Chiudi pannello impostazioni

## Installazione locale (sviluppo)
- **Chromium**: apri `chrome://extensions`, attiva *Modalità sviluppatore* → *Carica estensione non pacchettizzata* sulla cartella estratta.
- **Firefox**: apri `about:debugging#/runtime/this-firefox` → *Carica componente aggiuntivo temporaneo* → seleziona `manifest.json`.

## Conformità Store, GitHub, UE e Leggi Italiane
- **Chrome Web Store**: `activeTab`, `scripting`, `contextMenus`, `storage` e host esclusivamente ufficiali; conforme a *User Data Policy (Limited Use)*.
- **Firefox Add-ons (AMO)**: supporto `background.scripts`, CSP restrittiva (`script-src 'self'`), zero `eval`/`innerHTML` e `data_collection_permissions` dichiarate (`websiteContent`, opzionale `personallyIdentifyingInfo` per l'email MyMemory).
- **UE & Italia**: conforme a **GDPR (Reg. UE 2016/679)**, **Codice Privacy (D.Lgs. 196/2003 mod. D.Lgs. 101/2018)**, **Direttiva ePrivacy (2002/58/CE)** e **DSA (Reg. UE 2022/2065)** come progetto privato non-trader. Vedi [PRIVACY.md](PRIVACY.md) e [privacy.html](privacy.html).

## Licenza
Distribuito sotto licenza [GPL-3.0](LICENSE).
