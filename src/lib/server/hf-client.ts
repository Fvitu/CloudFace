import fs from "node:fs";
import {
  commitIter,
  createRepo,
  deleteFiles,
  deleteRepo,
  downloadFile,
  fileExists,
  repoExists,
  uploadFiles,
  whoAmI,
} from "@huggingface/hub";
import {
  downloadSemaphore,
  mapWithConcurrency,
  uploadSemaphore,
} from "./concurrency";
import {
  REPO_NAME_REGEX,
  type HfAccountStorageInfo,
  type HfApiUsageInfo,
  type HfDatasetSummary,
  type HfRateLimitBucket,
  type HfRecentCommit,
} from "@/lib/vault/types";

export function validateOwnedRepoId(
  username: string,
  rawRepoName: string
): string {
  let repoSlug = rawRepoName.trim();
  if (repoSlug.includes("/")) {
    const parts = repoSlug.split("/");
    if (parts.length !== 2 || parts[0] !== username || !parts[1]) {
      throw new Error(
        `El repositorio debe pertenecer a tu cuenta (${username}/${parts[1] ?? ""}).`
      );
    }
    repoSlug = parts[1];
  }

  if (!REPO_NAME_REGEX.test(repoSlug)) {
    throw new Error(
      "Nombre de repositorio inválido. Usa solo letras, números, puntos, guiones o guiones bajos."
    );
  }

  return `${username}/${repoSlug}`;
}

export async function verifyAndPrepareRepo(
  accessToken: string,
  rawRepoName: string,
  options?: { isPrivate?: boolean; skipPrefixCheck?: boolean }
): Promise<{
  username: string;
  repoId: string;
  isNewRepo: boolean;
  isPrivate: boolean;
}> {
  const trimmedToken = accessToken.trim();
  if (
    !options?.skipPrefixCheck &&
    (!trimmedToken.startsWith("hf_") || trimmedToken.length < 16)
  ) {
    throw new Error("El token de Hugging Face debe comenzar con 'hf_'.");
  }

  const user = await whoAmI({ accessToken: trimmedToken });
  const username = user.name;
  if (!username) {
    throw new Error("No se pudo obtener el nombre de usuario de Hugging Face.");
  }

  const repoId = validateOwnedRepoId(username, rawRepoName);
  const repo = { type: "dataset" as const, name: repoId };

  const exists = await repoExists({ repo, accessToken: trimmedToken });
  let isNewRepo = false;
  let isPrivate = options?.isPrivate ?? true;

  if (!exists) {
    await createRepo({
      repo,
      accessToken: trimmedToken,
      visibility: isPrivate ? "private" : "public",
    });
    isNewRepo = true;
  } else {
    const meta = await fetchRepoMeta(trimmedToken, "datasets", repoId).catch(
      () => null
    );
    if (meta) {
      isPrivate = meta.private;
    }
  }

  return { username, repoId, isNewRepo, isPrivate };
}

export async function getRepoFileEtag(
  accessToken: string,
  repoId: string,
  filePath: string
): Promise<string | null> {
  const encodedPath = filePath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const url = `https://huggingface.co/datasets/${repoId}/resolve/main/${encodedPath}`;
  const res = await fetch(url, {
    method: "HEAD",
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    redirect: "manual",
  });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok && res.status !== 302 && res.status !== 307) {
    return null;
  }
  const raw =
    res.headers.get("x-linked-etag") ??
    res.headers.get("etag") ??
    res.headers.get("x-repo-commit");
  return raw ? raw.trim() : null;
}

export async function downloadRepoFile(
  accessToken: string,
  repoId: string,
  filePath: string
): Promise<Blob | null> {
  try {
    const blob = await downloadFile({
      repo: { type: "dataset", name: repoId },
      path: filePath,
      accessToken,
    });
    return blob ?? null;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (
      message.includes("404") ||
      message.toLowerCase().includes("not found") ||
      message.toLowerCase().includes("entry not found")
    ) {
      return null;
    }
    throw err;
  }
}

export async function downloadRepoFileStreamWithPermit(
  accessToken: string,
  repoId: string,
  filePath: string
): Promise<{ size: number; stream: ReadableStream<Uint8Array> } | null> {
  const release = await downloadSemaphore.acquire();
  try {
    const blob = await downloadRepoFile(accessToken, repoId, filePath);
    if (!blob) {
      release();
      return null;
    }

    const upstream = blob.stream() as ReadableStream<Uint8Array>;
    const reader = upstream.getReader();
    let released = false;
    const safeRelease = () => {
      if (!released) {
        released = true;
        release();
      }
    };

    const guardedStream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            safeRelease();
            controller.close();
            return;
          }
          if (value) controller.enqueue(value);
        } catch (err) {
          safeRelease();
          controller.error(err);
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason);
        } finally {
          safeRelease();
        }
      },
    });

    return { size: blob.size, stream: guardedStream };
  } catch (err) {
    release();
    throw err;
  }
}

