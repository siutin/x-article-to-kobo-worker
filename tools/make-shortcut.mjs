#!/usr/bin/env node
// Generate an UNSIGNED .shortcut (XML plist) that calls the worker's /export
// endpoint from the iOS share sheet. Since iOS 15 only *signed* .shortcut files
// import, run `shortcuts sign --mode anyone` on a Mac once, then distribute the
// signed file or an iCloud link. See docs/ios-shortcut-generation.md.
//
//   node tools/make-shortcut.mjs [options]
//
// Options:
//   --worker <url>    worker base URL        (required, or $WORKER_URL)
//   --format <f>      epub | pdf             (default: epub)
//   --deliver <d>     file | drive | both    (default: drive)
//   --name <name>     shortcut/file name     (default: "X Article to Kobo")
//   --out <path>      output path            (default: out/<name>.shortcut)
//
// The shortcut asks each installer for the worker URL and their AUTH_TOKEN via
// WFWorkflowImportQuestions, so one signed file serves every user.

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1]]);
    return acc;
  }, [])
);

const WORKER = (args.worker || process.env.WORKER_URL || "").replace(
  /\/+$/,
  ""
);
if (!/^https:\/\/.+/.test(WORKER)) {
  console.error("error: pass --worker https://<your-worker>.workers.dev");
  process.exit(1);
}
const FORMAT = args.format || "epub";
const DELIVER = args.deliver || "drive";
const NAME = args.name || "X Article to Kobo";

if (!["epub", "pdf"].includes(FORMAT)) {
  console.error(`bad --format "${FORMAT}" (epub|pdf)`);
  process.exit(1);
}
if (!["file", "drive", "both"].includes(DELIVER)) {
  console.error(`bad --deliver "${DELIVER}" (file|drive|both)`);
  process.exit(1);
}

const uuid = () => randomUUID().toUpperCase();

// Shortcuts stores interpolated text as a "token string": the literal text
// contains U+FFFC placeholders and attachmentsByRange maps each "{pos, len}"
// to the variable/action-output placed there.
const tokenString = (parts) => {
  let string = "";
  const attachmentsByRange = {};
  for (const part of parts) {
    if (typeof part === "string") {
      string += part;
    } else {
      attachmentsByRange[`{${string.length}, 1}`] = part;
      string += "￼";
    }
  }
  return {
    WFSerializationType: "WFTextTokenString",
    Value: { string, attachmentsByRange },
  };
};

const extensionInput = { Type: "ExtensionInput" };
const variable = (name) => ({ Type: "Variable", VariableName: name });
const actionOutput = (uuid, name) => ({
  Type: "ActionOutput",
  OutputUUID: uuid,
  OutputName: name,
});

// A whole value that is a single variable/attachment reference — how Shortcuts
// writes explicit action inputs (WFInput). Without it, Set Variable silently
// stores nothing and Save File gets no file.
const attachment = (value) => ({
  WFSerializationType: "WFTextTokenAttachment",
  Value: value,
});

const action = (identifier, parameters) => ({
  WFWorkflowActionIdentifier: identifier,
  WFWorkflowActionParameters: { UUID: uuid(), ...parameters },
});

const dictValue = (items) => ({
  WFSerializationType: "WFDictionaryFieldValue",
  Value: { WFDictionaryFieldValueItems: items },
});

const textItem = (key, value) => ({
  WFItemType: 0,
  WFKey: tokenString([key]),
  WFValue: tokenString(Array.isArray(value) ? value : [value]),
});

// --- actions ---------------------------------------------------------------
// 0-3: two Text actions (worker URL, bearer token) parked in named variables so
//      import questions have a clean ParameterKey to fill.
// 4:   Text composing the request URL — the share-sheet input gets interpolated
//      here, so the download action's URL parameter only ever holds text.
//      (Interpolating ExtensionInput straight into the URL param fails with
//      "couldn't convert from Rich Text to URL" when the input is a file.)
// 5:   Get Contents of URL → GET <worker>/export?u=<share url>&…
// 6:   drive → Show Result (JSON receipt); file|both → Save File (epub/pdf).
const exportUrl = action("is.workflow.actions.gettext", {
  WFTextActionText: tokenString([
    variable("Worker Base URL"),
    "/export?u=",
    extensionInput,
    `&deliver=${DELIVER}&format=${FORMAT}`,
  ]),
});

