<div align="center">

<img src="public/logo.svg" alt="CloudFace logo" width="76" height="76" />

# CloudFace

### Your Zero-Knowledge Encrypted Cloud Drive — Powered by Hugging Face Datasets

**Up to ~7 TB of free cloud storage (public encrypted datasets) or 100 GB free private storage (1 TB on Pro) — with zero external databases, no monthly storage fees, and true client-side AES-256-GCM encryption.**

[![Live App](https://img.shields.io/badge/Try_CloudFace-Live_Demo-3B82F6?style=for-the-badge&logo=vercel&logoColor=white)](https://cloudface.fvitu.qzz.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-1E293B?style=for-the-badge)](LICENSE)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-090B10?style=for-the-badge&logo=nextdotjs&logoColor=white)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Web Crypto E2EE](https://img.shields.io/badge/E2EE-AES--256--GCM-10B981?style=for-the-badge&logo=letsencrypt&logoColor=white)](#-zero-knowledge-security-model)
[![Hugging Face Hub](https://img.shields.io/badge/Storage-Hugging_Face_Datasets-F59E0B?style=for-the-badge&logo=huggingface&logoColor=black)](https://huggingface.co/)

<br />

<img src="docs/images/1-CloudFace.png" alt="CloudFace responsive web and mobile explorer interface" width="100%" />

<br />

*Seamless across desktop and mobile — try it live at **[cloudface.fvitu.qzz.io](https://cloudface.fvitu.qzz.io/)** or self-host in minutes.*

</div>

---

## Why CloudFace?

Most "free" cloud storage tiers cap you at 5–15 GB, lock your files behind proprietary servers, or scan your unencrypted data. Self-hosted alternatives usually demand databases, object-storage bills, and complex infrastructure.

**CloudFace flips the model:**

- **Up to ~7 TB of Free Cloud Storage** — Use your own Hugging Face account as your personal cloud backend: **100 GiB free on Private Datasets** (**1 TiB on HF Pro**), or switch any vault to a **Public Encrypted Dataset** to unlock **up to ~7 TB (6.9 TiB) of free storage** — with unlimited vaults across datasets and zero storage bills.
- **No Database Required** — No PostgreSQL, MySQL, or Redis. Your encrypted index (`vault.enc`) and encrypted blobs live directly inside your Hugging Face Dataset repository.
- **True Zero-Knowledge Privacy** — Your master password and derived `CryptoKey` never leave browser memory. Neither the CloudFace server nor Hugging Face ever sees your password, file contents, file names, or folder structure.
- **Built for Speed & Large Files** — Client-side Web Workers encrypt files off the main thread and stream uploads directly to Hugging Face S3/LFS via presigned URLs with multipart checkpoints and streaming decryption.
- **Native-Feeling Dark UI** — An Obsidian & Sapphire workspace designed for both desktop and mobile browsers, complete with drag-and-drop folder uploads, keyboard shortcuts, undo history, and instant in-memory previews.

---

## Core Capabilities

### Encrypted Cloud Explorer
- **Multi-Vault Drives** — Create, switch between, rename, and manage visibility (`Private` / `Public`) across multiple Hugging Face Dataset vaults from one sidebar.
- **Drag-and-Drop Folder Uploads** — Import entire directory trees via file picker or drag-and-drop while preserving folder hierarchy.
- **Complete File Management** — Nested colored folders, grid / list / preview layouts, real-time encrypted search, sorting, multi-select, copy/cut/paste, undo history, favorites, recent files, and trash with batch cleanup.
- **Large-File Streaming & Resume** — Files over 3.5 MiB upload directly via S3 LFS presigned URLs; massive files split into encrypted **256 MiB** `CF03` multipart chunks with automatic checkpoint recovery and streaming download decryption.
- **Live Quota & Commit Telemetry** — Track private/public Hugging Face storage usage and hourly Git commit rate limits right in the dashboard.
- **Bilingual Interface** — Full **English & Spanish** support with automatic device language detection and instant toggle.

### In-Memory Preview & Live Code Editor

Preview files without writing unencrypted data to disk. Everything is decrypted on the fly inside isolated browser memory, and code or text files can be edited, re-encrypted, and saved straight back to your vault.

<div align="center">
  <img src="docs/images/2-CloudFace.png" alt="CloudFace in-memory code editor previewing Package.swift" width="92%" />
</div>

<br />

| Category | Supported Formats & Capabilities |
| :--- | :--- |
| **Code & Text** | Live in-memory text/code editor with save-back re-encryption, print, and download (`.ts`, `.swift`, `.py`, `.json`, `.md`, etc.) |
| **Documents** | Sandboxed high-fidelity viewers for **PDF**, **DOCX**, **ODT**, and **RTF** with print support |
| **Office Suites** | Multi-sheet **XLSX / CSV** spreadsheet viewer and **PPTX** presentation slide viewer |
| **Media** | Fluid image viewer (zoom, pan, rotate) + custom **Audio** (spectrum visualizer) & **Video** players |
| **Archives** | Inspect contents inside **ZIP**, **JAR**, and **EPUB** archives safely with zip-bomb protection |

---

## Zero-Knowledge Security Model

<div align="center">
  <img src="docs/images/3-CloudFace.png" alt="CloudFace zero-knowledge master password vault unlock screen" width="92%" />
</div>

<br />

CloudFace is architected so that **cryptographic trust stays strictly in your browser**:

```mermaid
flowchart LR
    A["Browser (Web Crypto API)"] -->|"1. PBKDF2-SHA256 (600k iters)"| B["Non-extractable AES-256-GCM Key (RAM only)"]
    B -->|"2. Encrypts vault.enc (CFM2) & blobs (CF02/CF03)"| C["Ciphertext + Auth Tags"]
    C -->|"3. Next.js Stateless Proxy / Direct S3 LFS"| D["Hugging Face Dataset (Private or Public)"]
```

1. **Key Derivation (`PBKDF2-SHA256`)** — New vaults derive a **256-bit `AES-GCM` `CryptoKey`** using **600,000 iterations** and a random 16+ byte salt. The key is created with `extractable: false` and lives strictly in browser memory — never sent to the server and never written to cookies, `localStorage`, or `sessionStorage`.
2. **Authenticated Chunked Encryption (`CF02` / `CF03`)** — Files are encrypted in **8 MiB** blocks with random 96-bit IVs and per-chunk Additional Authenticated Data (AAD) binding the `blobId`, chunk index, total chunks, and final-chunk flag to prevent tampering, reordering, or silent truncation. Legacy `CF01` blobs remain readable.
3. **Encrypted Vault Manifest (`CFM2`)** — All file names, extensions, MIME types, sizes, and folder trees are compressed (when > 8 KiB) and encrypted into `vault.enc`, bound via AAD to the repository ID and monotonic sequence number to protect against cross-repo swapping and rollback.
4. **Sealed Stateless Proxy** — Your Hugging Face access token is validated server-side and sealed with `AES-256-GCM` inside an `HttpOnly`, `SameSite=Strict` cookie (`__Host-` in HTTPS production). It is never exposed to client-side JavaScript.
5. **Hardened Browser Isolation** — Strict Content-Security-Policy (`frame-ancestors 'none'`, `object-src 'none'`), sandboxed document rendering, zip-bomb/recursion bounds, CSRF `Origin` checks, and automatic preview-cache purge on vault lock.

### Private vs. Public Vaults (~7 TB Capacity) & Security Notes
- **Private Datasets (100 GiB free / 1 TiB Pro):** Ideal default when you want both your encrypted data and repository activity hidden.
- **Public Datasets (up to ~7 TB / 6.9 TiB free):** Need terabytes of free cloud space? You can configure a vault as a **Public Dataset** on Hugging Face. Even if someone discovers the repository URL, **every file payload (`blobs/<uuid>.enc`) and the entire file/folder index (`vault.enc`) remain encrypted client-side with `AES-256-GCM`**. As long as you protect the vault with a **strong, unique master password** (such as the built-in 64-character generator), anyone inspecting the public repo can only see opaque UUID filenames, ciphertext byte sizes, timestamps, and minimal generic Git commits — never your files, filenames, or directory structure.
- **No password recovery exists:** Because CloudFace never stores or transmits your master password, losing it means your encrypted vault cannot be decrypted. Always store your master password safely in a password manager.
- **Always use HTTPS in production** (`http://localhost:3000` for local development, as required by the Web Crypto API).

---

## Quick Start

### Try It Live
Skip local setup and connect directly to your own Hugging Face account at **[https://cloudface.fvitu.qzz.io/](https://cloudface.fvitu.qzz.io/)** — your master password and encryption keys stay strictly inside your browser.

### Prerequisites for Self-Hosting
- **Node.js 22.x** and `npm`
- A **Hugging Face account** and an access token with **Write** permissions (`https://huggingface.co/settings/tokens`)
- A modern browser with Web Crypto support (`http://localhost:3000` locally or **HTTPS** in production)

### Option 1 — Run Locally

```bash
# 1. Clone the repository
git clone https://github.com/Fvitu/CloudFace.git
cd CloudFace

# 2. Install dependencies
npm ci

# 3. (Optional) Configure a persistent session secret for local restarts
echo "CLOUDFACE_SESSION_SECRET=$(openssl rand -hex 32)" > .env.local

# 4. Start the development server
npm run dev
```

Open **[http://localhost:3000](http://localhost:3000)**, paste your Hugging Face token, pick or create a Dataset repository, and initialize or unlock your encrypted vault.

### Option 2 — Run with Docker

CloudFace ships with a multi-stage standalone `Dockerfile` on Node.js 22 with a built-in container health check:

```bash
docker build -t cloudface .
docker run --rm -p 3000:3000 \
  -e CLOUDFACE_SESSION_SECRET="$(openssl rand -hex 32)" \
  -v cloudface-tmp:/app/tmp \
  cloudface
```

> **Production tip:** Always provide a stable `CLOUDFACE_SESSION_SECRET` (at least 32 random bytes) across restarts and serve behind HTTPS so `__Host-` `Secure` session cookies and Web Crypto API work properly.

---

## Configuration

| Variable | Description | Default |
| :--- | :--- | :--- |
| `CLOUDFACE_SESSION_SECRET` | Secret used to seal the Hugging Face `HttpOnly` session cookie with `AES-256-GCM`. **Required in production** (32+ random bytes). | Local generated `.cloudface.session.key` in dev |
| `CLOUDFACE_SESSION_SECRET_PREVIOUS` | Optional previous secret accepted during zero-downtime key rotation. | Unset |
| `CLOUDFACE_TMP_DIR` | Writable temporary directory used when streaming encrypted upload parts. | `<project-root>/tmp` (`/app/tmp` in Docker) |
| `HF_OAUTH_CLIENT_ID` | Hugging Face OAuth 2.0 App Client ID (enables **"Continue with Hugging Face"**). | Unset (manual token only) |
| `HF_OAUTH_CLIENT_SECRET` | Hugging Face OAuth 2.0 App Client Secret. | Unset (manual token only) |
| `HF_OAUTH_REDIRECT_URI` | Optional explicit OAuth callback URL override (useful behind reverse proxies). | `<origin>/api/hf/oauth/callback` |

### Setting up Hugging Face OAuth 2.0 (Optional)
1. Create an OAuth App from [`https://huggingface.co/settings/connected-applications`](https://huggingface.co/settings/connected-applications) (**Create App**):
   - **Application Name**: e.g. `CloudFace`
   - **Public app**: Leave **unchecked** (CloudFace exchanges the authorization code server-side using `HF_OAUTH_CLIENT_SECRET`).
   - **Homepage URL**: `http://localhost:3000` (local) or `https://<your-domain>` (production)
   - **Redirect URLs**:
     - Local development: `http://localhost:3000/api/hf/oauth/callback`
     - Production: `https://<your-domain>/api/hf/oauth/callback`
   - **Default Scopes**: `openid`, `profile`, `read-repos`, `write-repos`, `manage-repos`
2. Set `HF_OAUTH_CLIENT_ID` and `HF_OAUTH_CLIENT_SECRET` in `.env.local` (or your hosting environment). Users can always fall back to a manual/fine-grained `hf_...` token if OAuth is not configured.

> Your Hugging Face token is **not** set via environment variables — each user signs in directly from the browser UI, and the server keeps it sealed only in their encrypted session cookie.

---

## Tech Stack & Project Structure

- **Framework**: Next.js `16.4.6` (App Router, Turbopack, `cacheComponents`, `partialPrefetching`)
- **Frontend**: React `19.3`, TypeScript `5`, Tailwind CSS `4.3`, Motion (`motion/react`), Lucide Icons, Sonner
- **Security & Parsing**: Web Crypto API (Workers), Zod v4, DOMPurify, `pdfjs-dist`, `docx-preview`, JSZip
- **Storage SDK**: `@huggingface/hub` + direct S3 LFS presigned transfers
- **Testing**: Vitest (`vitest.config.ts`)

```text
src/
├── app/
│   ├── api/hf/            # Stateless authenticated HF & S3 LFS proxy endpoints
│   ├── preview/           # Isolated preview tab route
│   └── [[...slug]]/       # App Router entry point
├── components/            # Vault setup, cloud explorer, custom media & office viewers, settings
└── lib/
    ├── crypto/            # Web Crypto engine (PBKDF2, CF01/CF02/CF03, CFM2) & Web Workers
    ├── i18n/              # English & Spanish localization dictionaries
    ├── server/            # Sealed session cookies, CSRF guards, HF client, rate/concurrency control
    └── vault/             # Zod schemas, multipart upload, streaming download, safe parsers & state
```

---

## Development & Verification

```bash
npm test       # Run Vitest unit test suite
npm run lint   # Run ESLint & React 19 checks
npm run build  # Strict TypeScript & Next.js production build
```

---

## Security & Contributing

- Found a security issue? Please review [`SECURITY.md`](SECURITY.md) for private reporting guidelines.
- Contributions and bug reports are welcome! Please open an issue before submitting large architectural changes, and ensure `npm test && npm run lint && npm run build` passes locally before opening a pull request.

---

## License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for full details.