export async function uploadRepoFiles(
  accessToken: string,
  repoId: string,
  files: Array<{ path: string; content: Blob }>,
  commitTitle: string
): Promise<void> {
  await uploadSemaphore.run(async () => {
    await uploadFiles({
      repo: { type: "dataset", name: repoId },
      accessToken,
      files,
      commitTitle,
      useXet: false,
    });
  });
}

interface HfProgressHint {
  progressCallback: (progress: number) => void;
  part?: number;
  numParts?: number;
}

const STREAM_CHUNK_BYTES = 64 * 1024;

function bodyToStreamWithLength(
  body: BodyInit
): { stream: ReadableStream<Uint8Array>; totalBytes: number } | null {
  if (typeof body === "string") {
    const encoded = new TextEncoder().encode(body);
    return {
      totalBytes: encoded.byteLength,
      stream: chunkUint8ArrayToStream(encoded),
    };
  }
  if (body instanceof ArrayBuffer) {
    return {
      totalBytes: body.byteLength,
      stream: chunkUint8ArrayToStream(new Uint8Array(body)),
    };
  }
  if (ArrayBuffer.isView(body)) {
    const view = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return {
      totalBytes: view.byteLength,
      stream: chunkUint8ArrayToStream(view),
    };
  }
  if (body instanceof Blob) {
    const reader = body.stream().getReader();
    let buffer: Uint8Array | null = null;
    let offset = 0;

    return {
      totalBytes: body.size,
      stream: new ReadableStream<Uint8Array>({
        async pull(controller) {
          while (true) {
            if (buffer && offset < buffer.byteLength) {
              const end = Math.min(offset + STREAM_CHUNK_BYTES, buffer.byteLength);
              controller.enqueue(buffer.subarray(offset, end));
              offset = end;
              if (offset >= buffer.byteLength) {
                buffer = null;
                offset = 0;
              }
              return;
            }
            const { done, value } = await reader.read();
            if (done) {
              controller.close();
              return;
            }
            if (value && value.byteLength > 0) {
              buffer = value;
              offset = 0;
            }
          }
        },
        async cancel(reason) {
          await reader.cancel(reason).catch(() => {});
        },
      }),
    };
  }
  return null;
}

function chunkUint8ArrayToStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + STREAM_CHUNK_BYTES, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
  });
}

/**
 * Custom fetch wrapper for @huggingface/hub's commitIter in Node.js so
 * upload progress callbacks fire incrementally as request body chunks are sent.
 */
export function createProgressAwareFetch(
  baseFetch: typeof fetch = fetch
): typeof fetch {
  const multipartTracking = new WeakMap<
    (progress: number) => void,
    { numParts: number; partsProgress: Record<number, number> }
  >();

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const initWithHint = init as
      | (RequestInit & { progressHint?: HfProgressHint })
      | undefined;
    const progressHint = initWithHint?.progressHint;
    const method = (initWithHint?.method ?? "GET").toUpperCase();

    if (
      !progressHint ||
      (method !== "PUT" && method !== "POST") ||
      !initWithHint?.body
    ) {
      return baseFetch(input, init);
    }

    const prepared = bodyToStreamWithLength(initWithHint.body);
    if (!prepared || prepared.totalBytes === 0) {
      return baseFetch(input, init);
    }

    const { progressCallback, part, numParts } = progressHint;
    const { stream: rawStream, totalBytes } = prepared;
    let bytesSent = 0;

    const report = (ratio: number) => {
      if (part !== undefined && numParts !== undefined && numParts > 0) {
        let tracking = multipartTracking.get(progressCallback);
        if (!tracking) {
          tracking = { numParts, partsProgress: {} };
          multipartTracking.set(progressCallback, tracking);
        }
        tracking.partsProgress[part] = ratio;
        let sum = 0;
        for (const p of Object.values(tracking.partsProgress)) {
          sum += p;
        }
        const totalRatio = sum / tracking.numParts;
        progressCallback(totalRatio >= 1 ? 0.999 : totalRatio);
      } else {
        progressCallback(ratio >= 1 ? 0.999 : ratio);
      }
    };

    const reader = rawStream.getReader();
    const trackedStream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (value) {
          bytesSent += value.byteLength;
          report(Math.min(0.999, bytesSent / totalBytes));
          controller.enqueue(value);
        }
      },
      async cancel(reason) {
        await reader.cancel(reason).catch(() => {});
      },
    });

    const headers = new Headers(initWithHint.headers);
    if (!headers.has("content-length")) {
      headers.set("content-length", String(totalBytes));
    }

    const { progressHint: _ignored, ...cleanInit } = initWithHint;
    void _ignored;

    return baseFetch(input, {
      ...cleanInit,
      headers,
      body: trackedStream,
      duplex: "half",
    } as RequestInit);
  };
}

