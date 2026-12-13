# Privacy Policy

_Last updated: 2026-12-13_

**x-article-to-kobo-worker** ("the Service") converts publicly accessible articles on x.com into EPUB or PDF documents and, at your explicit request, uploads the generated file to your own Google Drive.

## What the Service accesses

- **The article URL you submit.** The Service fetches that public page and parses its content to build the document.
- **Your Google Drive (optional).** Only if you choose `deliver=drive`/`both`. The Service uses the OAuth scope `https://www.googleapis.com/auth/drive.file`, which grants access **only to files and folders the Service itself creates** (a folder such as `/Rakuten Kobo/` and the exported documents). The Service cannot read, list, or modify any of your other Drive files.
- **Your Google account identity.** Only what is needed to perform OAuth; the Service requests no profile, email, or contacts scopes.

## What the Service stores

- **Server-side:** your OAuth credentials (client ID, client secret, refresh token) are stored as encrypted Cloudflare Worker secrets, used solely to mint short-lived access tokens at upload time.
- **Not stored:** article content, generated documents, access tokens, request logs containing your URLs, analytics, or any per-user database. Documents are generated in memory per request and never persisted.

## Sharing

No data is sold, shared, or disclosed to third parties. The only third parties the Service contacts are x.com (to fetch the article) and Google's OAuth/Drive APIs (to upload files you requested).

## Revocation

You can revoke the Service's Drive access at any time at https://myaccount.google.com/permissions — revocation takes effect immediately; the stored refresh token becomes inert and no further uploads occur.

## Contact

Questions or deletion requests: open an issue at the project's GitHub repository.
