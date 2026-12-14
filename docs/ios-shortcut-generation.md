# Generating and distributing installable iOS Shortcuts without the Shortcuts app

Research notes for the "install this Shortcut" flow (share-sheet URL → `GET /export?u=<url>&deliver=drive`
with a Bearer token). Sources are cited inline; where sources conflict or are stale, that is flagged.

## TL;DR / verdict

- **Yes, a `.shortcut` file can be generated programmatically** — the unsigned format is a plain
  (binary or XML) plist, fully reverse-engineered, trivially produced on Linux.
- **But since iOS 15 / macOS Monterey, unsigned files are refused at import.** The `.shortcut` file a
  user can actually install is an **Apple Encrypted Archive (`AEA1` magic) container carrying an
  Apple-issued signature**. You cannot mint that signature yourself on a Linux box.
- Three routes actually work today:
  1. **Build + sign once on a Mac or iPhone** (`shortcuts sign --mode anyone`, or File → Export →
     "Anyone", or an iCloud share link) and **host the resulting signed file or link forever**. Use a
     `WFWorkflowImportQuestions` prompt so *each user enters their own Bearer token at install time* —
     one signed artifact serves every user. **This is the recommended path.**
  2. **Generate the plist on the server and get it signed over HTTP** via RoutineHub's **HubSign**
     service (`POST https://routinehub.co/api/v1/sign-shortcut`, multipart, needs a HubSign API key +
     paid membership) — feasible from a Cloudflare Worker today.
  3. **Run a macOS signing service yourself** (`scaxyz/shortcut-signing-server` wraps the macOS
     `shortcuts` binary; can run inside a docker-osx macOS VM).