export async function uploadRepoFileFromDisk(
  accessToken: string,
  repoId: string,
  targetPath: string,
  diskPath: string,
  commitTitle: string,
  options?: {
    onProgress?: (progress: number) => void;
    abortSignal?: AbortSignal;
  }
): Promise<void> {
  await uploadSemaphore.run(async () => {
    const fileBlob = await fs.openAsBlob(diskPath, {
      type: "application/octet-stream",
    });

    if (!options?.onProgress) {
      await uploadFiles({
        repo: { type: "dataset", name: repoId },
        accessToken,
        files: [{ path: targetPath, content: fileBlob }],
        commitTitle,
        useXet: false,
        abortSignal: options?.abortSignal,
      });
      return;
    }

    let lastProgress = 0;
    const emit = (next: number) => {
      const clamped = Math.max(lastProgress, Math.min(1, next));
      if (clamped > lastProgress) {
        lastProgress = clamped;
        options.onProgress?.(clamped);
      }
    };

    for await (const event of commitIter({
      repo: { type: "dataset", name: repoId },
      accessToken,
      operations: [
        { operation: "addOrUpdate", path: targetPath, content: fileBlob },
      ],
      title: commitTitle,
      useXet: false,
      abortSignal: options.abortSignal,
      fetch: createProgressAwareFetch(),
    })) {
      if (event.event === "fileProgress") {
        if (event.state === "hashing") {
          emit(0.08 * event.progress);
        } else if (event.state === "uploading") {
          emit(0.08 + 0.87 * event.progress);
        }
      } else if (event.event === "phase" && event.phase === "committing") {
        emit(0.95);
      }
    }

    emit(1);
  });
}

export async function deleteRepoFiles(
  accessToken: string,
  repoId: string,
  paths: string[],
  commitTitle: string
): Promise<void> {
  if (paths.length === 0) return;
  await deleteFiles({
    repo: { type: "dataset", name: repoId },
    accessToken,
    paths,
    commitTitle,
  });
}

export const HF_FREE_PRIVATE_QUOTA_BYTES = 100 * 1024 * 1024 * 1024; // 100 GiB
export const HF_PRO_PRIVATE_QUOTA_BYTES = 1024 * 1024 * 1024 * 1024; // 1 TiB
export const HF_PUBLIC_QUOTA_BYTES = Math.round(
  6.9 * 1024 * 1024 * 1024 * 1024
); // 6.9 TiB

interface HfRepoListEntry {
  id?: unknown;
  private?: unknown;
  usedStorage?: unknown;
  mainSize?: unknown;
  lastModified?: unknown;
}

