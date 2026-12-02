<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

---

# CloudFace — Guía de Contexto y Especificaciones para Agentes

## 1. Visión del Producto y Principios Innegociables

**CloudFace** es una nube personal de almacenamiento de archivos con **cifrado de extremo a extremo (Zero-Knowledge E2EE)** que utiliza un repositorio **Dataset privado de Hugging Face** del propio usuario como backend de almacenamiento, sin bases de datos externas (ni MySQL, ni Redis).

Reglas críticas de arquitectura y seguridad que **siempre** deben respetarse:
1. **Zero-Knowledge estricto**: La contraseña maestra del usuario y la clave derivada (`CryptoKey`) **nunca** deben enviarse al servidor de Next.js ni guardarse en cookies, `localStorage` o `sessionStorage`. Viven únicamente en memoria del navegador mientras la bóveda está desbloqueada.
2. **Todo cifrado ocurre en el navegador**: Tanto el índice de archivos/carpetas (`vault.enc`) como cada archivo binario (`blobs/<uuid>.enc`) se cifran y descifran exclusivamente en el cliente usando Web Crypto API antes de cruzar la red.
3. **El servidor de Next.js es solo un proxy autenticado**: Lee/escribe únicamente bytes ya cifrados y `vault.meta.json` (salt + parámetros KDF) en Hugging Face usando `@huggingface/hub`.
4. **Privacidad de tokens**: El token de Hugging Face (`hf_...`) se almacena sellado con `AES-256-GCM` en una cookie `HttpOnly` (`cloudface_hf_session`) y nunca se expone al JavaScript del cliente ni en logs/respuestas.

---

## 2. Stack Tecnológico

- **Framework**: Next.js `16.4.6` (App Router, Turbopack, `cacheComponents: true`, `partialPrefetching: true`)
- **UI**: React `19.3`, TypeScript `5`, Tailwind CSS `4.3`
- **Animaciones e Íconos**: `motion` (`motion/react`), `lucide-react`
- **Validación**: `zod` v4
- **Almacenamiento remoto**: `@huggingface/hub`
- **Testing**: `vitest` (`vitest.config.ts`)

### Notas importantes de Next.js 16 en este proyecto
- `next.config.ts` tiene `cacheComponents: true`. **No** exportar `export const runtime = "nodejs"` en Route Handlers (`route.ts`), ya que es incompatible con `cacheComponents` y rompe `next build` (Node.js ya es el runtime por defecto).
- `allowedDevOrigins` en `next.config.ts` incluye `192.168.1.24`, `localhost` y `127.0.0.1` para desarrollo local. Sin embargo, **Web Crypto API (`crypto.subtle`) requiere contexto seguro (`http://localhost:3000` o `HTTPS`)** en los navegadores.

---

## 3. Arquitectura Criptográfica (`src/lib/crypto/e2ee.ts`)

- **KDF**: `PBKDF2-SHA256` con `600,000` iteraciones y salt aleatorio de `16 bytes`. Produce una `CryptoKey` de `256 bits` para `AES-GCM` con `extractable: false`.
- **Formato de archivos en repo (`blobs/<blobId>.enc`)**:
  - Cifrado por bloques de **8 MiB** (`CHUNK_SIZE_BYTES = 8 * 1024 * 1024`).
  - Cabecera: `4 bytes` mágicos `"CF01"` + `4 bytes` (`uint32 BE`) con cantidad de bloques (`>= 1`, incluso archivos de 0 bytes cifran 1 bloque vacío para garantizar verificación de tag GCM).
  - Cada bloque: `[12B IV aleatorio] + [4B longitud uint32 BE] + [Ciphertext + 16B Auth Tag]`.
  - Cada bloque usa `additionalData` (AAD) = `"${blobId}:${chunkIndex}"` para impedir reordenamiento o sustitución de bloques.
- **Índice cifrado (`vault.enc`)**:
  - JSON validado por `VaultManifestSchema` (incluye `canary: "CLOUDFACE_E2EE_V1"`, `folders`, `files`, `updatedAt`), cifrado con `AES-256-GCM` y AAD `"CLOUDFACE_MANIFEST_V1"`.
  - Si la contraseña maestra es incorrecta al desbloquear, el tag GCM falla (`OperationError`) sin necesidad de almacenar hashes de contraseña.

---

## 4. Estructura del Proyecto