const urlAction = action("is.workflow.actions.downloadurl", {
  WFURL: tokenString([
    actionOutput(exportUrl.WFWorkflowActionParameters.UUID, "Text"),
  ]),
  WFHTTPMethod: "GET",
  ShowHeaders: true,
  WFHTTPHeaders: dictValue([
    textItem("Authorization", ["Bearer ", variable("Auth Token")]),
  ]),
});

const last =
  DELIVER === "drive"
    ? action("is.workflow.actions.showresult", {
        Text: tokenString([
          actionOutput(
            urlAction.WFWorkflowActionParameters.UUID,
            "Contents of URL"
          ),
        ]),
      })
    : action("is.workflow.actions.documentpicker.save", {
        WFInput: attachment(
          actionOutput(
            urlAction.WFWorkflowActionParameters.UUID,
            "Contents of URL"
          )
        ),
        WFAskWhereToSave: true,
      });

const workerText = action("is.workflow.actions.gettext", {
  WFTextActionText: tokenString([WORKER]),
});
const tokenText = action("is.workflow.actions.gettext", {
  WFTextActionText: tokenString(["paste-your-token-here"]),
});

const workflow = {
  WFWorkflowQuickActionSurfaces: [],
  WFWorkflowClientVersion: "3035.0.4",
  WFWorkflowMinimumClientVersion: 900,
  WFWorkflowMinimumClientVersionString: "900",
  WFWorkflowIcon: {
    WFWorkflowIconStartColor: 4282601983,
    WFWorkflowIconGlyphNumber: 61440,
  },
  WFWorkflowTypes: ["ActionExtension", "ReceivesOnScreenContent"],
  // URL-family items only — with file/rich-text classes accepted, a non-URL
  // share payload reaches the URL field and dies at conversion.
  WFWorkflowInputContentItemClasses: [
    "WFURLContentItem",
    "WFSafariWebPageContentItem",
    "WFStringContentItem",
  ],
  WFWorkflowOutputContentItemClasses: [],
  WFWorkflowHasShortcutInputVariables: true,
  WFWorkflowHasOutputFallback: false,
  WFWorkflowActions: [
    workerText,
    action("is.workflow.actions.setvariable", {
      WFVariableName: "Worker Base URL",
      WFInput: attachment(
        actionOutput(workerText.WFWorkflowActionParameters.UUID, "Text")
      ),
    }),
    tokenText,
    action("is.workflow.actions.setvariable", {
      WFVariableName: "Auth Token",
      WFInput: attachment(
        actionOutput(tokenText.WFWorkflowActionParameters.UUID, "Text")
      ),
    }),
    exportUrl,
    urlAction,
    last,
  ],
  WFWorkflowImportQuestions: [
    {
      ActionIndex: 0,
      Category: "Parameter",
      ParameterKey: "WFTextActionText",
      Text: "Worker base URL",
      DefaultValue: WORKER,
    },
    {
      ActionIndex: 2,
      Category: "Parameter",
      ParameterKey: "WFTextActionText",
      Text: "AUTH_TOKEN — the Bearer token you set with `wrangler secret put AUTH_TOKEN`",
      DefaultValue: "",
    },
  ],
};

// --- minimal XML plist serializer -------------------------------------------
const esc = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const plistValue = (v, i) => {
  const t = "\t".repeat(i);
  if (Array.isArray(v))
    return `${t}<array>\n${v.map((x) => plistValue(x, i + 1)).join("\n")}\n${t}</array>`;
  if (v !== null && typeof v === "object") {
    const entries = Object.entries(v)
      .map(([k, x]) => `${t}\t<key>${esc(k)}</key>\n${plistValue(x, i + 1)}`)
      .join("\n");
    return `${t}<dict>\n${entries}\n${t}</dict>`;
  }
  if (typeof v === "boolean") return `${t}<${v}/>`;
  if (typeof v === "number")
    return Number.isInteger(v)
      ? `${t}<integer>${v}</integer>`
      : `${t}<real>${v}</real>`;
  return `${t}<string>${esc(String(v))}</string>`;
};

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${plistValue(workflow, 0)}
</plist>
`;

const out = args.out || join("out", `${NAME}.shortcut`);
mkdirSync("out", { recursive: true });
writeFileSync(out, xml);

console.log(`wrote ${out} (unsigned, ${basename(out)})`);
console.log(`
Next step — sign it once on a Mac signed into iCloud:

  shortcuts sign --mode anyone -i "${out}" -o "${NAME} (signed).shortcut"

Then either create an iCloud link for the signed file in the Shortcuts app, or
host the signed file and link to it (Safari download → open → Add Shortcut).
Import questions ask each installer for their AUTH_TOKEN — no per-user builds.`);