export function parseNextLinkHeader(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel=["']?next["']?/i);
    if (match?.[1]) {
      try {
        const url = new URL(match[1]);
        if (url.origin === "https://huggingface.co" && url.pathname.startsWith("/api/")) {
          return url.toString();
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function sumPrivateRepoStorage(entries: HfRepoListEntry[]): {
  usedBytes: number;
  privateCount: number;
} {
  let usedBytes = 0;
  let privateCount = 0;
  for (const entry of entries) {
    if (entry?.private === true) {
      privateCount += 1;
      const sizeCandidate =
        typeof entry.usedStorage === "number"
          ? entry.usedStorage
          : entry.mainSize;
      if (
        typeof sizeCandidate === "number" &&
        Number.isFinite(sizeCandidate) &&
        sizeCandidate > 0
      ) {
        usedBytes += sizeCandidate;
      }
    }
  }
  return { usedBytes, privateCount };
}

export async function fetchRepoMeta(
  accessToken: string,
  repoType: "datasets" | "models" | "spaces",
  repoId: string
): Promise<{ private: boolean; usedStorage: number }> {
  const res = await fetch(
    `https://huggingface.co/api/${repoType}/${repoId}?expand[]=private&expand[]=usedStorage`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    }
  );
  if (!res.ok) {
    throw new Error(`HF ${repoType} metadata error (${res.status})`);
  }
  const data: unknown = await res.json();
  const obj =
    data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const isPrivate = obj.private === true;
  const rawStorage = obj.usedStorage;
  const usedStorage =
    typeof rawStorage === "number" &&
    Number.isFinite(rawStorage) &&
    rawStorage > 0
      ? rawStorage
      : 0;
  return { private: isPrivate, usedStorage };
}

async function fetchRepoUsedStorage(
  accessToken: string,
  repoType: "datasets" | "models" | "spaces",
  repoId: string
): Promise<number> {
  const res = await fetch(
    `https://huggingface.co/api/${repoType}/${repoId}?expand[]=usedStorage`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    }
  );
  if (!res.ok) return 0;
  const data: unknown = await res.json();
  if (
    data &&
    typeof data === "object" &&
    "usedStorage" in data &&
    typeof (data as { usedStorage?: unknown }).usedStorage === "number" &&
    Number.isFinite((data as { usedStorage: number }).usedStorage) &&
    (data as { usedStorage: number }).usedStorage > 0
  ) {
    return (data as { usedStorage: number }).usedStorage;
  }
  return 0;
}

async function listAuthorRepoEntries(
  accessToken: string,
  username: string,
  repoType: "datasets" | "models" | "spaces",
  extraParams = ""
): Promise<HfRepoListEntry[]> {
  let nextUrl: string | null =
    `https://huggingface.co/api/${repoType}?author=${encodeURIComponent(username)}` +
    `&expand[]=private${extraParams}&limit=1000`;

  const entries: HfRepoListEntry[] = [];
  const maxPages = 5;

  for (let page = 0; page < maxPages && nextUrl; page += 1) {
    const res = await fetch(nextUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`HF ${repoType} API error (${res.status})`);
    }

    const data: unknown = await res.json();
    if (!Array.isArray(data)) {
      throw new Error(`HF ${repoType} API returned invalid payload`);
    }

    entries.push(...(data as HfRepoListEntry[]));
    nextUrl = parseNextLinkHeader(res.headers.get("link"));
  }

  return entries;
}

async function fetchPrivateRepoStorageForType(
  accessToken: string,
  username: string,
  repoType: "datasets" | "models" | "spaces"
): Promise<{ usedBytes: number; privateCount: number }> {
  const entries = await listAuthorRepoEntries(accessToken, username, repoType);
  const privateRepoIds = entries
    .filter((entry) => entry?.private === true && typeof entry.id === "string" && entry.id)
    .map((entry) => entry.id as string);

  if (privateRepoIds.length === 0) {
    return { usedBytes: 0, privateCount: 0 };
  }

  const sizes = await mapWithConcurrency(privateRepoIds, 4, (id) =>
    fetchRepoUsedStorage(accessToken, repoType, id)
  );
  const totalUsedBytes = sizes.reduce(
    (sum, r) => sum + (r.status === "fulfilled" ? r.value : 0),
    0
  );

  return { usedBytes: totalUsedBytes, privateCount: privateRepoIds.length };
}

async function fetchDatasetsStorageBreakdown(
  accessToken: string,
  username: string
): Promise<{
  privateUsedBytes: number;
  privateCount: number;
  publicUsedBytes: number;
  publicCount: number;
}> {
  const entries = await listAuthorRepoEntries(accessToken, username, "datasets");
  const privateIds: string[] = [];
  const publicIds: string[] = [];

  for (const entry of entries) {
    if (typeof entry.id !== "string" || !entry.id) continue;
    if (entry.private === true) {
      privateIds.push(entry.id);
    } else {
      publicIds.push(entry.id);
    }
  }

  const [privateSizes, publicSizes] = await Promise.all([
    mapWithConcurrency(privateIds, 4, (id) =>
      fetchRepoUsedStorage(accessToken, "datasets", id)
    ),
    mapWithConcurrency(publicIds, 4, (id) =>
      fetchRepoUsedStorage(accessToken, "datasets", id)
    ),
  ]);

  return {
    privateUsedBytes: privateSizes.reduce(
      (sum, r) => sum + (r.status === "fulfilled" ? r.value : 0),
      0
    ),
    privateCount: privateIds.length,
    publicUsedBytes: publicSizes.reduce(
      (sum, r) => sum + (r.status === "fulfilled" ? r.value : 0),
      0
    ),
    publicCount: publicIds.length,
  };
}

export async function listCloudFaceDatasets(
  accessToken: string,
  username: string
): Promise<HfDatasetSummary[]> {
  const entries = await listAuthorRepoEntries(
    accessToken,
    username,
    "datasets",
    "&expand[]=lastModified"
  );

  const validEntries = entries.filter(
    (entry): entry is HfRepoListEntry & { id: string } =>
      typeof entry.id === "string" && entry.id.length > 0
  );

  const vaultChecks = await mapWithConcurrency(
    validEntries,
    3,
    async (entry) => {
      const hasVault = await fileExists({
        repo: { type: "dataset", name: entry.id },
        path: "vault.meta.json",
        accessToken,
      });
      if (!hasVault) return null;
      const usedBytes = await fetchRepoUsedStorage(
        accessToken,
        "datasets",
        entry.id
      );
      const slug = entry.id.includes("/")
        ? entry.id.split("/").slice(1).join("/")
        : entry.id;
      const summary: HfDatasetSummary = {
        id: entry.id,
        name: slug,
        private: entry.private === true,
        usedBytes,
        updatedAt:
          typeof entry.lastModified === "string"
            ? entry.lastModified
            : undefined,
      };
      return summary;
    }
  );

  const datasets: HfDatasetSummary[] = [];
  for (const res of vaultChecks) {
    if (res.status === "fulfilled" && res.value) {
      datasets.push(res.value);
    }
  }

  return datasets.sort((a, b) => {
    const tA = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
    const tB = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
    return tB - tA;
  });
}

export async function createUserDataset(
  accessToken: string,
  username: string,
  rawName: string,
  isPrivate: boolean
): Promise<HfDatasetSummary> {
  const repoId = validateOwnedRepoId(username, rawName);
  const repo = { type: "dataset" as const, name: repoId };

  const exists = await repoExists({ repo, accessToken });
  if (exists) {
    throw new Error(`Ya existe un dataset con el nombre ${repoId}.`);
  }

  await createRepo({
    repo,
    accessToken,
    visibility: isPrivate ? "private" : "public",
  });

  const slug = repoId.split("/").slice(1).join("/");
  return {
    id: repoId,
    name: slug,
    private: isPrivate,
    usedBytes: 0,
    updatedAt: new Date().toISOString(),
  };
}

export async function deleteUserDataset(
  accessToken: string,
  username: string,
  rawRepoId: string
): Promise<string> {
  const repoId = validateOwnedRepoId(username, rawRepoId);
  await deleteRepo({
    repo: { type: "dataset", name: repoId },
    accessToken,
  });
  return repoId;
}

export async function getHfAccountStorage(
  accessToken: string,
  username: string,
  activeRepoId?: string
): Promise<HfAccountStorageInfo> {
  const [
    whoAmIResult,
    datasetsResult,
    modelsResult,
    spacesResult,
    activeMetaResult,
  ] = await Promise.allSettled([
    whoAmI({ accessToken }),
    fetchDatasetsStorageBreakdown(accessToken, username),
    fetchPrivateRepoStorageForType(accessToken, username, "models"),
    fetchPrivateRepoStorageForType(accessToken, username, "spaces"),
    activeRepoId
      ? fetchRepoMeta(accessToken, "datasets", activeRepoId)
      : Promise.resolve(null),
  ]);

  const isPro =
    whoAmIResult.status === "fulfilled" &&
    whoAmIResult.value.type === "user" &&
    whoAmIResult.value.isPro === true;

  if (
    datasetsResult.status !== "fulfilled" &&
    modelsResult.status !== "fulfilled" &&
    spacesResult.status !== "fulfilled"
  ) {
    throw new Error("No se pudo consultar el uso de espacio en Hugging Face.");
  }

  const dsBreakdown =
    datasetsResult.status === "fulfilled"
      ? datasetsResult.value
      : {
          privateUsedBytes: 0,
          privateCount: 0,
          publicUsedBytes: 0,
          publicCount: 0,
        };
  const modelsPrivate =
    modelsResult.status === "fulfilled"
      ? modelsResult.value
      : { usedBytes: 0, privateCount: 0 };
  const spacesPrivate =
    spacesResult.status === "fulfilled"
      ? spacesResult.value
      : { usedBytes: 0, privateCount: 0 };

  const privateUsedBytes =
    dsBreakdown.privateUsedBytes +
    modelsPrivate.usedBytes +
    spacesPrivate.usedBytes;
  const privateRepoCount =
    dsBreakdown.privateCount +
    modelsPrivate.privateCount +
    spacesPrivate.privateCount;
  const privateQuotaBytes = isPro
    ? HF_PRO_PRIVATE_QUOTA_BYTES
    : HF_FREE_PRIVATE_QUOTA_BYTES;

  const publicUsedBytes = dsBreakdown.publicUsedBytes;
  const publicDatasetCount = dsBreakdown.publicCount;
  const publicQuotaBytes = HF_PUBLIC_QUOTA_BYTES;

  const activeMeta =
    activeMetaResult.status === "fulfilled" ? activeMetaResult.value : null;
  const activeRepoPrivate = activeMeta ? activeMeta.private : true;
  const activeRepoUsedBytes = activeMeta ? activeMeta.usedStorage : 0;

  const usedBytes = activeRepoPrivate ? privateUsedBytes : publicUsedBytes;
  const quotaBytes = activeRepoPrivate ? privateQuotaBytes : publicQuotaBytes;
  const remainingBytes = Math.max(0, quotaBytes - usedBytes);

  return {
    activeRepoId: activeRepoId ?? "",
    activeRepoPrivate,
    activeRepoUsedBytes,
    usedBytes,
    quotaBytes,
    remainingBytes,
    privateUsedBytes,
    privateQuotaBytes,
    privateRepoCount,
    publicUsedBytes,
    publicQuotaBytes,
    publicDatasetCount,
    isPro,
    fetchedAt: new Date().toISOString(),
  };
}

export const HF_HOURLY_COMMIT_LIMIT = 128;

export function parseRateLimitHeaders(
  headers: Headers
): HfRateLimitBucket | null {
  const rateLimitRaw = headers.get("ratelimit");
  const policyRaw = headers.get("ratelimit-policy");

  if (rateLimitRaw) {
    // Format: "api";r=498;t=295 (or similar key-value segments)
    const segments = rateLimitRaw.split(";").map((s) => s.trim());
    const nameMatch = segments[0]?.match(/^"([^"]+)"$/);
    const name = nameMatch?.[1] ?? "api";
    let remaining: number | null = null;
    let resetSeconds: number | null = null;
    for (const seg of segments.slice(1)) {
      const [k, v] = seg.split("=");
      if (k === "r" && v !== undefined) {
        const num = Number(v);
        if (Number.isFinite(num) && num >= 0) remaining = num;
      } else if (k === "t" && v !== undefined) {
        const num = Number(v);
        if (Number.isFinite(num) && num >= 0) resetSeconds = num;
      }
    }

    let limit: number | null = null;
    let windowSeconds: number | null = null;
    if (policyRaw) {
      for (const seg of policyRaw.split(";").map((s) => s.trim()).slice(1)) {
        const [k, v] = seg.split("=");
        if (k === "q" && v !== undefined) {
          const num = Number(v);
          if (Number.isFinite(num) && num > 0) limit = num;
        } else if (k === "w" && v !== undefined) {
          const num = Number(v);
          if (Number.isFinite(num) && num > 0) windowSeconds = num;
        }
      }
    }

    if (remaining !== null || limit !== null) {
      return { name, remaining, limit, resetSeconds, windowSeconds };
    }
  }

  const xRemaining = headers.get("x-ratelimit-remaining");
  const xLimit = headers.get("x-ratelimit-limit");
  const xReset = headers.get("x-ratelimit-reset");
  if (xRemaining !== null || xLimit !== null) {
    const remaining = xRemaining !== null ? Number(xRemaining) : null;
    const limit = xLimit !== null ? Number(xLimit) : null;
    const resetSeconds = xReset !== null ? Number(xReset) : null;
    return {
      name: "api",
      remaining:
        remaining !== null && Number.isFinite(remaining) ? remaining : null,
      limit: limit !== null && Number.isFinite(limit) ? limit : null,
      resetSeconds:
        resetSeconds !== null && Number.isFinite(resetSeconds)
          ? resetSeconds
          : null,
      windowSeconds: null,
    };
  }

  return null;
}

async function readHfErrorMessage(
  res: Response,
  fallback: string
): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown; message?: unknown };
    if (typeof data?.error === "string" && data.error.trim()) {
      return data.error.trim();
    }
    if (typeof data?.message === "string" && data.message.trim()) {
      return data.message.trim();
    }
  } catch {
    // Ignore JSON parse failure
  }
  return `${fallback} (${res.status})`;
}