- **Not viable**: serving unsigned plists, the undocumented `shortcuts://import-shortcut` URL scheme
  (effectively dead — only accepts iCloud links), MDM/configuration profiles (Apple exposes no
  mechanism), and the Linux `shortcut-sign` tool (can only produce *contact-signed* files tied to a
  specific Apple ID's contacts — useless for public distribution).

---

## 1. The `.shortcut` file format

### 1.1 Unsigned format = property list

A `.shortcut` file is a serialized **property list** — historically binary (`bplist00`), though the
XML plist form is equally accepted as signing input. Apple does not publish the format; it is
reverse-engineered. Key community references:

- `sebj/iOS-Shortcuts-Reference` (GitHub, archived) — documents the pre-iOS-15 format; notes files
  were `bplist` until iOS 15 made them signed.
- `frontboat/shortcutkit` `docs/shortcut-file-format.md` — the most current write-up, "verified on
  macOS 27 against Apple's gallery workflows … and WorkflowKit's own serializer."
- `electrikmilk/cherri` (`shortcut.go`) and `cherrilang.org/compiler/file-format.html` — a working
  compiler whose `Shortcut` struct enumerates the exact plist keys.
- `0xilis/RandomShortcutsRev` `ShortcutsSigning.md` — reverse-engineering notes on the signed formats.

Top-level dictionary keys (every gallery/shortcuts-app file has these; from shortcutkit + Cherri):

| Key | Type | Notes |
|---|---|---|
| `WFWorkflowActions` | array of dicts | The actions, in order (see §1.2) |
| `WFWorkflowClientVersion` | string | e.g. `"4018.0.4"`, `"1200"`, newer `"4528.0.4.2"` |
| `WFWorkflowClientRelease` | string | optional, e.g. `"2.0.0"` |
| `WFWorkflowMinimumClientVersion` | int | `900` = broad-compat floor (iOS 14+) |
| `WFWorkflowMinimumClientVersionString` | string | same value as string |
| `WFWorkflowIcon` | dict | `WFWorkflowIconStartColor` (int), `WFWorkflowIconGlyphNumber` (int) |
| `WFWorkflowTypes` | array<string> | surfaces: `ActionExtension` (share sheet), `NCWidget`, `WatchKit`, `MenuBar`, `QuickActions`, `Sleep`, `ReceivesOnScreenContent` |
| `WFQuickActionSurfaces` | array | usually `[]` |
| `WFWorkflowInputContentItemClasses` | array<string> | accepted input types, e.g. `WFURLContentItem`, `WFStringContentItem`, `WFSafariWebPageContentItem` |
| `WFWorkflowOutputContentItemClasses` | array | usually `[]` |
| `WFWorkflowImportQuestions` | array of dicts | install-time prompts; `[]` if none (see §5) |
| `WFWorkflowHasShortcutInputVariables` | bool | true if any action references `ExtensionInput` |
| `WFWorkflowHasOutputFallback` | bool | `false` |
| `WFWorkflowNoInputBehavior` | dict | optional |
| `WFWorkflowName` | string | optional — absent in practice; **the filename becomes the shortcut name** |

Import questions (from `sebj/iOS-Shortcuts-Reference`): each dict has `ActionIndex` (index into
`WFWorkflowActions`), `Category` (usually `Parameter`), `ParameterKey` (the parameter to fill),
and `DefaultValue`. This is the mechanism Apple exposes for "personalize the shortcut on your
friend's device" — i.e., per-user tokens without re-signing.

### 1.2 Actions and action identifiers

Each element of `WFWorkflowActions`:

```
{ "WFWorkflowActionIdentifier": "is.workflow.actions.downloadurl",
  "WFWorkflowActionParameters": { "UUID": "<uppercase uuid>", "WFURL": "...", "WFHTTPMethod": "GET",
                                  "ShowHeaders": true, "WFHTTPHeaders": {...}, ... } }
```

- Action identifiers are **not officially documented**. They are reverse-engineered from
  `WorkflowKit.framework`'s bundled action-definition plists. `frontboat/shortcutkit`'s
  `data/builtin-actions.json` is effectively a dump of Apple's own action definitions
  (contains `ActionClass`, `ParameterSummary`, parameter classes — clearly extracted from the
  framework), making it the most authoritative public reference. Other lists: Cherri's `actions/*.cherri`
  includes, `joshfarrant/shortcuts-js`, and `shortcutactions.com`.
- For our use case, the core action is **`is.workflow.actions.downloadurl`** ("Get Contents of URL").
  Its real parameter keys (from `builtin-actions.json`): `WFURL` (text), `WFHTTPMethod`
  (`GET|POST|PUT|PATCH|DELETE`), `ShowHeaders` (bool), `WFHTTPHeaders` (dictionary — where
  `Authorization: Bearer <token>` goes), `WFHTTPBodyType`, `WFJSONValues`, `WFFormValues`.
- To receive a URL from the **share sheet**: set `WFWorkflowTypes: ["ActionExtension"]` and
  `WFWorkflowInputContentItemClasses` to include `WFURLContentItem` (usually alongside
  `WFSafariWebPageContentItem`, `WFStringContentItem`), and have the action consume the
  `ExtensionInput`/`ShortcutInput` variable (sets `WFWorkflowHasShortcutInputVariables: true`).
- Text building (to compose `/export?u=<url>&deliver=drive`) uses `is.workflow.actions.gettext`
  (Text action) with `WFSerialization`-style attachments or `is.workflow.actions.gettext` with an
  embedded variable reference, or `is.workflow.actions.url` / `is.workflow.actions.setvariable`.

### 1.3 Signed format = AEA container

Since iOS 15, an *exportable/importable* `.shortcut` is an **Apple Encrypted Archive**, magic bytes
`AEA1`, using **AEA profile 0** (`hkdf_sha256_hmac__none__ecdsa_p256` = signed, not encrypted),
LZFSE-compressed, with authenticated header data. References: theapplewiki.com "Apple Encrypted
Archive"; `0xilis/RandomShortcutsRev` (WorkflowKit's `WFShortcutExtractor` checks the first 4 bytes
for `AEA1` and branches signed vs. unsigned extraction accordingly).

## 2. The signing requirement

### 2.1 What changed in iOS 15 / macOS Monterey

- **Pre-iOS 15**: `.shortcut` was a plain bplist; importing arbitrary files was possible (iOS 12
  trivially; iOS 13/14 after enabling "Allow Untrusted Shortcuts" / the `WFShortcutsFileSharingEnabled`
  plist flag).
- **iOS 15+**: `WFShortcutExtractor` (WorkflowKit) checks for the `AEA1` magic. For non-AEA files it
  requires `allowsOldFormatFile`, which per 0xilis's reversal "is never set to true" in practice, and
  `WFShortcutsFileSharingEnabled` is ignored unless `VCIsInternalBuild()`. **Net: unsigned files are
  rejected on all retail iOS 15+ builds.** (0xilis, `ShortcutsSigning.md`; corroborated by
  `sebj/iOS-Shortcuts-Reference` and the `indygreg/apple-platform-rs#147` discussion.)

### 2.2 The two signature flavors

Apple Support ("Share shortcuts on Mac/iPhone") and the `shortcuts(1)` man page document:

- **"People who know me" (contact-signed)** — signed **locally**; embeds the signer's Apple ID
  validation record. Importable only by the signer's own devices or people who have the signer in
  Contacts (with Private Sharing enabled in Settings → Shortcuts). 0xilis's reversal: the importer
  validates the `appleIDValidationRecord` against its own account DSID / contact hashes (SHA-256 of
  phone/email).
- **"Anyone" (iCloud-signed / notarized)** — per the man page, "**notarize[s] via iCloud**"; Apple
  receives a copy for validation and returns a signature chain. Importable by anybody. This is the
  flavor required for public distribution. Talaria's inspection of HubSign output confirms an AEA1
  container carrying **three DER certificates with an Apple issuer**.

### 2.3 `shortcuts sign` on macOS

- macOS ships `/usr/bin/shortcuts` (`shortcuts(1)` man page, Sept 8 2021; Apple Support doc
  "Run shortcuts from the command line"). `shortcuts sign --mode {anyone|people-who-know-me}
  --input in --output out` wraps `WFP2PSignedShortcutFileExporter` /
  `WFiCloudShortcutFileExporter` in WorkflowKit (0xilis).
- **`--mode anyone` requires the Mac to be signed into iCloud** (it notarizes through Apple's
  servers); `people-who-know-me` signs locally. (man page + shortcutkit's field notes: fails with
  "you must be signed into iCloud" otherwise.)
- **The input does *not* have to come from the Shortcuts app.** The man page says "a shortcut that
  you previously exported," but the Homeport MCP project's measured notes on macOS 26.6.2 state:
  "`shortcuts sign` accepts a hand-written workflow and emits a real Apple-signed `.shortcut` file —
  the popular claim that it rejects hand-built workflows is wrong." Cherri has done this for years.
  Caveat: there *was* a real macOS regression — `shortcuts sign` broke for some users on macOS 14.4+
  (Cherri issue #49) and Max Davitt reported it "broken for a while" on Sequoia (Feb 2025). Current
  status is murky; Homeport's macOS-26 measurement suggests it works again. Treat as "works, but has
  had flaky periods."
- There is **no `shortcuts share`/iCloud-link subcommand** — the CLI cannot mint iCloud links.

### 2.4 Linux signing — partial truth

`0xilis/libshortcutsign` + `0xilis/shortcut-sign` (MIT, cross-platform: Linux/macOS/Windows) can
produce AEA1 *contact-signed* files, but only with an **extracted Apple ID signing key + auth data**
(`0xilis/appleid-key-dumper`), and the result is still contact-signed — i.e., only importable by
that Apple ID's own devices/contacts. It **cannot** produce the "anyone"/iCloud-notarized signature;
that requires Apple's servers. So: Linux signing exists but does not solve public distribution.
(Cherri's docs and `wynx1123/shortcut-signer`'s SIGNING_RESEARCH reach the same conclusion.)

## 3. Distribution mechanisms that actually work

### 3.1 iCloud sharing links — `icloud.com/shortcuts/<id>`

- The standard public mechanism. Apple's docs ("Share shortcuts on iPhone or iPad/Mac"): Share →
  Copy iCloud Link → recipient taps → Get Shortcut → Add Shortcut. Links are **permanent,
  point-in-time snapshots**; "Allow Untrusted Shortcuts" is no longer needed on current iOS.
- **Creation is on-device only** (Shortcuts app on iPhone/iPad/Mac signed into an Apple ID). There is
  an on-device *action* — "Create iCloud Link for Shortcut"
  (`com.apple.shortcuts.CreateShortcutiCloudLinkAction`, per shortcutactions.com) — so a *shortcut*
  can mint links for other shortcuts, but still only on a device. No public server-side API.
- Bonus: the undocumented records endpoint `icloud.com/shortcuts/api/records/<id>` returns JSON
  whose `fields.shortcut.value.downloadURL` is the **unsigned bplist** of a shared shortcut — useful
  for round-tripping/decompiling (0xilis/snoolie writeup; confirmed by multiple blog posts).

### 3.2 `shortcuts://` URL scheme

- **Documented** (Apple Support): `shortcuts://`, `shortcuts://create-shortcut`,
  `shortcuts://open-shortcut?name=`, `shortcuts://run-shortcut?name=&input=&text=` (plus
  `x-callback-url` variants). None of these install a shortcut.
- **Undocumented**: `shortcuts://import-shortcut?url=<url>&name=<name>` (with a `silent` flag)
  circulated since the Workflow era. **Current status: effectively dead for arbitrary URLs** — the
  nexpaper project reports it "takes only iCloud links" now, and Max Davitt could not get it working
  at all on current systems. Do not rely on it. (It was also a security concern: `silent=true`
  would import without interaction.)

### 3.3 Serving a signed `.shortcut` over HTTPS

**Works today.** Safari on iOS downloads the file; the user taps it in the Downloads list or Files
app → Shortcuts opens the review sheet → "Add Shortcut". Live example: Pensova ships its "Hey Siri,
capture this" shortcut exactly this way (Settings → Get the Shortcut → Safari download → Add
Shortcut, with an import question for the per-user link). Serve as `application/octet-stream` (or
`application/x-apple-shortcut`; the file UTI is `com.apple.shortcut`) with
`Content-Disposition: attachment; filename="X.shortcut"`. Signed files carry the whole trust story —
no special MIME type is required for the file to import once opened.