```text
src/
├── app/
│   ├── globals.css                     # Tokens de diseño oscuro (Obsidian & Sapphire) y curvas de animación
│   ├── layout.tsx                      # Fuentes Inter + JetBrains Mono, metadata y tema oscuro
│   ├── page.tsx                        # Punto de entrada que renderiza CloudFaceApp
│   └── api/hf/
│       ├── connect/route.ts            # POST: valida token HF (whoAmI), crea Dataset privado si no existe y sella cookie
│       ├── session/route.ts            # GET: devuelve { connected, username, repoId } sin exponer el token
│       ├── disconnect/route.ts         # POST: limpia cookie de sesión
│       ├── vault/route.ts              # GET/PUT: descarga o sube vault.meta.json y vault.enc
│       ├── blob/route.ts               # POST: sube blobs/<blobId>.enc (validando UUID v4)
│       ├── blob/[blobId]/route.ts      # GET/DELETE: descarga en streaming o elimina un blob cifrado
│       └── blobs/delete/route.ts       # POST: borrado por lotes de blobs cifrados al vaciar papelera
├── components/
│   ├── CloudFaceApp.tsx                # Orquestador de estado: booting -> locked -> unlocked
│   ├── VaultSetupScreen.tsx            # Paso 1 (Token HF + Repo) y Paso 2 (Crear/Desbloquear bóveda E2EE)
│   ├── CloudDashboard.tsx              # Explorador principal: sidebar, breadcrumbs, grid/lista, drag&drop, cola de subida
│   ├── FilePreviewModal.tsx            # Descifrado en memoria para imágenes, video, audio, PDF y editor de texto/código
│   ├── FileIcon.tsx                    # Íconos Lucide categorizados por extensión/MIME
│   └── ToastProvider.tsx               # Sistema de notificaciones toast con Motion
└── lib/
    ├── crypto/
    │   ├── e2ee.ts                     # Motor Web Crypto (PBKDF2 + AES-256-GCM + chunking CF01)
    │   └── e2ee.test.ts                # Pruebas unitarias de cifrado, descifrado, AAD y chunking
    ├── server/
    │   ├── session.ts                  # Sellado AES-256-GCM de la cookie HttpOnly (usa .cloudface.session.key)
    │   ├── session.test.ts             # Pruebas de sellado y detección de manipulación de sesión
    │   └── hf-client.ts                # Wrapper tipado sobre @huggingface/hub
    └── vault/
        ├── types.ts                    # Esquemas Zod (VaultMeta, VaultFolder, VaultFile, VaultManifest) y regex
        └── formatters.ts               # Formateo de bytes/fechas, categorías de archivo, colores de carpeta, fortaleza de clave
```

---

## 5. Convenciones de Diseño y UX

- **Idioma de la interfaz**: Español.
- **Paleta (Modo Oscuro Obligatorio)**:
  - Canvas `#090B10`, Superficie `#10131C`, Tarjetas `#151926`, Hover `#1C2233`, Bordes `#23293B`.
  - Acentos: Zafiro `#3B82F6`, Ámbar `#F59E0B`, Esmeralda `#10B981`, Peligro `#EF4444`.
- **Íconos y Animaciones**: Usar siempre `lucide-react` (no emojis como íconos). Animar únicamente `transform` y `opacity` con `motion/react` y transiciones rápidas (`< 300ms`, `cubic-bezier(0.23, 1, 0.32, 1)`), respetando `prefers-reduced-motion`.

---

## 6. Comandos de Desarrollo y Verificación

```bash
npm run dev     # Servidor de desarrollo (abrir en http://localhost:3000)
npm test        # Ejecuta pruebas unitarias con Vitest
npm run lint    # Verifica reglas de ESLint y React 19
npm run build   # Compilación de producción y typecheck estricto
```

Antes de dar por finalizada cualquier modificación, ejecutar `npm test && npm run lint && npm run build`.

---

## 7. Convenciones de Git y Commits

- **Commits obligatorios**: Cada agente que realice un cambio significativo debe crear un commit en Git al finalizar y verificar que las pruebas, el linter y el build pasen.
- **Idioma y formato**: Escribir los mensajes de commit en **inglés**, siguiendo las prácticas estándar de GitHub (Conventional Commits, p. ej. `feat: ...`, `fix: ...`, `refactor: ...`, `style: ...`).
- **Concisión**: Mantener los mensajes breves y directos, indicando únicamente qué se implementó, modificó o mejoró.
