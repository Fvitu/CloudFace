# Security Policy

CloudFace is built around a strict **Zero-Knowledge End-to-End Encryption (E2EE)** model. Security vulnerabilities—especially those affecting browser cryptography, preview isolation, authentication cookies, or CSRF/XSS boundaries—are taken seriously.

## Supported Versions

Only the latest state on the `main` branch is actively maintained and receives security updates.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, please use GitHub's private vulnerability reporting feature:

- Go to the repository's **Security** tab and click **Report a vulnerability** (or open a private advisory directly at `https://github.com/Fvitu/CloudFace/security/advisories/new`).

When reporting an issue, please include as much detail as possible:
- A clear description of the vulnerability and its potential impact.
- Step-by-step reproduction instructions or a minimal proof of concept.
- Affected files, endpoints, or browser/environment versions.

## Cryptographic & Operational Scope

- **Client-side encryption:** File payloads (`CF02`/`CF03`), manifests (`CFM2`), and master keys (`PBKDF2-SHA256` 600,000 iterations → non-extractable `AES-256-GCM` `CryptoKey`) are handled strictly inside the browser.
- **No master password recovery:** Because the server never sees your master password or derived key, lost passwords cannot be recovered.
- **Session security:** Hugging Face access tokens are stored solely inside an `HttpOnly`, `SameSite=Strict` cookie sealed with `AES-256-GCM` (`CLOUDFACE_SESSION_SECRET`).
- **Deployment requirements:** Always deploy over **HTTPS** with a strong, persistent `CLOUDFACE_SESSION_SECRET` (at least 32 random bytes).
