# CloudFace

CloudFace is a personal project for storing and organizing files with client-side encryption. It uses Hugging Face Datasets as the storage backend, so each user keeps vault data in their own Hugging Face account. Files and the vault index are encrypted in the browser before upload; the master password and derived key remain on the client.

## Features

- Connects to a Hugging Face account with an access token and stores vault data in the user's own Dataset repositories.
- Creates, switches between, renames, and manages the visibility of multiple vault datasets.
- Encrypts files in the browser, then uploads ciphertext through the CloudFace server to Hugging Face.
- Encrypts the file and folder index, including names and organization, before syncing it.
- Provides folders, search, sorting, grid/list/preview views, favorites, recent files, trash, drag-and-drop, multi-select, and file operations.
- Shows upload progress and supports cancelling an active upload.
- Previews common images, audio, video, PDF, text/code, DOCX, ODT, RTF, spreadsheets, PPTX presentations, and ZIP/JAR/EPUB archives. Text and code files can be edited and saved back to the vault.
- Displays Hugging Face storage and API/commit usage, and includes configurable explorer, cache, notification, and session settings.

## Security Model

CloudFace is designed around client-side encryption. This is the intended data flow:

1. The browser derives a non-exportable AES-256-GCM key from the master password using PBKDF2-SHA256. New vaults use 600,000 iterations and a random salt.
2. The browser encrypts each file in 8 MiB chunks using the CF02 format. Authenticated additional data binds chunks to their blob ID, position, total chunk count, and final-chunk state. Legacy CF01 blobs remain readable.
3. The browser encrypts the manifest. Current manifest writes bind the encrypted payload to the repository ID and a sequence number; older manifest data remains supported.
4. The Next.js server proxies encrypted data to and from Hugging Face. It does not receive the master password or browser-derived key. The Hugging Face token is sealed in an HttpOnly, AES-GCM-protected session cookie.

Keep these limitations in mind:

- **There is no password recovery.** If the master password is lost, the encrypted vault cannot be recovered. Back up the password securely before relying on a vault.
- Hugging Face can still observe repository identity and visibility, ciphertext sizes and transfer times, and Git commit activity. Commit-message detail is configurable; the default is minimal.
- A public Dataset makes its ciphertext and repository history publicly accessible. Use a private Dataset unless public distribution is intentional, and use a strong, unique master password.
- Client-side encryption does not protect against a compromised browser or device, a malicious/compromised CloudFace deployment, or someone who obtains the unlocked device.
- The session cookie encryption key must remain stable across production restarts. Configure `CLOUDFACE_SESSION_SECRET` in production rather than relying on a generated local key.

## Requirements

- Node.js 22.x and npm.
- A Hugging Face account and an access token with permission to create/manage the target Dataset and write its contents.
- A modern browser with Web Crypto support. Web Crypto requires a secure context: use `localhost` for local development and HTTPS for deployed instances.

## Local Development

```bash
# From the repository root
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Connect a Hugging Face token in the app, choose or create a Dataset, then create a vault or unlock an existing one with its master password.

For repeatable local sessions, create `.env.local` in the project root and set a stable random secret. `.env*` files are ignored by Git.

```dotenv
CLOUDFACE_SESSION_SECRET=<random-secret-at-least-32-bytes>
```

For example, generate a value with `openssl rand -hex 32`. Do not commit the generated secret.

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `CLOUDFACE_SESSION_SECRET` | Stable secret used to seal the Hugging Face session cookie. Set this in production; use a random value of at least 32 bytes. | A local key file is generated when possible. |
| `CLOUDFACE_SESSION_SECRET_PREVIOUS` | Optional previous secret accepted while rotating the session secret. | Not set |
| `CLOUDFACE_TMP_DIR` | Writable directory for temporary encrypted upload files. | `<project-root>/tmp`; `/app/tmp` in the Docker image |

The Hugging Face access token is entered in the application, not configured as a server environment variable. The server stores it only in the sealed HttpOnly session cookie.

## Development Checks

```bash
npm test       # Vitest unit tests
npm run lint   # ESLint
npm run build  # Production build and Next.js checks
```

The GitHub Actions workflow also runs `npm audit --audit-level=high`, builds and publishes the Docker image, and triggers the configured Coolify deployment when changes are pushed to `main`.

## Docker

The multi-stage `Dockerfile` builds a standalone production image on Node.js 22. Supply the same session secret across restarts and ensure the temporary upload directory is writable.

```bash
docker build -t cloudface .
docker run --rm -p 3000:3000 \
  -e CLOUDFACE_SESSION_SECRET="$CLOUDFACE_SESSION_SECRET" \
  -v cloudface-tmp:/app/tmp \
  cloudface
```

Set `CLOUDFACE_SESSION_SECRET` in the host or container platform's secret manager before running this command. Serve deployed instances over HTTPS. The image exposes port `3000` and includes a container health check.

## Project Structure

```text
src/
  app/                 Next.js application pages and Hugging Face API routes
  components/          Vault setup, explorer, settings, and file preview UI
  lib/crypto/           Browser encryption, workers, and manifest handling
  lib/server/           Hugging Face client, sealed sessions, and upload helpers
  lib/vault/            Vault schemas, operations, settings, and preview parsers
public/                 Static assets and preview service worker
docs/                   Project audit and supporting documentation
```