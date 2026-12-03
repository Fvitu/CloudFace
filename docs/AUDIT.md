# Auditoría Integral de Seguridad, Rendimiento, Infraestructura y UX — CloudFace

**Fecha:** 2026-12-03  
**Alcance:** Revisión completa de código fuente (`src/`), `public/preview-sw.js`, `package.json`, `next.config.ts`, `Dockerfile`, `.github/workflows/deploy.yml` y artefactos de build `.next/` (sin modificaciones al código).  
**Restricción de diseño verificada:** Todas las propuestas conservan intacta la fidelidad visual tipo Office de las vistas previas y todas las capacidades actuales sin introducir bases de datos ni servicios externos.

---

## 1. Resumen Ejecutivo

CloudFace implementa correctamente las bases del modelo **Zero-Knowledge**: la contraseña maestra nunca viaja al servidor, la `CryptoKey` se deriva en el navegador con `PBKDF2-SHA256` (600.000 iteraciones) como clave AES-256-GCM no exportable (`extractable: false`), los bloques usan IV aleatorio de 96 bits con `additionalData` por índice y el token de Hugging Face se sella con AES-256-GCM en una cookie `HttpOnly`.

Sin embargo, la auditoría identificó **brechas críticas que anulan esas garantías en la práctica**:
1. **XSS en el mismo origen dentro de las vistas previas (Crítica):** `docx-preview` se ejecuta con `renderAltChunks: true` por defecto (inyectando `<iframe srcdoc>` sin `sandbox`), sin sanitizar su DOM ni bloquear enlaces `javascript:`, y el Service Worker `/__cloudface_preview/` junto con el fallback de `Blob` URL sirven archivos `.svg`/`.html` con MIME activo en el mismo origen. Cualquier archivo malicioso abierto permite robar datos descifrados en memoria o interceptar futuras operaciones con la `CryptoKey`.
2. **OOM en el servidor proxy bajo carga (Crítica):** `POST /api/hf/blob` llama a `await request.formData()`, buffereando todo el archivo cifrado en RAM de Node.js, y `@huggingface/hub` codifica en Base64 o arma xorbs en memoria. En la VM de **1 GB RAM compartida**, 2–3 subidas concurrentes provocan OOM kill.
3. **Ausencia de protección anti-truncado/rollback y fallas de hardening (Crítica/Alta):** El formato `CF01` no autentica `chunkCount` ni un flag de último bloque (permitiendo truncado silencioso), `vault.enc` usa un AAD constante sin versión ni `repoId`, no hay CSP ni protección CSRF en rutas multipart, `xlsx@0.18.5` tiene vulnerabilidades High conocidas (Prototype Pollution y ReDoS), y el bundle inicial de `/` carga **1,191.9 KiB** de JS (incluyendo visores, parsers y `DOMPurify` en la pantalla de bloqueo).

---

## 2. Tabla de Hallazgos