export async function renameUserDataset(
  accessToken: string,
  username: string,
  rawFromRepoId: string,
  rawNewName: string
): Promise<{ fromRepoId: string; toRepoId: string; name: string }> {
  const fromRepoId = validateOwnedRepoId(username, rawFromRepoId);
  const toRepoId = validateOwnedRepoId(username, rawNewName);

  if (fromRepoId === toRepoId) {
    throw new Error("El nuevo nombre debe ser diferente al actual.");
  }

  const res = await fetch("https://huggingface.co/api/repos/move", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      fromRepo: fromRepoId,
      toRepo: toRepoId,
      type: "dataset",
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    throw new Error(
      await readHfErrorMessage(
        res,
        "No se pudo renombrar el repositorio en Hugging Face"
      )
    );
  }

  const slug = toRepoId.split("/").slice(1).join("/");
  return { fromRepoId, toRepoId, name: slug };
}

export async function updateDatasetVisibility(
  accessToken: string,
  username: string,
  rawRepoId: string,
  isPrivate: boolean
): Promise<{ repoId: string; private: boolean }> {
  const repoId = validateOwnedRepoId(username, rawRepoId);
  const res = await fetch(
    `https://huggingface.co/api/datasets/${repoId}/settings`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ private: isPrivate }),
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    }
  );

  if (!res.ok) {
    throw new Error(
      await readHfErrorMessage(
        res,
        "No se pudo actualizar la visibilidad del dataset"
      )
    );
  }

  return { repoId, private: isPrivate };
}