### 3.4 MDM / configuration profiles / web clips

**Not supported.** Apple exposes no MDM payload for installing or managing Shortcuts — confirmed by
Jamf and Cisco/Meraki community threads ("shortcuts are not currently supported by Apple MDM"). Web
Clip profiles only place URL bookmarks on the home screen; a `shortcuts://` URL in a web clip can't
install anything either. Dead end.

## 4. Practical workarounds used by real projects

1. **Sign once, host forever** — the dominant pattern. Build on a Mac/iPhone, export "for Anyone"
   (or `shortcuts sign --mode anyone`), commit the signed binary, serve it or link to it. Because of
   `WFWorkflowImportQuestions`, **one artifact serves all users even when each needs a unique token** —
   exactly what nexpaper does ("the operator shares a finished one by an iCloud link … the shortcut
   asks each person for their own address and key when it is added").
2. **RoutineHub HubSign** — community signing service, launched Sept 2024, now part of RoutineHub's
   official API: `POST https://routinehub.co/api/v1/sign-shortcut` (multipart `shortcut_name`,
   `shortcut_file`, `api_key`; returns `application/octet-stream` AEA1). Requires a **HubSign API key
   and an active paid membership** — *unless called by an "approved partner client"*, which is how the
   Cherri compiler uses it (it sends `User-Agent: cherri/<v>`; older endpoint
   `hubsign.routinehub.services/sign` accepted raw plist bodies). Caveat: it's a third-party service —
   availability/ToS/abuse policies apply; it may refuse non-partner clients without a key. Evidence it
   produces genuinely Apple-signed "anyone" files: Talaria verifies the returned AEA1 contains 3 certs
   issued by Apple; wynx1123/shortcut-signer, spenseay/shoutabout docs.
3. **Self-hosted macOS signing server** — `scaxyz/shortcut-signing-server` (Go): an HTTP wrapper
   around `shortcuts sign`; ships `docker-osx.md` for running it inside a docker-osx macOS VM (needs
   a signed-in iCloud account). Cherri's `--signing-server=` supports this API shape directly
   (`{"shortcutName": ..., "shortcut": "<XML plist>"}`).
4. **On-device generator shortcuts** — a "meta" shortcut that assembles plist XML on-device and
   publishes via the Create-iCloud-Link action, or extracts unsigned plists from iCloud record URLs.
   Used by the embeddable-shortcuts community; clever but fragile and still requires a first-party
   seed shortcut.
5. **Shortcut compiler ecosystems** — Cherri (Go DSL → plist → sign locally on macOS or via HubSign),
   Jellycuts (iOS app, deprecated by the signing requirement), shortcutkit, Homeport MCP
   (`shortcuts_build`: action list → signed file via `shortcuts sign`).

## 5. Bottom line for the Cloudflare Worker use case

The honest answer: **"generate a fully-importable `.shortcut` on a Linux server with no Apple
infrastructure anywhere" is not possible** — the AEA1 signature ultimately requires either Apple's
notarization endpoint (reachable only from signed-in Apple software) or a per-recipient contact
signature. But that constraint barely matters, because:

**Recommended: Option A — one signed artifact + import question (zero ongoing infrastructure)**

1. Build the shortcut once in Shortcuts.app (or generate the plist and run
   `shortcuts sign --mode anyone` on any Mac signed into iCloud).
2. Include an **import question** mapped to the action/parameter holding the Bearer token — each
   user is prompted for *their* token at install time, so the same file/link works for everyone.
   (Simplest implementation: keep the token in its own Text/Dictionary field rather than buried in
   `WFHTTPHeaders`, so the import question's `ParameterKey` mapping is clean.)
3. Either (a) create an iCloud share link on-device once and put it behind an "Add to iPhone" button
   (nicest UX — native Get Shortcut sheet), or (b) host the signed `.shortcut` on the worker as a
   download (works; one extra tap through Downloads/Files).
4. The shortcut itself: `WFWorkflowTypes: ["ActionExtension"]`, input classes
   `WFURLContentItem`/`WFSafariWebPageContentItem`, then a Text action building
   `https://<worker>/export?u=<Shortcut Input>&deliver=drive` and `is.workflow.actions.downloadurl`
   with `WFHTTPHeaders.Authorization = Bearer <token>`.

**If per-user customization must be dynamic (Option B):** the worker generates the XML plist itself
(it's just text — `WFWorkflowActions` etc.; embed the token directly, no import question), POSTs it
to **HubSign** with a RoutineHub API key + paid membership, and streams the returned signed file to
the user. Viable today from a Worker; adds a paid third-party dependency.

**If you want to own signing (Option C):** run `scaxyz/shortcut-signing-server` (or a tiny script
calling `shortcuts sign --mode anyone`) on a Mac mini / macOS CI runner / docker-osx VM logged into
a dedicated iCloud account. Then the worker can sign on demand, fully self-managed.

**Don't bother with:** unsigned files (rejected since iOS 15), `shortcuts://import-shortcut` (dead
for non-iCloud URLs), MDM/web clips (unsupported), `0xilis/shortcut-sign` on Linux (contact-signed
only — recipients can't import), and fronting Apple's iCloud-link creation API (no public API;
authenticated reverse-engineering only — fragile and ToS-risky).

## Sources

- Apple Support — Share shortcuts on iPhone or iPad / on Mac:
  https://support.apple.com/guide/shortcuts/share-shortcuts-apdf01f8c054/ios
- Apple Support — Run shortcuts from the command line (`shortcuts sign` modes, iCloud notarization):
  https://support.apple.com/guide/shortcuts-mac/run-shortcuts-from-the-command-line-apd455c82f02/mac
- `shortcuts(1)` man page: https://keith.github.io/xcode-man-pages/shortcuts.1.html
- Apple Support — Shortcuts URL scheme (open/create/run; no import):
  https://support.apple.com/guide/shortcuts/open-create-and-run-a-shortcut-apda283236d7/ios
- File format references: https://github.com/sebj/iOS-Shortcuts-Reference ;
  https://github.com/frontboat/shortcutkit/blob/main/docs/shortcut-file-format.md (+
  `data/builtin-actions.json` for action schemas incl. `is.workflow.actions.downloadurl`);
  https://cherrilang.org/compiler/file-format.html ;
  https://github.com/electrikmilk/cherri/blob/main/shortcut.go
- Signing internals: https://github.com/0xilis/RandomShortcutsRev/blob/main/ShortcutsSigning.md ;
  https://theapplewiki.com/wiki/Apple_Encrypted_Archive ;
  https://snoolie.gay/archive/blog/shortcuts/fileformat ;
  https://github.com/indygreg/apple-platform-rs/issues/147
- `shortcuts sign` accepts hand-built plists (measured, macOS 26.6.2):
  https://glama.ai/mcp/servers/CapitalX/homeport ; conflicting breakage reports:
  https://github.com/electrikmilk/cherri/issues/49 ,
  https://max.davitt.me/blog/reproducible-apple-shortcuts/
- Cross-platform signing: https://github.com/0xilis/libshortcutsign ,
  https://github.com/0xilis/shortcut-sign , https://github.com/0xilis/appleid-key-dumper
- Signing services: https://github.com/scaxyz/shortcut-signing-server (incl. `docker-osx.md`);
  RoutineHub OpenAPI `POST /sign-shortcut` (https://routinehub.co/v1/openapi.json);
  Cherri `signing_service.go`; https://routinehub.co/changelog/ (HubSign launch);
  https://github.com/wynx1123/shortcut-signer ; https://github.com/mjneuroart/talaria
- Import-question distribution pattern in production:
  https://github.com/DerKezorm/nexpaper/blob/main/docs/iphone-shortcut.md
- Signed-file download flow in production: https://pensova.com/help/add-from-siri
- `import-shortcut` URL scheme status: DerKezorm/nexpaper doc (iCloud-links-only);
  https://max.davitt.me/blog/reproducible-apple-shortcuts/ (didn't work at all)
- MDM non-support: https://community.jamf.com/general-discussions-2/how-to-add-a-shortcut-to-the-ipad-home-screen-48027 ,
  https://community.cisco.com/t5/endpoint-security/shortcuts-quot-add-to-home-screen-quot-feature-not-working-am-i/td-p/5448582