| ID | Eje | Severidad | Archivo:línea | Problema | Impacto | Solución propuesta | Esfuerzo | ¿Afecta funciones? |
|---|---|---|---|---|---|---|---|---|
| **SEC-01** | Seguridad (Previews) | **Crítica** | `src/components/DocumentViewer.tsx:74-88`, `src/components/OfficeFirstPageThumbnail.tsx:89-103`, `node_modules/docx-preview/dist/docx-preview.mjs:3594-3602,3982` | `docx-preview` renderiza `w:altChunk` en `<iframe srcdoc>` sin `sandbox`, permite `<a href="javascript:...">` y su salida no se sanitiza ni aísla. | XSS 0-click en el mismo origen al abrir un `.docx` malicioso; acceso total a DOM, datos descifrados y sesión. | Pasar `renderAltChunks: false`, sanitizar HTML/CSS con DOMPurify estricto, bloquear esquemas no `https?://` y renderizar en `<iframe sandbox="">` con CSP propia. | M | No |
| **SEC-02** | Seguridad (Previews) | **Crítica** | `public/preview-sw.js:119-128`, `src/components/FilePreviewModal.tsx:166-202`, `src/lib/vault/preview-cache.ts:23` | El SW sirve `/__cloudface_preview/` con `entry.mime` (`image/svg+xml`, `text/html`) inline en el mismo origen y sin CSP; el fallback `window.open(blobUrl)` abre SVG/HTML en el mismo origen. | Stored XSS al abrir `.svg` o `.html` en pestaña nueva; además el SW retiene bytes en claro 15 min tras bloquear la bóveda. | Forzar `Content-Type` seguro o `sandbox` CSP en el SW; para abrir en pestaña nueva, renderizar siempre vía `/preview` con visor React/iframe sandbox; purgar el SW al bloquear/salir. | M | No |
| **SEC-03** | Seguridad (Cripto) | **Crítica** | `src/lib/crypto/e2ee.ts:174-300` | `CF01` guarda `chunkCount` en claro sin autenticarlo ni incluir `chunkCount` / `isLast` en el AAD (`${blobId}:${i}`). | Un atacante con acceso al repo puede truncar un archivo `CF01` eliminando bloques finales y bajando `chunkCount` sin que `AES-GCM` falle. | Crear formato `CF02`: incluir `chunkCount` y `isLast` (o hash de cabecera) en el AAD de cada bloque; mantener lector `CF01` con advertencia/migración. | M | No |
| **SEC-04** | Seguridad (Previews) | **Alta** | `src/lib/vault/print.ts:127-189`, `src/components/DocumentViewer.tsx:104-123` | `printHtmlDocument` inyecta HTML en `<iframe srcdoc>` sin `sandbox` ni CSP; `DocumentViewer` le pasa `styleHost.innerHTML` + `bodyHost.innerHTML` crudos. | XSS al pulsar "Imprimir" sobre un `.docx` malicioso (o si falla la sanitización previa). | Sanitizar siempre dentro de `printHtmlDocument` con DOMPurify + `<meta CSP>`, usar `sandbox="allow-modals allow-same-origin"` (sin `allow-scripts`). | S | No |
| **SEC-05** | Seguridad (Previews) | **Alta** | `src/lib/vault/odt-parser.ts:250-279,386`, `src/lib/vault/rtf-parser.ts:79-95`, `src/lib/vault/xlsx-parser.ts:924-925`, `src/lib/vault/pptx-parser.ts:711-712,740-766`, `src/components/PresentationViewer.tsx:337,781,845`, `src/components/SpreadsheetViewer.tsx:62-73,464` | Sanitizador fail-open en `odt-parser`/`rtf-parser` si falla carga de DOMPurify; `ADD_ATTR: ["style"]` permite CSS injection; `data:image/svg+xml` sin sanitizar; `fontFamily` y `pathData` sin validar; `.repeat(c)` sin cota. | CSS injection / UI redressing, SVG malicioso, DoS instantáneo por memoria (`text:c="100000000"`). | Centralizar `sanitizeHtml` fail-closed (nunca devolver HTML crudo si falla), restringir propiedades CSS permitidas, sanitizar SVG y aislar ODT/RTF/DOCX en `<iframe sandbox="">`. | M | No |
| **SEC-06** | Seguridad (Previews) | **Alta** | `src/lib/vault/document-preview.ts:94-138`, `src/lib/vault/odt-parser.ts:285`, `src/lib/vault/xlsx-parser.ts:442,1001`, `src/lib/vault/pptx-parser.ts:1409,1590` | Ausencia total de límites contra bombas ZIP (tamaño descomprimido, cantidad de entradas, ratio de compresión), XML gigantes y recursión infinita de grupos `<p:grpSp>`. | Crash de pestaña / OOM en el navegador al previsualizar un ZIP/OOXML malicioso de pocos KB. | Implementar lector ZIP seguro con límites estrictos (máx. entradas, ratio, bytes descomprimidos por entrada y total, tamaño máximo de XML, profundidad de recursión y timeout). | M | No |
| **SEC-07** | Seguridad (Dependencias) | **Alta** | `package.json:24` (`xlsx@^0.18.5`) | `npm audit` reporta 1 vulnerabilidad **High**: Prototype Pollution (`GHSA-4r6h-8v6p-xvw6`) y ReDoS (`GHSA-5pgg-2g8v-p4x9`) en SheetJS `0.18.5`. | Congelamiento de UI (ReDoS) o contaminación de prototipo al abrir hojas maliciosas. | Reemplazar `xlsx` por parser OOXML propio (extendiendo `xlsx-parser.ts` + soporte `xls`/`xlsb`/`ods` vía librería mantenida o tarball oficial verificado) y mover parseo a Web Worker. | L | No |
| **SEC-08** | Seguridad (Cripto) | **Alta** | `src/lib/crypto/e2ee.ts:19,77-109,484-520`, `src/components/VaultSetupScreen.tsx:422-425`, `src/components/CloudDashboard.tsx:1052,1203` | `deriveMasterKey` no exige mínimo de iteraciones ni longitud de salt; `VaultSetupScreen`/`CloudDashboard` no validan `VaultMetaSchema` en cliente; `MANIFEST_AAD` no incluye `repoId` ni versión/secuencia (rollback). | Degradación de KDF (si se altera `vault.meta.json`), intercambio de `vault.enc` entre repositorios del mismo usuario y rollback silencioso de índice. | Validar `VaultMetaSchema` en cliente (mín. 600.000 iteraciones para V1, salt ≥ 16B), incluir `repoId` + contador de secuencia en AAD (`vault.enc` v2) con pin local opcional. | M | No |
| **SEC-09** | Seguridad (Headers/CSP) | **Alta** | `next.config.ts:1-19`, `src/app/layout.tsx` | No existen headers de seguridad (`Content-Security-Policy`, `HSTS`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `frame-ancestors`, `COOP`). | Cualquier fuga CSS/HTML o recurso externo en documentos no tiene barrera CSP en el navegador; riesgo de clickjacking y MIME sniffing. | Configurar headers de seguridad globales en `next.config.ts` (y CSP estricta sin `unsafe-eval` ni dominios externos; evaluar SRI experimental o `proxy.ts` con nonces). | M | No |
| **SEC-10** | Seguridad (Servidor/CSRF) | **Alta** | `src/lib/server/session.ts:7,52,62-105`, `src/app/api/hf/blob/route.ts:14`, `src/app/api/hf/vault/route.ts:143` | Cookie sin prefijo `__Host-`, `sameSite: "lax"`, `unsealSession` nunca verifica expiración de `iat`, sin AAD ni rotación de clave, fallback a clave efímera en disco read-only, sin verificación `Origin`/`Sec-Fetch-Site` en rutas mutantes. | Riesgo de CSRF en endpoints `multipart/form-data`, sesiones comprometidas válidas indefinidamente y pérdida de sesiones al reiniciar contenedor sin `CLOUDFACE_SESSION_SECRET`. | Usar `__Host-cloudface_hf_session` (en HTTPS), `sameSite: "strict"`, validar `iat` ≤ 30d, añadir AAD y `CLOUDFACE_SESSION_SECRET_PREVIOUS`, exigir `CLOUDFACE_SESSION_SECRET` en prod y validar `Origin`/`Sec-Fetch-Site`. | S | No |
| **SEC-11** | Seguridad (Zero-Knowledge) | **Alta** | `src/components/CloudFaceApp.tsx:31-160`, `src/components/FilePreviewModal.tsx:97-106`, `public/preview-sw.js:11-58` | No hay bloqueo automático por inactividad; al bloquear/salir no se purga `preview-sw.js`, y en `CloudFaceApp` múltiples bóvedas desbloqueadas quedan en `unlockedVaultsRef` en RAM indefinidamente. | Exposición prolongada de claves y archivos descifrados en sesiones desatendidas o pestañas previas. | Añadir temporizador configurable de bloqueo por inactividad, mensaje `PURGE_PREVIEWS` al SW al bloquear/salir, cerrar/limpiar estado de modales y ofrecer `.fill(0)` en buffers temporales. | M | No |
| **SEC-12** | Seguridad (Privacidad) | **Media** | `src/lib/vault/settings.ts:20,155-167`, `src/components/CloudDashboard.tsx:1523,1612,1968,2311` | Modo de commits por defecto `"descriptive"` revela acciones y conteos; línea 2311 hardcodea `"CloudFace: move items"` ignorando ajustes; modo `"custom"` sigue filtrando etiquetas descriptivas en blobs. | Filtración de metadatos de actividad (subidas, borrados, cantidad de archivos) en el historial Git de HF (crítico en repos públicos). | Cambiar el default a `"minimal"` (mensajes genéricos), respetar `settings` en línea 2311, evitar `blobId`/conteos en commits por defecto y evaluar padding de tamaño en `CF02`. | S | No |
| **SEC-13** | Seguridad (Previews) | **Media** | `src/components/PdfViewer.tsx:360`, `src/components/FilePreviewThumbnailCard.tsx:54` | `pdfjs.getDocument({ data: bytesCopy })` no fija explícitamente `enableScripting: false` ni `maxImageSize` para limitar decodificación de imágenes gigantes; no hay CSP contra recursos externos si se usara texto/anotaciones. | Consumo desmedido de RAM por imágenes PDF de decenas de megapíxeles. | Pasar `enableScripting: false` explícito y `maxImageSize: 16 * 1024 * 1024` (o configurable) en `getDocument`; mantener renderizado canvas-only sin `annotationLayer` interactivo. | S | No |
| **SEC-14** | Seguridad (Servidor) | **Media** | `src/app/api/hf/connect/route.ts`, `src/app/api/hf/blob/route.ts`, `src/app/api/hf/datasets/route.ts` | Sin rate limiting en el servidor Next.js sobre endpoints costosos (`/connect`, `/blob`, `/storage`, `/datasets`). | Abuso de CPU/RAM/sockets en la VM de 1 GB mediante ráfagas de requests no autenticadas o autenticadas. | Implementar rate limiter en memoria con `Map` acotada (LRU/TTL fijo sin crecimiento ilimitado) por IP / sesión. | S | No |
| **INF-01** | Infra / Servidor | **Crítica** | `src/app/api/hf/blob/route.ts:14,37`, `src/lib/server/hf-client.ts:116-128`, `node_modules/@huggingface/hub/dist/chunk-5LWYSZEJ.mjs:4039,5092` | `await request.formData()` bufferea todo el blob en RAM; `@huggingface/hub` convierte archivos <10 MB a Base64 JSON en RAM y usa Xet xorbs (~64 MB) en RAM. | Pico de **350–850+ MB** con 3 subidas simultáneas de 100 MB -> OOM kill en VM Azure de 1 GB compartida. | Enviar cuerpo binario streaming (`application/octet-stream`) con límites por chunk/request, volcar en streaming a `/tmp` + `fs.openAsBlob` (Node 22) borrando en `finally`, `useXet: false` o semáforo global (máx. 2 subidas / 4 descargas). | L | No |
| **INF-02** | Infra / Servidor | **Alta** | `src/lib/server/hf-client.ts:302-407`, `src/app/api/hf/vault/route.ts:95-124` | `getHfAccountStorage` y `listCloudFaceDatasets` lanzan `Promise.all` sin cota de concurrencia sobre *todos* los repos del usuario; `GET /api/hf/vault` sin `?part=` bufferea y convierte `vault.enc` a Base64. | Picos de memoria, timeouts y riesgo de 429 en cuentas con muchos datasets/modelos/spaces. | Concurrencia acotada (pool de 4–5) en `hf-client.ts` + eliminar/streamizar el fallback Base64 de `vault/route.ts`. | S | No |
| **INF-03** | Infra / Docker | **Alta** | `Dockerfile:20-33`, `.github/workflows/deploy.yml:13-43` | Falta `HEALTHCHECK`, `--max-old-space-size=384` puede exceder cuota compartida junto a buffers nativos/Undici; no hay gate de `test`/`lint`/`npm audit`/scan en CI ni tag por SHA para rollback; falta config de reverse proxy. | Contenedor sin auto-recuperación, riesgo de despliegue con vulnerabilidades o regresiones y falta de control de buffering/compresión en proxy. | Ajustar `--max-old-space-size=256`, definir `mem_limit: 420m`, añadir `HEALTHCHECK`, ejecutar `lint`/`test`/`npm audit`/Trivy en GH Actions, etiquetar con SHA y configurar proxy sin buffering ni gzip en blobs. | S | No |
| **PERF-01** | Cliente (Bundle) | **Alta** | `src/components/CloudFaceApp.tsx:7-10`, `src/components/FilePreviewModal.tsx:35-41`, `src/components/PreviewTabClient.tsx:22-28`, `src/components/FilePreviewThumbnailCard.tsx:28`, `src/lib/vault/odt-parser.ts:266`, `src/lib/vault/rtf-parser.ts:82` | Carga estática de `CloudDashboard` (5,916 líneas), `SettingsModal` (2,045 líneas), todos los visores, todos los parsers y `require("dompurify")` síncrono en el bundle inicial (**1,191.9 KiB** en `/`). | Alto TTI y consumo de RAM/CPU en móviles al iniciar o en la pantalla bloqueada. | Aplicar `next/dynamic(..., { ssr: false })` en `CloudDashboard`, modales y los 6 visores + `OfficeFirstPageThumbnail`; usar `await import("dompurify")`. Reduce el JS inicial en ~50%. | M | No |
| **PERF-02** | Cliente (CPU/RAM) | **Alta** | `src/lib/crypto/e2ee.ts:174-300`, `src/components/CloudDashboard.tsx:1488-1520`, `src/lib/vault/preview-cache.ts:38-39,214`, `src/components/PdfViewer.tsx:357-358`, `src/components/DocumentViewer.tsx:69-72` | Cifrado/descifrado de archivos y parseo (`xlsx`, `pptx`, `jszip`) corren en el hilo principal; `encryptFileChunked`/`decryptFileChunked` concatenan todo el archivo en un `Uint8Array` gigante y luego lo copian 1–2 veces más. | Congelamiento de UI durante cifrado/parseo y OOM del navegador con archivos de varios cientos de MB o GB. | Mover `encryptFileChunked`, `decryptFileChunked` y parseo pesado (`xlsx`, `jszip`) a Web Workers con `Transferable`; evitar copias redundantes (`Blob` de partes o streaming de chunks en `CF02`). | L | No |
| **PERF-03** | Cliente (DOM/RAM) | **Alta** | `src/components/SpreadsheetViewer.tsx:373-530`, `src/components/PresentationViewer.tsx:1147-1164`, `src/components/CloudDashboard.tsx:3529-4120`, `src/components/ArchiveViewer.tsx:165-201` | Sin virtualización: `SpreadsheetViewer` monta hasta 50,000 `<td>`; `PresentationViewer` monta todas las slides simultáneamente; `CloudDashboard` monta todos los ítems con `motion layout="position"`. | Caída severa de FPS, jank al hacer scroll y alto consumo de memoria en archivos/carpetas grandes. | Virtualización 2D en `SpreadsheetViewer` (preservando merges y paneles congelados), renderizado por visibilidad en `PresentationViewer` y virtualización de lista/grilla en `CloudDashboard`/`ArchiveViewer`. | L | No |
| **PERF-04** | Cliente (Red/RAM) | **Media** | `src/components/FilePreviewThumbnailCard.tsx:194-199`, `src/lib/vault/preview-cache.ts:134-158` | En vista "Vista previa", `shouldPreload` descarga y descifra videos completos (`category === "video"`); `DecryptedPreviewCache.clear()` no aborta `fetch` en curso; `createBlobObjectUrl` duplica bytes en memoria. | Saturación de red y expulsión prematura de caché por un solo video pesado. | No precargar videos completos en tarjetas de miniatura (o limitar por tamaño ej. ≤ 15 MB, mostrando poster ligero), pasar `AbortController` interno en `previewCache` para abortar en `clear()`, y evitar copia innecesaria en `Blob` usando `Uint8Array<ArrayBuffer>`. | M | No |
| **PERF-05** | Cliente (Subida/Sync) | **Media** | `src/components/CloudDashboard.tsx:521-589,1447-1638,2147,1346` | Cola de subida secuencial sin cancelación ni reintentos; bug de progreso de cifrado (`progress: Math.min(1, Math.round(pct * 0.01))`); commits de `vault.enc` sin batching; `dragMoveState`/`marqueeBox` re-renderizan todo `CloudDashboard`. | Subidas lentas/frágiles, agotamiento del límite HF de 128 commits/h en operaciones rápidas y jank al arrastrar/seleccionar. | Concurrencia acotada (2–3), backoff exponencial, `AbortController` por tarea, arreglo de cálculo de progreso (0–25% cifrado, 25–98% subida), coalesce/debounce en `persistManifest` y aislar estado de drag/marquee. | M | No |
| **UX-01** | UX (Seguridad) | **Alta** | `src/components/VaultSetupScreen.tsx:764-915`, `src/components/CloudDashboard.tsx:4740-4980` | Al crear bóveda o nuevo Dataset E2EE no existe advertencia de que perder la contraseña maestra implica pérdida irrecuperable de todos los archivos. | Pérdida permanente de datos del usuario sin aviso previo (especialmente al usar "Generar (64)"). | Mostrar alerta explícita no descartable con checkbox de confirmación ("Entiendo que no existe recuperación de contraseña") antes de inicializar bóveda nueva. | S | No |
| **UX-02** | UX (Accesibilidad) | **Alta** | `src/components/CloudDashboard.tsx:2914-2938,3618-3648,3792,4250-4679`, `src/components/FilePreviewModal.tsx:708-735`, `src/components/FilePreviewThumbnailCard.tsx:421-442` | `<span role="button">` anidado dentro de `<button>`; acciones de tarjeta ocultas sin hover en táctil; modales sin trampa de foco ni restauración de foco y varios sin `role="dialog"`/`aria-modal`; contraste `#64748B` < 4.5:1. | Navegación por teclado y lectores de pantalla rota en modales/sidebar; acciones inaccesibles en pantallas táctiles. | Separar botones hermanos en sidebar, hacer visibles acciones en móvil/touch (o menú `...`), implementar `FocusTrap` + `role="dialog"` en todos los modales y subir contraste de texto muted a `#94A3B8`/`#7C8CA3`. | M | No |
| **UX-03** | UX (Flujos/Previews) | **Media** | `src/components/FilePreviewModal.tsx:133`, `src/components/CloudDashboard.tsx:1640-1672,4167-4245` | Sin umbral máximo de preview (intenta descifrar en RAM archivos enormes en vez de ofrecer descarga directa), sin botón de cancelar descarga/preview/subida, ni reintento en cola de subida. | Espera indefinida o crash al abrir archivos pesados; imposibilidad de abortar o reintentar fallos. | Agregar límite configurable de preview (ej. 100 MB para docs/PDF/archivos, con botón "Previsualizar igual" o "Descargar"), botón Cancelar con `AbortController` y botón Reintentar en subidas fallidas. | M | No |

