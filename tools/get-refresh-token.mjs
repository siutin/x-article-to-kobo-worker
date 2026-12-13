#!/usr/bin/env node
// One-time helper: runs the OAuth consent flow against a "Desktop app"
// client and prints the refresh token for `wrangler secret put`.
// (Desktop clients allow the http://127.0.0.1:8788/callback loopback
// redirect without registration; a "Web application" client works too if
// you register that redirect URI.)
//
// Prereqs (Google Cloud console):
//   1. Consent as the Google account that OWNS the target Drive folder —
//      the refresh token's Drive is the consenting account's. If several
//      accounts are signed in, append &login_hint=<email> to the auth URL.
//   2. OAuth consent screen set to "In production" (Testing expires refresh
//      tokens after 7 days). "In production" does not require app
//      verification — an unverified app still issues refresh tokens.
//      `drive` is a restricted scope, so consent shows an "unverified app"
//      warning once — proceed via "Advanced → Continue". The full scope is
//      deliberate: drive.file cannot see folders it didn't create, and a
//      pre-existing "Rakuten Kobo" folder predates this app.
//   3. Drive API enabled.
//
// Usage: node tools/get-refresh-token.mjs <client_id> <client_secret>

import http from "node:http";

const [clientId, clientSecret] = process.argv.slice(2);
if (!clientId || !clientSecret) {
  console.error("usage: node tools/get-refresh-token.mjs <client_id> <client_secret>");
  process.exit(1);
}

const REDIRECT = "http://127.0.0.1:8788/callback";
const authUrl =
  "https://accounts.google.com/o/oauth2/v2/auth?" +
  new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/drive",
    access_type: "offline",
    prompt: "consent",
  });

console.log("\nOpen this URL in your browser and approve:\n");
console.log(authUrl + "\n");

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, REDIRECT);
  if (u.pathname !== "/callback") {
    res.writeHead(404).end();
    return;
  }
  const code = u.searchParams.get("code");
  if (!code) {
    res.writeHead(400).end("no code in callback");
    return;
  }
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: REDIRECT,
      code,
      grant_type: "authorization_code",
    }),
  });
  const data = await tokenRes.json();
  res.writeHead(200, { "Content-Type": "text/plain" }).end("Done — check your terminal.\n");

  if (!data.refresh_token) {
    console.error("No refresh_token in response:", data);
    process.exit(1);
  }
  console.log("refresh_token:", data.refresh_token, "\n");
  console.log("Set the worker secrets:");
  console.log("  npx wrangler secret put GOOGLE_CLIENT_ID");
  console.log("  npx wrangler secret put GOOGLE_CLIENT_SECRET");
  console.log("  npx wrangler secret put GOOGLE_REFRESH_TOKEN");
  server.close();
  process.exit(0);
});

server.listen(8788, "127.0.0.1", () => {
  console.log("Waiting for the OAuth callback on http://127.0.0.1:8788 ...\n");
});