interface HfCommitApiItem {
  id?: unknown;
  title?: unknown;
  date?: unknown;
  authors?: Array<{ user?: unknown }>;
}

export async function getHfApiUsage(
  accessToken: string,
  username: string,
  rawRepoId: string,
  nowMs = Date.now()
): Promise<HfApiUsageInfo> {
  const repoId = validateOwnedRepoId(username, rawRepoId);
  const windowMs = 60 * 60 * 1000;
  const cutoffMs = nowMs - windowMs;

  let nextUrl: string | null =
    `https://huggingface.co/api/datasets/${repoId}/commits/main?limit=100`;
  const maxPages = 3;
  const recentCommits: HfRecentCommit[] = [];
  let commitsUsedLastHour = 0;
  let oldestInWindowMs: number | null = null;
  let apiRateLimit: HfRateLimitBucket | null = null;

  for (let page = 0; page < maxPages && nextUrl; page += 1) {
    const res = await fetch(nextUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });

    const parsedBucket = parseRateLimitHeaders(res.headers);
    if (parsedBucket) {
      apiRateLimit = parsedBucket;
    }

    if (res.status === 404) {
      break;
    }
    if (!res.ok) {
      throw new Error(
        await readHfErrorMessage(
          res,
          "No se pudo consultar el historial de commits"
        )
      );
    }

    const payload: unknown = await res.json();
    if (!Array.isArray(payload) || payload.length === 0) {
      break;
    }

    let hitOlderThanWindow = false;
    for (const rawItem of payload as HfCommitApiItem[]) {
      const dateStr = typeof rawItem?.date === "string" ? rawItem.date : "";
      const commitMs = Date.parse(dateStr);
      const oid = typeof rawItem?.id === "string" ? rawItem.id : "";
      const title =
        typeof rawItem?.title === "string" ? rawItem.title : "Commit";
      const author =
        Array.isArray(rawItem?.authors) &&
        typeof rawItem.authors[0]?.user === "string"
          ? rawItem.authors[0].user
          : undefined;

      if (recentCommits.length < 10 && oid && dateStr) {
        recentCommits.push({ oid, title, date: dateStr, author });
      }

      if (Number.isFinite(commitMs)) {
        if (commitMs >= cutoffMs && commitMs <= nowMs + 60_000) {
          commitsUsedLastHour += 1;
          if (oldestInWindowMs === null || commitMs < oldestInWindowMs) {
            oldestInWindowMs = commitMs;
          }
        } else if (commitMs < cutoffMs) {
          hitOlderThanWindow = true;
        }
      }
    }

    if (hitOlderThanWindow) {
      break;
    }
    nextUrl = parseNextLinkHeader(res.headers.get("link"));
  }

  const commitsRemaining = Math.max(
    0,
    HF_HOURLY_COMMIT_LIMIT - commitsUsedLastHour
  );
  const oldestCommitInWindowAt =
    oldestInWindowMs !== null ? new Date(oldestInWindowMs).toISOString() : null;
  const nextSlotReleaseAt =
    oldestInWindowMs !== null
      ? new Date(oldestInWindowMs + windowMs).toISOString()
      : null;

  return {
    repoId,
    commitsLimitPerHour: HF_HOURLY_COMMIT_LIMIT,
    commitsUsedLastHour,
    commitsRemaining,
    windowMinutes: 60,
    oldestCommitInWindowAt,
    nextSlotReleaseAt,
    recentCommits,
    apiRateLimit,
    fetchedAt: new Date(nowMs).toISOString(),
  };
}