---

## 3. Detalle de Hallazgos Críticos y Altos

### SEC-01 — XSS 0-click en `docx-preview` (`DocumentViewer.tsx` y `OfficeFirstPageThumbnail.tsx`)
**Evidencia:**
- `src/components/DocumentViewer.tsx:74-88`:
```ts
await renderAsync(arrayBuffer, bodyHost, styleHost, {
  inWrapper: true,
  ...
  experimental: true,
  useBase64URL: true,
  className: "cf-docx",
});
```
- `src/components/OfficeFirstPageThumbnail.tsx:89-103` usa `parseAsync`/`renderDocument` con opciones equivalentes.
- En `node_modules/docx-preview/dist/docx-preview.mjs:3982`, `defaultOptions.renderAltChunks` es `true`. En líneas 3594-3602:
```js
renderAltChunk(elem) {
    if (!this.options.renderAltChunks) return null;
    var result = this.h({ tagName: "iframe" });
    this.tasks.push(this.document.loadAltChunk(elem.id, this.currentPart).then(x => {
        result.srcdoc = x;
    }));
    return result;
}
```
- Además, `docx-preview.mjs:3541-3551` asigna `res.href = rel?.target ?? res.href` sin validar protocolo (`javascript:` permitido), y `DocumentViewer.tsx:104-123` toma `styleHost.innerHTML` y `bodyHost.innerHTML` directamente para impresión.

