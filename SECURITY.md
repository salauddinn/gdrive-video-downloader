# Security Policy

## Supported Versions

Only the latest code on the `main` branch (currently `1.5.x`) receives security fixes.

| Version | Supported |
| ------- | --------- |
| 1.5.x (`main`) | Yes |
| < 1.5.0 | No |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately via GitHub Security Advisories for this repository:
1. Open the repository's **Security** tab on GitHub.
2. Select **Report a vulnerability** (private vulnerability reporting), if enabled.

If private vulnerability reporting is not available, open a minimal issue asking for a private contact channel **without** posting exploit details, tokens, or personal URLs.

Please include:
- A clear description of the vulnerability and potential impact.
- Affected files/versions (e.g., `background.js`, `manifest.json`, extension version).
- Steps to reproduce or a minimal proof of concept.

You can expect a best-effort acknowledgement within a few days, followed by a fix or guidance once confirmed.

## Security & Privacy Model

- **Local-only execution:** This extension runs entirely inside your browser with no external servers, analytics, or telemetry.
- **Permissions:**
  - `webRequest` observes HTTPS requests on Drive, the embedded player and Google media hosts listed in the manifest. The 1.6 preview also supports individually approved HTTPS hosts. Only grant access to hosts you trust. Capture requires a Drive tab and a path ending in `/videoplayback`.
  - `downloads`: Saves the selected media stream locally via Chrome's download manager.
  - `storage`: Stores captured stream URLs and user preferences (`debugMode`, `autoDetection`) locally in `chrome.storage.local`.
- **Token hygiene:** Diagnostic metadata (`lastStreamMeta`) includes host, method, a normalized path, recognized parameter names, MIME type, numeric itag and request flags. It omits signatures and raw URLs. When sharing logs in public issues, always redact full `videoplayback` URLs, cookies, and tokens.