export type LfsUploadPartTarget =
  | {
      status: "already_uploaded";
      oid: string;
    }
  | {
      status: "basic";
      oid: string;
      putUrl: string;
      headers: Record<string, string>;
      expiresIn?: number;
    }
  | {
      status: "multipart";
      oid: string;
      chunkSize: number;
      completeUrl: string;
      parts: Array<{ partNumber: number; putUrl: string }>;
      expiresIn?: number;
    };

function assertHttpsUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("URL de almacenamiento inválida (se requiere HTTPS).");
  }
  return parsed.toString();
}

function sanitizePresignedPutHeaders(
  rawHeaders: Record<string, string> | undefined
): Record<string, string> {
  if (!rawHeaders) return {};
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    const lower = key.toLowerCase();
    if (lower === "authorization" || lower === "cookie" || lower === "host") {
      continue;
    }
    if (typeof value === "string" && value.length > 0) {
      safe[key] = value;
    }
  }
  return safe;
}

export async function requestLfsUploadUrls(
  accessToken: string,
  repoId: string,
  objects: Array<{ oid: string; size: number }>
): Promise<LfsUploadPartTarget[]> {
  if (objects.length === 0) return [];

  const res = await fetch(
    `https://huggingface.co/datasets/${repoId}.git/info/lfs/objects/batch`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.git-lfs+json",
        "Content-Type": "application/vnd.git-lfs+json",
      },
      body: JSON.stringify({
        operation: "upload",
        transfers: ["basic", "multipart"],
        hash_algo: "sha_256",
        ref: { name: "main" },
        objects,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    }
  );

  if (!res.ok) {
    throw new Error(
      await readHfErrorMessage(
        res,
        "No se pudieron obtener las URLs de subida directa a Hugging Face"
      )
    );
  }

  const data = (await res.json()) as {
    objects?: Array<{
      oid: string;
      size: number;
      error?: { code: number; message: string };
      actions?: {
        upload?: {
          href: string;
          header?: Record<string, string>;
          expires_in?: number;
        };
      };
    }>;
  };

  const results: LfsUploadPartTarget[] = [];
  for (const obj of data.objects ?? []) {
    if (obj.error) {
      throw new Error(
        obj.error.message || `Error LFS al preparar subida (${obj.error.code})`
      );
    }
    const upload = obj.actions?.upload;
    if (!upload) {
      results.push({ status: "already_uploaded", oid: obj.oid });
      continue;
    }

    const header = upload.header ?? {};
    if (header.chunk_size) {
      const chunkSize = Number.parseInt(header.chunk_size, 10);
      if (!Number.isFinite(chunkSize) || chunkSize <= 0) {
        throw new Error("Respuesta multipart LFS inválida (chunk_size).");
      }
      const parts = Object.keys(header)
        .filter((k) => /^\d+$/.test(k))
        .sort((a, b) => Number(a) - Number(b))
        .map((k) => ({
          partNumber: Number(k),
          putUrl: assertHttpsUrl(header[k]),
        }));

      results.push({
        status: "multipart",
        oid: obj.oid,
        chunkSize,
        completeUrl: assertHttpsUrl(upload.href),
        parts,
        expiresIn: upload.expires_in,
      });
    } else {
      results.push({
        status: "basic",
        oid: obj.oid,
        putUrl: assertHttpsUrl(upload.href),
        headers: sanitizePresignedPutHeaders(header),
        expiresIn: upload.expires_in,
      });
    }
  }

  return results;
}