**Escenario de ataque:** Un atacante envía un `.docx` que contiene un `<w:altChunk r:id="rId99"/>` apuntando a `/word/evil.html` dentro del ZIP con `<script>/* accede a window.parent */</script>`. Al abrir la vista previa (o incluso en vista "Vista previa" de miniaturas), `docx-preview` inserta `<iframe srcdoc="...">` **sin atributo `sandbox`** en el mismo origen que CloudFace. El script ejecuta con privilegios completos de origen sobre la app.

**Corrección concreta:**
1. Pasar `renderAltChunks: false` en `DocumentViewer.tsx` y `OfficeFirstPageThumbnail.tsx`.
2. Renderizar `renderDocument` sobre un contenedor `DocumentFragment` / elemento desconectado del DOM principal, sanitizar `styleHost` (permitiendo solo reglas seguras y `data:font/...`/`data:application/...` o `blob:`, bloqueando `url(http...)` y `@import`) y sanitizar `bodyHost` con DOMPurify (`FORBID_TAGS: ["script", "iframe", "object", "embed", "foreignObject"]`, validar `href` a `https?://` + `rel="noopener noreferrer"`).
3. Montar el resultado en un `<iframe sandbox="" srcDoc={...}>` con `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:;">` para aislamiento total sin perder fidelidad visual.

---

### SEC-02 — Stored XSS via Service Worker `/__cloudface_preview/` y fallback `Blob` URL
**Evidencia:**
- `src/lib/vault/preview-cache.ts:23`: `if (ext === "svg") return "image/svg+xml";`
- `src/components/FilePreviewModal.tsx:170-174,184-201`:
```ts
if (ext === "svg") mime = "image/svg+xml";
...
const blob = new Blob([copy], { type: mime });
const url = URL.createObjectURL(blob);
window.open(url, "_blank", "noopener,noreferrer");
```
- `public/preview-sw.js:119-128`: devuelve `new Response(entry.blob, { headers: { "Content-Type": entry.mime, "Content-Disposition": buildContentDisposition(entry.fileName) } })` en `self.location.origin` sin CSP.

**Escenario de ataque:** Un usuario abre un archivo `.svg` o `.html` malicioso y pulsa "Abrir en una pestaña nueva" (`ExternalLink`). Si el Service Worker aún no controla la página (ej. primera visita o recarga forzada), `window.open(blobUrl)` abre un documento `blob:https://<app>/...` **same-origin** que ejecuta `<script>` dentro del SVG/HTML. Si el Service Worker sí está activo, navegar directamente a `/__cloudface_preview/<id>/payload.svg` ejecuta el `<script>` del SVG en el mismo origen del dominio. Además, aunque el usuario bloquee la bóveda, `public/preview-sw.js:8` retiene `entry.blob` en claro hasta 15 minutos.

**Corrección concreta:**
1. En `public/preview-sw.js`:
   - Nunca servir tipos activos ejecutables (`text/html`, `application/xhtml+xml`, `image/svg+xml`, `application/javascript`, `text/xml`) con `Content-Disposition: inline` sin CSP restrictiva; agregar siempre `Content-Security-Policy: default-src 'none'; sandbox; style-src 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:;` y para descargas/activos usar `text/plain; charset=utf-8` o `Content-Disposition: attachment` según corresponda.
   - Escuchar `{ type: "PURGE_PREVIEWS" }` para vaciar `previews.clear()` inmediatamente cuando el usuario bloquea o cierra sesión.
2. En `FilePreviewModal.tsx:184-201`: eliminar el fallback peligroso `window.open(blobUrl)` para cualquier `mime` distinto de `application/pdf`, `image/(png|jpeg|webp|gif|avif)` o `video/*`/`audio/*`. Para `.svg`, `.html` o texto, abrir siempre `/preview?...` (que los muestra en `<FluidImageViewer>`/`<textarea readOnly>`).

---

### SEC-03 — Truncado silencioso en formato `CF01` (`src/lib/crypto/e2ee.ts`)
**Evidencia:**
- `src/lib/crypto/e2ee.ts:196-218`:
```ts
const encryptedPayload = await encryptBytes(key, plainChunk, `${blobId}:${i}`);
...
output.set(MAGIC_BYTES, 0);
new DataView(output.buffer).setUint32(4, chunkCount, false);
```
- `src/lib/crypto/e2ee.ts:248-291`: lee `chunkCount` de los bytes 4..7 sin autenticar y valida cada bloque `i = 0 .. chunkCount - 1` con AAD `${blobId}:${i}`.

**Escenario de ataque:** Para un archivo de 24 MiB (`chunkCount = 3`), un atacante modifica los bytes 4..7 del blob en Hugging Face de `3` a `2` y trunca el tercer bloque. Al descifrar, `decryptFileChunked` verifica `i=0` y `i=1`, alcanza `offset === payload.byteLength` en el byte exacto del fin del bloque 2, y retorna 16 MiB de datos sin lanzar error.

**Corrección concreta (`CF02`):**
- Autenticar la cabecera en el AAD de cada bloque: `${blobId}:${i}:${chunkCount}:${i === chunkCount - 1 ? 1 : 0}` (y opcionalmente derivar una subclave por archivo vía HKDF `HKDF(masterKey, blobId)` si se usa clave extractable en memoria o mantener `CryptoKey` AES-GCM con versión `"CF02"` en el AAD). Si se trunca cualquier bloque final o se altera `chunkCount`, la verificación del tag GCM del bloque 0 y del último bloque fallará inmediatamente con `OperationError`.

---

