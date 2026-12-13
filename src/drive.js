// Google Drive upload — port of the extension's resumable-upload flow, with
// chrome.identity replaced by a refresh-token exchange. Service accounts are
// a dead end here (zero storage quota, shared drives need Workspace); a
// refresh token from a one-time OAuth consent is the right credential.
// Requires a "Web application" OAuth client whose consent screen is set to
// "In production" (Testing mode expires refresh tokens after 7 days).

export function driveConfigured(env) {
  return !!(
    env.GOOGLE_CLIENT_ID &&
    env.GOOGLE_CLIENT_SECRET &&
    env.GOOGLE_REFRESH_TOKEN
  );
}

async function getAccessToken(env) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`OAuth token ${res.status}: ${body.slice(0, 200)}`);
  }
  return (await res.json()).access_token;
}

async function driveApi(token, url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const err = new Error(`Drive API ${res.status}: ${body.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function findFolder(token, name, parentId) {
  const q =
    `name='${name.replace(/'/g, "\\'")}'` +
    ` and mimeType='application/vnd.google-apps.folder'` +
    ` and '${parentId}' in parents and trashed=false`;
  const data = await driveApi(
    token,
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id)`
  );
  return data.files && data.files[0] ? data.files[0].id : null;
}

// Debug helper: every folder with this name the token can see (drive.file
// only returns app-created ones — that's the point of this diagnostic).
export async function tokenScope(env) {
  const token = await getAccessToken(env);
  const res = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`
  );
  const data = await res.json().catch(() => ({}));
  return data.scope || null;
}

export async function listNamedFolders(env, name, contains = false) {
  const token = await getAccessToken(env);
  const escaped = String(name).replace(/'/g, "\\'");
  const q =
    (contains ? `name contains '${escaped}'` : `name='${escaped}'`) +
    ` and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const data = await driveApi(
    token,
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}` +
      `&fields=files(id,name,parents,webViewLink)`
  );
  return data.files || [];
}

async function getFileMeta(token, fileId) {
  return driveApi(
    token,
    `https://www.googleapis.com/drive/v3/files/${fileId}` +
      `?fields=id,name,parents,webViewLink`
  );
}

async function createFolder(token, name, parentId) {
  const data = await driveApi(token, "https://www.googleapis.com/drive/v3/files", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentId],
    }),
  });
  return data.id;
}

async function ensureFolderPath(token, path) {
  let parentId = "root";
  const parts = String(path || "")
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean);
  for (const name of parts) {
    const found = await findFolder(token, name, parentId);
    if (found) {
      parentId = found;
      continue;
    }
    try {
      parentId = await createFolder(token, name, parentId);
    } catch (err) {
      // Drive reports a concurrent create as 409; adopt the winner instead.
      if (!err || err.status !== 409) throw err;
      const winner = await findFolder(token, name, parentId);
      if (!winner) throw err;
      parentId = winner;
    }
  }
  return parentId;
}

// Resumable upload (256 KiB chunks) — same flow as the extension, minus the
// progress reporting (a Worker request has nothing to report to).
export async function uploadToDrive(env, bytes, filename, mime, folderPath) {
  const token = await getAccessToken(env);
  const parentId = await ensureFolderPath(token, folderPath || "/Rakuten Kobo/");

  const init = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": mime,
        "X-Upload-Content-Length": String(bytes.length),
      },
      body: JSON.stringify({ name: filename, parents: [parentId] }),
    }
  );
  if (!init.ok) {
    const body = await init.text().catch(() => "");
    throw new Error(`Drive API ${init.status}: ${body.slice(0, 200)}`);
  }
  const session = init.headers.get("Location");
  if (!session) throw new Error("Drive API: no resumable session URI");

  const CHUNK = 262144;
  const CHUNK_ATTEMPTS = 3;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let start = 0;
  while (start < bytes.length) {
    const end = Math.min(start + CHUNK, bytes.length);
    let res;
    for (let attempt = 1; ; attempt += 1) {
      try {
        res = await fetch(session, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Range": `bytes ${start}-${end - 1}/${bytes.length}`,
          },
          body: bytes.subarray(start, end),
        });
      } catch (err) {
        if (attempt >= CHUNK_ATTEMPTS) {
          throw new Error(
            `Drive upload: chunk failed after ${attempt} attempts: ` +
              String(err && err.message ? err.message : err)
          );
        }
        await sleep(250 * attempt);
        continue;
      }
      if (res.ok || res.status === 308) break;
      const transient = res.status === 429 || res.status >= 500;
      if (!transient || attempt >= CHUNK_ATTEMPTS) {
        const body = await res.text().catch(() => "");
        throw new Error(
          `Drive API ${res.status}` +
            (transient ? ` (after ${attempt} attempts)` : "") +
            `: ${body.slice(0, 200)}`
        );
      }
      await sleep(250 * attempt);
    }
    if (res.status === 308) {
      const range = res.headers.get("Range"); // "bytes=0-N"
      start = range ? parseInt(range.split("-")[1], 10) + 1 : end;
      continue;
    }
    const file = await res.json();
    if (!file || !file.id) {
      throw new Error("Drive upload: success response without a file id");
    }
    // The resumable response omits parents/webViewLink — fetch them so the
    // receipt shows where the file actually landed.
    return await getFileMeta(token, file.id);
  }
  throw new Error("Drive upload: no final response from resumable session");
}