export async function completeLfsMultipartUpload(
  completeUrl: string,
  oid: string,
  parts: Array<{ partNumber: number; etag: string }>
): Promise<void> {
  const parsed = new URL(completeUrl);
  if (parsed.protocol !== "https:" || parsed.hostname !== "huggingface.co") {
    throw new Error("URL de finalización multipart inválida.");
  }

  const res = await fetch(parsed.toString(), {
    method: "POST",
    headers: {
      Accept: "application/vnd.git-lfs+json",
      "Content-Type": "application/vnd.git-lfs+json",
    },
    body: JSON.stringify({ oid, parts }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    throw new Error(
      await readHfErrorMessage(
        res,
        "No se pudo completar la subida multiparte en Hugging Face"
      )
    );
  }
}

export async function commitLfsFiles(
  accessToken: string,
  repoId: string,
  files: Array<{ path: string; oid: string; size: number }>,
  commitTitle: string
): Promise<{ commitOid?: string }> {
  if (files.length === 0) {
    throw new Error("No hay archivos LFS para confirmar.");
  }

  return uploadSemaphore.run(async () => {
    const lines = [
      JSON.stringify({
        key: "header",
        value: { summary: commitTitle },
      }),
      ...files.map((f) =>
        JSON.stringify({
          key: "lfsFile",
          value: {
            path: f.path,
            algo: "sha256",
            size: f.size,
            oid: f.oid,
          },
        })
      ),
    ];

    const res = await fetch(
      `https://huggingface.co/api/datasets/${repoId}/commit/main`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/x-ndjson",
        },
        body: lines.join("\n"),
        cache: "no-store",
        signal: AbortSignal.timeout(30_000),
      }
    );

    if (!res.ok) {
      throw new Error(
        await readHfErrorMessage(
          res,
          "No se pudo registrar el commit de archivos en Hugging Face"
        )
      );
    }

    const data = (await res.json().catch(() => ({}))) as { commitOid?: string };
    return { commitOid: data.commitOid };
  });
}

export async function requestLfsDownloadUrls(
  accessToken: string,
  repoId: string,
  objects: Array<{ oid: string; size: number }>
): Promise<Array<{ oid: string; downloadUrl: string; expiresIn?: number }>> {
  if (objects.length === 0) return [];

  const res = await fetch(
    `https://huggingface.co/datasets/${repoId}.git/info/lfs/objects/batch`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.git-lfs+json",
        "Content-Type": "application/vnd.git-lfs+json",
      },
      body: JSON.stringify({
        operation: "download",
        transfers: ["basic"],
        hash_algo: "sha_256",
        ref: { name: "main" },
        objects,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    }
  );

  if (!res.ok) {
    throw new Error(
      await readHfErrorMessage(
        res,
        "No se pudieron obtener las URLs de descarga directa"
      )
    );
  }

  const data = (await res.json()) as {
    objects?: Array<{
      oid: string;
      error?: { code: number; message: string };
      actions?: {
        download?: { href: string; expires_in?: number };
      };
    }>;
  };

  return (data.objects ?? []).map((obj) => {
    if (obj.error) {
      throw new Error(
        obj.error.message || `Error LFS al preparar descarga (${obj.error.code})`
      );
    }
    const href = obj.actions?.download?.href;
    if (!href) {
      throw new Error(`Falta URL de descarga para el objeto ${obj.oid}.`);
    }
    return {
      oid: obj.oid,
      downloadUrl: assertHttpsUrl(href),
      expiresIn: obj.actions?.download?.expires_in,
    };
  });
}

export async function resolveLegacyBlobDownloadUrl(
  accessToken: string,
  repoId: string,
  blobId: string
): Promise<{ mode: "redirect"; downloadUrl: string } | { mode: "proxy" }> {
  const url = `https://huggingface.co/datasets/${repoId}/resolve/main/blobs/${blobId}.enc`;
  const res = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Range: "bytes=0-0",
    },
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    if (location) {
      return { mode: "redirect", downloadUrl: assertHttpsUrl(location) };
    }
  }
  if (res.status === 404) {
    throw new Error("Archivo no encontrado en el repositorio");
  }
  return { mode: "proxy" };
}