### SEC-04 y SEC-05 — Sanitización fail-open, CSS injection y SVG en parsers/impresión
**Evidencia:**
- `src/lib/vault/odt-parser.ts:263-279` y `src/lib/vault/rtf-parser.ts:79-95`:
```ts
function sanitizeHtml(html: string): string {
  if (typeof window === "undefined") return html;
  const createDOMPurify = require("dompurify");
  ...
  if (typeof purifier?.sanitize === "function") {
    return purifier.sanitize(html, {
      USE_PROFILES: { html: true },
      ADD_ATTR: ["target", "rel", "style", "colspan", "rowspan"],
      FORBID_TAGS: ["script", "iframe", "object", "embed"],
    });
  }
  return html;
}
```
- `odt-parser.ts:386`: `"&nbsp;".repeat(c)` sin cota máxima de `c`.
- `odt-parser.ts:251`, `xlsx-parser.ts:925`, `pptx-parser.ts:712`: permiten `data:image/svg+xml;base64,...`.
- `pptx-parser.ts:740-766`: interpola `pt.getAttribute("x")` y `pt.getAttribute("y")` directamente en `pathData` SVG.
- `SpreadsheetViewer.tsx:464` y `PresentationViewer.tsx:337`: interpolan `fontFamily` (`"${fontName}"`) desde XML sin sanitizar comillas/caracteres de control.
- `print.ts:141-186`: inyecta `html` y `extraCss` en `<iframe srcdoc>` sin `sandbox` ni CSP.

**Corrección concreta:**
1. Crear `src/lib/vault/sanitize.ts` fail-closed: carga dinámica `await import("dompurify")`, prohibición explícita de `style` peligrosos (filtrar propiedades CSS contra lista blanca: `color`, `background-color`, `font-*`, `text-*`, `margin*`, `padding*`, `border*`, `vertical-align`, `width`, `height`, `max-width`, `display`, `line-height`), bloqueo de `url(...)` y `expression(...)`, y sanitización estricta de `image/svg+xml` embebidos (eliminando `<script>`, `on*`, `<foreignObject>`, `href="javascript:..."`).
2. Renderizar documentos ODT/RTF/DOCX dentro de `<iframe sandbox="" srcDoc={...}>` con `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:;">`.
3. En `print.ts`, añadir `sandbox="allow-modals allow-same-origin"` + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:;">` y sanitizar el HTML recibido antes de asignarlo a `srcdoc`.

---

### SEC-06 — Bombas de descompresión ZIP y XML patológicos
**Evidencia:**
- `document-preview.ts:98,132`, `odt-parser.ts:285`, `xlsx-parser.ts:442,1001`, `pptx-parser.ts:1590` llaman `JSZip.loadAsync(bytes)` y luego `.async("string")` / `.async("uint8array")` / `.async("base64")` sin ninguna cota.
- `pptx-parser.ts:1426-1461` hace recursión sin límite de profundidad sobre `<p:grpSp>`.
- `odt-parser.ts:386` ejecuta `"&nbsp;".repeat(c)` sin límite (DoS con un atributo XML `text:c="500000000"`).

**Corrección concreta:**
Crear `src/lib/vault/safe-zip.ts` con límites verificados antes/durante la descompresión:
- Máximo de entradas en el ZIP: `10_000` (`50_000` en `ArchiveViewer` solo listado sin extraer).
- Tamaño máximo descomprimido por entrada XML: `25 MiB`; por imagen embebida: `20 MiB`; acumulado de preview: `150 MiB`; ratio máximo de compresión sospechoso (> `100:1` cuando supera `10 MiB`), leyendo en chunks con contador real de bytes (no confiar solo en la cabecera `_data.uncompressedSize` del ZIP, que un atacante puede falsificar).
- Profundidad máxima de recursión en `pptx-parser.ts` y `odt-parser.ts`: `64` niveles; `text:c` acotado a `Math.min(200, c)`.
- Validación de `resolveRelTarget` para rechazar rutas absolutas/escapes fuera del paquete.

---

### SEC-07 — `xlsx` ^0.18.5 con vulnerabilidades High
**Evidencia:** `npm audit` reporta:
- `GHSA-4r6h-8v6p-xvw6`: Prototype Pollution in SheetJS (`xlsx`).
- `GHSA-5pgg-2g8v-p4x9`: Regular Expression Denial of Service (ReDoS) in SheetJS (`xlsx`).
Ambas se activan al pasar bytes de un archivo `.xlsx`/`.xls`/`.csv` malicioso a `XLSX.read(bytes, ...)` en `src/lib/vault/xlsx-parser.ts:1001`.

**Solución propuesta:**
- Para **OOXML (`.xlsx`/`.xlsm`)**, `xlsx-parser.ts` ya parsea estilos, temas, tablas, imágenes y rich-text directamente desde XML sobre `JSZip`. Completar el lector directo de valores/tipos/fórmulas/formatos numéricos desde `xl/worksheets/sheet*.xml` y `xl/sharedStrings.xml` elimina la dependencia de `xlsx` para el 95% de los casos (y mejora el streaming/límite por `MAX_PREVIEW_ROWS` sin parsear 1M filas!).
- Para formatos binarios legados (`.xls`, `.xlsb`, `.ods`), evaluar: (a) instalar el tarball oficial parcheado `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` con hash de integridad en `package-lock.json` **y** ejecutarlo aislado dentro de un Web Worker con timeout (ej. 10s) para contener ReDoS, o (b) usar un parser dedicado en Worker. Dado que `cdn.sheetjs.com` puede tener disponibilidad variable en CI, la opción más robusta para GH Actions es reemplazar `.xlsx`/`.xlsm` por el parser propio en Worker y limitar/aislar `.xls`/`.ods` (o usar `read-excel-file` / librería auditada en npm para `.ods`/`.csv`).

---

### SEC-08 — Endurecimiento de `vault.meta.json`, KDF y anti-rollback
**Evidencia:**
- `src/lib/crypto/e2ee.ts:77-109`: `deriveMasterKey` no verifica `iterations >= 600_000` ni `salt.byteLength >= 16`.
- `src/components/VaultSetupScreen.tsx:420-426` y `src/components/CloudDashboard.tsx:1052,1203`: confían en `remoteMeta.iterations` recibido del backend sin validarlo con `VaultMetaSchema`.
- `src/lib/crypto/e2ee.ts:19`: `MANIFEST_AAD = "CLOUDFACE_MANIFEST_V1"` no liga el manifiesto al `repoId` ni a una versión monotónica.

**Corrección concreta:**
1. Validar `VaultMetaSchema` también en el cliente y exigir en `deriveMasterKey` `iterations >= 100_000 && iterations <= 2_000_000` (y `>= 600_000` para bóvedas nuevas/v2) y `salt.byteLength >= 16`.
2. En `vault.enc` v2 (`MANIFEST_V2`): usar AAD `CLOUDFACE_MANIFEST_V2:${repoId}:${seq}` (con `seq` almacenado dentro del payload y en `vault.meta.json` / localStorage local como pin de versión mínima vista, alertando al usuario si el servidor entrega un `seq` menor al último visto en ese navegador).

---

### SEC-09 y SEC-10 — CSP, Headers de Seguridad, Cookie `__Host-`, Expiración y CSRF
**Evidencia:**
- `next.config.ts` no exporta `headers()`.
- `src/lib/server/session.ts:7,52,62-105`: cookie `cloudface_hf_session`, `sameSite: "lax"`, `unsealSession` no revisa `payload.iat`, sin AAD, sin rotación de clave; fallback a clave aleatoria en RAM si no existe `.cloudface.session.key` en filesystem read-only.
- Ningún handler verifica `Origin` o `Sec-Fetch-Site`.

**Corrección concreta:**
1. En `session.ts`:
   - Usar `__Host-cloudface_hf_session` en `NODE_ENV === "production"` (cuando no sea `localhost`), `sameSite: "strict"`, `httpOnly: true`, `secure: process.env.NODE_ENV === "production"`, `path: "/"`.
   - En `unsealSession`: validar `Date.now() - parsed.data.iat <= 30 * 24 * 60 * 60 * 1000` y autenticar `aad = "cloudface_hf_session_v1"` en `createCipheriv`/`createDecipheriv`.
   - Soportar `CLOUDFACE_SESSION_SECRET` + `CLOUDFACE_SESSION_SECRET_PREVIOUS` para rotación sin caída; en `NODE_ENV === "production"`, loguear advertencia crítica si `CLOUDFACE_SESSION_SECRET` no está definido.
2. Crear `src/proxy.ts` (convención oficial de Next.js 16 en `node_modules/next/dist/docs/01-app/01-getting-started/16-proxy.md`):
   - Verificar `Origin` / `Host` y `Sec-Fetch-Site` (`same-origin`) en todas las peticiones mutantes (`POST`, `PUT`, `PATCH`, `DELETE`) bajo `/api/hf/*`.
   - Aplicar headers de seguridad en todas las respuestas: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Cross-Origin-Opener-Policy: same-origin`, `Strict-Transport-Security: max-age=31536000; includeSubDomains` (en prod) y `Content-Security-Policy` estricta:
     - Nota sobre `cacheComponents: true`: usar `next.config.ts` `headers()` con SRI experimental (`experimental.sri.algorithm: "sha256"`, verificado en `content-security-policy.md:456-525`) para no romper PPR/optimización estática; o si Turbopack aún no emite SRI completo para App Router, evaluar nonce en `proxy.ts` vs hashes estáticos para `script-src 'self'`. Para previews aisladas en `<iframe sandbox="">`, `default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:`.

---

### SEC-11 — Bloqueo por inactividad y purga completa de memoria
**Evidencia:**
- `CloudFaceApp.tsx:31-160` no tiene timeout por inactividad.
- `CloudFaceApp.tsx:124-160` y `CloudDashboard.tsx:490-506` no notifican a `public/preview-sw.js` para limpiar `previews`, ni limpian copias temporales.

**Corrección concreta:**
1. Añadir `InactivityLock` configurable en `SettingsContext` (ej. 15 min por defecto, opciones: 5 / 15 / 30 / 60 min / desactivado) monitoreando `pointerdown`, `keydown`, `visibilitychange` en `CloudFaceApp`/`CloudDashboard`.
2. Al bloquear o desconectar:
   - Llamar `previewCache.clear()` (abortando descargas en curso).
   - Enviar `navigator.serviceWorker.controller?.postMessage({ type: "PURGE_PREVIEWS" })`.
   - Desmontar `FilePreviewModal` y limpiar `historyRef`.

---

### INF-01 — Buffering OOM en `POST /api/hf/blob` (`src/app/api/hf/blob/route.ts`)
**Evidencia:**
- `src/app/api/hf/blob/route.ts:14`: `const formData = await request.formData();` carga el archivo entero en memoria antes de enviarlo a `uploadRepoFiles`.
- `src/lib/server/hf-client.ts:122`: llama a `uploadFiles(...)`, que para `<10 MB` convierte a Base64 en RAM (`chunk-5LWYSZEJ.mjs:5092`) y con `useXet: true` (default) arma xorbs en memoria (`chunk-5LWYSZEJ.mjs:4039+`).

**Escenario de falla:** Subir un archivo de 250 MB o 3 subidas simultáneas de 100 MB consume >450–800 MB en Node/Undici sobre la VM de 1 GB compartida, causando OOM kill del proceso o de aplicaciones vecinas.

**Corrección concreta:**
1. Reemplazar `FormData` en `POST /api/hf/blob` por cuerpo binario streaming (`Content-Type: application/octet-stream`, `X-Blob-Id`, `X-Commit-Title`) con validación de tamaño máximo por request (ej. `MAX_PROXY_BLOB_BYTES = 16 MiB` o chunked upload en `CF02`, o streaming a archivo temporal en `/tmp/cf-<uuid>.bin` usando `Readable.fromWeb(request.body)` + `fs.createWriteStream` y `await fs.openAsBlob(tmpPath)` de Node 22).
2. Con `fs.openAsBlob(tmpPath)` + `useXet: false` (usando LFS multipart por partes de 5–16 MiB que hace `.slice()` sobre el `Blob` respaldado en archivo, sin cargar el archivo entero en RAM) + un semáforo global en el servidor (`maxConcurrentUploads = 2`, `maxConcurrentDownloads = 4`), la RAM consumida por transferencia en Node.js baja a **< 12 MiB** constantes sin importar el tamaño del archivo.

---

### PERF-01, PERF-02 y PERF-03 — Bundle inicial, Web Workers y Virtualización
**Evidencia:**
- `.next/diagnostics/route-bundle-stats.json:3-15`: `/` carga **1,220,490 bytes** (~1,191.9 KiB) en carga inicial (`047p4iz43arpm.js` de 346.7 KiB + `16y2mjk92m-pl.js` de 262.5 KiB + `0ttgjz64b8l__.js` de 112.2 KiB).
- `CloudDashboard.tsx:1488`, `preview-cache.ts:214`, `xlsx-parser.ts:1001`, `pptx-parser.ts:1585`, `odt-parser.ts:281` corren en el hilo principal.
- `SpreadsheetViewer.tsx:373-530` monta hasta 50,000 nodos `<td>`.

**Corrección concreta:**
1. `next/dynamic(..., { ssr: false })` para `CloudDashboard`, `SettingsModal`, `ShortcutsModal`, `FilePreviewModal`, `OfficeFirstPageThumbnail` y cada uno de los 6 visores. Convertir `require("dompurify")` a `import("dompurify")` asíncrono.
2. Crear `crypto-worker.ts` (para `encryptFileChunked` / `decryptFileChunked` con buffers transferibles `Transferable[]`) y `parser-worker.ts` (para `xlsx` / `jszip` / extracción).
3. Virtualización por filas y columnas en `SpreadsheetViewer` (ventana visible + overscan manteniendo `position: sticky` en `freezeRows`/`freezeCols` y cálculo correcto de `rowSpan`/`colSpan`), renderizado por visibilidad de slides en `PresentationViewer`, y lista/grilla virtualizada en `CloudDashboard` cuando una carpeta supera 100 ítems.

---

### UX-01 y UX-02 — Advertencia de pérdida de contraseña y Accesibilidad
**Evidencia:**
- `VaultSetupScreen.tsx:764-915` y `CloudDashboard.tsx:4740-4980` no advierten sobre la imposibilidad de recuperar la contraseña maestra.
- `CloudDashboard.tsx:2914-2938` anida `<span role="button">` dentro de `<button>`; los modales `new-folder`, `rename`, `move`, `shortcuts` y `FilePreviewModal` carecen de focus trap y varios de `role="dialog"` / `aria-modal="true"`.

**Corrección concreta:**
- Incluir bloque de advertencia rojo/ámbar y checkbox obligatorio al crear nueva bóveda/dataset.
- Usar un componente `<AccessibleDialog>` compartido con `role="dialog"`, `aria-modal="true"`, foco inicial, trampa de `Tab`/`Shift+Tab` y restauración de foco al cerrar.

---

## 4. Presupuesto de Memoria del Servidor (VM Azure 1 GB RAM Compartida)

> Supuestos: Next.js 16 standalone sobre `node:22-alpine`. En una VM de 1 GB total compartida con sistema operativo (~180 MB), Docker/Traefik (~100 MB) y otras apps (~250–300 MB), CloudFace no debe superar **~400–420 MB RSS máximos** bajo pico.

| Escenario | Arquitectura Actual (Estimado) | Arquitectura Propuesta (Estimado) |
|---|---|---|
| **En reposo** (tras arranque) | ~95 – 130 MB RSS | **~80 – 105 MB RSS** |
| **1 subida de 100 MB** (`POST /api/hf/blob`) | ~280 – 420 MB RSS (`formData()` + Base64/Xet buffer) | **~95 – 120 MB RSS** (streaming a `/tmp` + `fs.openAsBlob`) |
| **3 transferencias simultáneas de 100 MB** (2 subidas + 1 descarga) | **~650 – 950 MB RSS → OOM Kill** | **~130 – 165 MB RSS** (semáforo + streaming disco/chunks) |
| **Pico de `storage` / `datasets` en cuenta con 50 repos** | ~160 – 200 MB (50 `fetch` simultáneos) | **~100 – 120 MB** (pool de concurrencia máx. 4) |

### Configuración Recomendada (Docker, Node y Reverse Proxy)
- **Node.js (`Dockerfile`):**
  ```dockerfile
  ENV NODE_OPTIONS="--max-old-space-size=256"
  ```
  *(Nota: el heap V8 queda acotado a 256 MiB; sumado al código nativo/stack/buffers streaming deja ~140 MiB de margen bajo un tope de contenedor de 420 MiB).*
- **Contenedor Docker / Coolify:**
  - `mem_limit: 420m` (`--memory=420m`), `mem_reservation: 160m`, `cpus: "0.75"`.
  - Montar `/tmp` con `tmpfs` acotado (ej. `--mount type=tmpfs,dst=/tmp,tmpfs-size=128m`) si se vuelcan partes temporales <= 64 MiB.
  - Agregar `HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD wget -qO- http://127.0.0.1:3000/api/hf/session >/dev/null || exit 1` (o endpoint `/api/health` liviano sin cookie/cripto).
- **Reverse Proxy (Traefik / Nginx / Caddy):**
  - **Desactivar request/response buffering** en `/api/hf/blob*` para streaming real sin duplicar buffers en el proxy.
  - **`client_max_body_size` / límite de cuerpo**: `256m` (o `24m` si se adopta subida por partes en `CF02`).
  - **Timeouts**: `proxy_read_timeout 300s`, `proxy_send_timeout 300s` para conexiones lentas.
  - **Compresión (gzip/brotli)**: habilitar **únicamente** en `text/html`, `text/css`, `application/javascript`, `application/json`, `image/svg+xml`. **Nunca** comprimir `application/octet-stream` (`/api/hf/blob*`, `/api/hf/vault?part=enc`) porque los datos cifrados son incompresibles (ahorra CPU y evita ataques tipo BREACH).
  - **Cacheo estático**: `Cache-Control: public, max-age=31536000, immutable` en `/_next/static/*`; `no-store` en `/api/hf/*` y `/__cloudface_preview/*`.
  - **Transporte**: HTTP/2 o HTTP/3 habilitado en el terminador TLS.

---

## 5. Presupuesto de Bundle (Cliente)

Medido directamente desde `.next/diagnostics/route-bundle-stats.json` y chunks en `.next/static/chunks/`:

| Ruta / Escenario | Actual (JS sin comprimir) | Propuesto (Estimado) | Qué se mueve a carga diferida (`next/dynamic` / `import()`) |
|---|---|---|---|
| **Baseline Next.js + React (`/_not-found`)** | `447.8 KiB` (`458,592 B`) | `447.8 KiB` | Sin cambio (runtime base de React 19 + Next 16) |
| **`/` (Pantalla bloqueada / setup)** | **`1,191.9 KiB`** (`1,220,490 B`) | **~580 – 620 KiB** (`-50%`) | `CloudDashboard` (5,916 líneas), `SettingsModal`, `ShortcutsModal`, `FilePreviewModal`, todos los visores, parsers y `DOMPurify` |
| **`/` (Dashboard desbloqueado, vista Grid/Lista)** | `1,191.9 KiB` (todo junto) | **~760 – 810 KiB** (`-33%`) | `SettingsModal`, `ShortcutsModal`, `FilePreviewModal`, `OfficeFirstPageThumbnail`, los 6 visores y los 4 parsers + `DOMPurify` |
| **Al abrir un archivo en `FilePreviewModal`** | Ya cargado (más chunk de librería) | Solo **+1 visor** (~20–60 KiB) + su librería (`pdfjs`, `docx-preview`, etc.) | Carga granular por tipo: `PdfViewer`, `DocumentViewer`, `SpreadsheetViewer`, `PresentationViewer`, `ArchiveViewer`, `FluidImageViewer` |
| **`/preview` (pestaña dedicada)** | **`802.2 KiB`** (`821,438 B`) | **~510 – 540 KiB** (`-35%`) | Carga solo el visor correspondiente a la extensión/MIME del archivo abierto |

*Nota:* `xlsx` (401.5 KiB), `pdfjs-dist` (436.7 KiB), `jszip` (167.7 KiB) y `docx-preview` (72.7 KiB) ya generan chunks asíncronos separados en el build actual; el cuello de botella actual está en el chunk síncrono `047p4iz43arpm.js` (**346.7 KiB** con los 6 componentes visores, todos los parsers propios y `DOMPurify`) y `16y2mjk92m-pl.js` (**262.5 KiB** con `CloudDashboard` y `SettingsModal` cargados incluso antes de desbloquear).

---

## 6. Plan de Implementación por Fases

### Fase 1 — Bloqueo de XSS en Previews y Aislamiento (Prioridad Crítica)
**Objetivo:** Eliminar todo vector de XSS/CSS-injection/tracking externo en visores, Service Worker e impresión sin perder fidelidad.
1. `DocumentViewer.tsx` y `OfficeFirstPageThumbnail.tsx`: configurar `renderAltChunks: false` en `docx-preview`, sanitizar links (`https?://` únicamente) y CSS (`@font-face` solo `data:`/`blob:`), sanitizar DOM resultante y renderizar DOCX, ODT y RTF en `<iframe sandbox="" srcDoc={...}>` con `<meta http-equiv="Content-Security-Policy" ...>`.
2. `src/lib/vault/sanitize.ts`: crear sanitizador fail-closed basado en `import("dompurify")` con lista blanca de propiedades CSS, sanitización de SVG embebidos y validación estricta de `pathData`/`fontFamily` en `pptx-parser.ts` y `xlsx-parser.ts`.
3. `public/preview-sw.js` y `FilePreviewModal.tsx`: eliminar fallback `window.open(blobUrl)` para tipos activos (`.svg`, `.html`, `.xml`), añadir CSP sandbox en respuestas del Service Worker y comando `PURGE_PREVIEWS`.
4. `src/lib/vault/print.ts`: añadir sanitización obligatoria + `sandbox="allow-modals allow-same-origin"` + `<meta CSP>` en `printHtmlDocument`.
- **Tests `vitest` a agregar (Fase 1):**
  - `src/lib/vault/sanitize.test.ts`: pruebas de XSS en `.docx` (`altChunk` con `<script>`, `<a href="javascript:...">`), `.odt`/`.rtf` (`<img onerror=...>`, `<svg onload=...>`, `style="background:url(https://evil.test)"`), `.pptx`/`.xlsx` (SVG con `<script>`, `fontFamily` con `";...`, `pathData` malicioso) y falla fail-closed si DOMPurify no está disponible.

### Fase 2 — Endurecimiento Criptográfico y Zero-Knowledge (`CF02` + Sesión + CSP)
**Objetivo:** Cerrar brechas de truncado, rollback, degradación de KDF, CSRF, sesión y headers HTTP.
1. `src/lib/crypto/e2ee.ts`: implementar `CF02` (AAD `${blobId}:${i}:${chunkCount}:${isLast}`) y `vault.enc` v2 (AAD con `repoId` + `seq`), validación estricta de `VaultMetaSchema` y mínimo de iteraciones (`>= 600_000` en creación, `>= 100_000` en legado) y `salt >= 16B` en `deriveMasterKey`.
2. `src/lib/server/session.ts` y `src/proxy.ts`: cookie `__Host-` en prod, `SameSite=Strict`, expiración `iat` validada en servidor, AAD en cookie, soporte `CLOUDFACE_SESSION_SECRET_PREVIOUS`, validación `Origin`/`Sec-Fetch-Site` en `/api/hf/*`, rate limiter en memoria acotado, y headers de seguridad + CSP en `next.config.ts`/`proxy.ts`.
3. `CloudFaceApp.tsx` y `CloudDashboard.tsx`: bloqueo automático por inactividad configurable, purga de `previewCache` + `preview-sw.js` al bloquear/salir, default `commitMessages.mode = "minimal"` y eliminación de hardcode en línea 2311.
- **Tests `vitest` a agregar (Fase 2):**
  - `src/lib/crypto/e2ee.test.ts`: tests de truncado de bloques finales en `CF02`, alteración de `chunkCount`, reordenamiento de chunks, intercambio de `blobId`, rollback/intercambio de `vault.enc` entre `repoId`s y rechazo de `iterations` por debajo del mínimo.
  - `src/lib/server/session.test.ts`: expiración de `iat`, rechazo de manipulación de AAD y rotación de `CLOUDFACE_SESSION_SECRET_PREVIOUS`.

### Fase 3 — Bombas ZIP, Reemplazo de `xlsx` y Estabilidad de Servidor (1 GB RAM)
**Objetivo:** Proteger cliente y servidor contra archivos patológicos, vulnerabilidades `xlsx` y OOM en Azure VM.
1. `src/lib/vault/safe-zip.ts`: límites de tamaño descomprimido, ratio de compresión, cantidad de entradas, tamaño de XML y profundidad de recursión en `odt-parser.ts`, `pptx-parser.ts`, `xlsx-parser.ts` y `document-preview.ts`.
2. Mitigar/reemplazar `xlsx@0.18.5`: completar lector de celdas OOXML en `xlsx-parser.ts` y aislar formatos legados en Web Worker con timeout (eliminando las 2 vulnerabilidades High de `npm audit`).
3. Streaming y semáforo en `src/app/api/hf/blob/route.ts` y `src/lib/server/hf-client.ts`: streaming binario a `/tmp` + `fs.openAsBlob` (Node 22), `useXet: false` o subida chunked, semáforo global (2 subidas / 4 descargas), concurrencia acotada en `getHfAccountStorage` / `listCloudFaceDatasets`, `HEALTHCHECK` en `Dockerfile`, `--max-old-space-size=256`, y gate de CI (`lint`, `test`, `npm audit`, build tag por SHA) en `.github/workflows/deploy.yml`.
- **Tests `vitest` a agregar (Fase 3):**
  - `src/lib/vault/safe-zip.test.ts`: ZIP bomb simulada (alto ratio / exceso de bytes), ZIP con exceso de entradas, ruta `../../evil`, XML gigante, `<text:s text:c="10000000">` y `<p:grpSp>` con >100 niveles de anidación.
  - `src/lib/server/concurrency.test.ts`: tests de semáforo y validación de headers/límites de `/api/hf/blob`.

### Fase 4 — Rendimiento del Cliente (Bundle Splitting, Workers, Virtualización y Sync)
**Objetivo:** Reducir bundle inicial ~50%, liberar el hilo principal y soportar miles de filas/archivos sin jank.
1. Code splitting con `next/dynamic` en `CloudFaceApp`, `CloudDashboard`, `FilePreviewModal`, `PreviewTabClient` y `FilePreviewThumbnailCard`; `dompurify` dinámico.
2. Web Workers para `encryptFileChunked` / `decryptFileChunked` (con `Transferable`) y parseo pesado; soporte de subida/descarga por bloques sin concatenar GBs en un único `Uint8Array`.
3. Virtualización 2D en `SpreadsheetViewer` (preservando merges y freeze panes), renderizado por visibilidad en `PresentationViewer`, virtualización de `CloudDashboard` y `ArchiveViewer`, corrección de progreso de cifrado (`CloudDashboard.tsx:1499`), cancelación/reintento en cola de subida y batching/debounce de commits en `persistManifest`.
- **Tests `vitest` a agregar (Fase 4):**
  - Tests de cola de subida (concurrencia, retry/backoff, cancelación), batching de `persistManifest` y `previewCache.clear()` abortando descargas en vuelo.

### Fase 5 — UX y Accesibilidad
**Objetivo:** Eliminar fricciones críticas y cumplir WCAG 2.1 AA en navegación por teclado y móvil.
1. Advertencia obligatoria e inequívoca de pérdida irrecuperable de contraseña maestra al crear bóveda/dataset.
2. `<AccessibleDialog>` con focus trap, `role="dialog"`, `aria-modal="true"` y restauración de foco; corregir botones anidados en sidebar; acciones accesibles en dispositivos táctiles; mejorar contraste de textos `#64748B`.
3. Umbral de tamaño para previews pesadas con opción de descarga directa y barra de progreso real + cancelación en descargas.

---

## 7. Cambios que Rompen Compatibilidad y Plan de Migración

| Artefacto | Cambio | Estrategia de Retrocompatibilidad y Migración |
|---|---|---|
| **Blobs (`CF01` → `CF02`)** | Nueva cabecera `"CF02"` que vincula `chunkCount` e `isLast` en el AAD (`${blobId}:${i}:${chunkCount}:${isLast}`) y permite subida/descarga por partes (`blobs/<blobId>.part.<n>` o streaming) sin buffering en RAM. | **Lectura dual transparente:** `decryptFileChunked` inspecciona los primeros 4 bytes: si es `"CF01"` usa el lector legado (mostrando opcionalmente un aviso suave en Ajustes de "Archivo en formato heredado CF01"); si es `"CF02"` aplica la verificación estricta. Los archivos nuevos o re-cifrados al editar se escriben siempre como `CF02`. |
| **Índice (`vault.enc` v1 → v2)** | AAD vinculado a `CLOUDFACE_MANIFEST_V2:${repoId}:${seq}` + campo `seq` monotónico dentro del JSON y `vault.meta.json`. | Al desbloquear, si el descifrado con AAD `V2` falla o `vault.meta.json` tiene `version: 1`, el cliente intenta descifrar con `CLOUDFACE_MANIFEST_V1` (`e2ee.ts:19`). Tras desbloquear una bóveda v1, ofrece (o realiza automáticamente en la siguiente sincronización de escritura) el re-cifrado transparente a `v2`, actualizando `vault.meta.json` y `vault.enc` en un único commit atómico. |
| **Cookie de sesión** | Renombrado a `__Host-cloudface_hf_session` en HTTPS con `iat` validado y AAD. | En `getHfSession()` leer primero `__Host-cloudface_hf_session` y hacer fallback de lectura a `cloudface_hf_session` durante un periodo de transición, re-emitiendo la nueva cookie `__Host-` o solicitando reconexión limpia si falta `CLOUDFACE_SESSION_SECRET`. |
