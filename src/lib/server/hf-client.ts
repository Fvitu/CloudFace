import {
  createRepo,
  deleteFiles,
  downloadFile,
  repoExists,
  uploadFiles,
  whoAmI,
} from "@huggingface/hub";
import { REPO_NAME_REGEX, type HfAccountStorageInfo } from "@/lib/vault/types";

export async function verifyAndPrepareRepo(
  accessToken: string,
  rawRepoName: string
): Promise<{ username: string; repoId: string; isNewRepo: boolean }> {
  const trimmedToken = accessToken.trim();
  if (!trimmedToken.startsWith("hf_") || trimmedToken.length < 16) {
    throw new Error("El token de Hugging Face debe comenzar con 'hf_'.");
  }

  const user = await whoAmI({ accessToken: trimmedToken });
  const username = user.name;
  if (!username) {
    throw new Error("No se pudo obtener el nombre de usuario de Hugging Face.");
  }

  let repoSlug = rawRepoName.trim();
  if (repoSlug.includes("/")) {
    const [owner, name] = repoSlug.split("/");
    if (owner !== username || !name) {
      throw new Error(
        `El repositorio debe pertenecer a tu cuenta (${username}/${name ?? ""}).`
      );
    }
    repoSlug = name;
  }

  if (!REPO_NAME_REGEX.test(repoSlug)) {
    throw new Error(
      "Nombre de repositorio inválido. Usa solo letras, números, puntos, guiones o guiones bajos."
    );
  }

  const repoId = `${username}/${repoSlug}`;
  const repo = { type: "dataset" as const, name: repoId };

  const exists = await repoExists({ repo, accessToken: trimmedToken });
  let isNewRepo = false;

  if (!exists) {
    await createRepo({
      repo,
      accessToken: trimmedToken,
      private: true,
    });
    isNewRepo = true;
  }

  return { username, repoId, isNewRepo };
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

export async function uploadRepoFiles(
  accessToken: string,
  repoId: string,
  files: Array<{ path: string; content: Blob }>,
  commitTitle: string
): Promise<void> {
  await uploadFiles({
    repo: { type: "dataset", name: repoId },
    accessToken,
    files,
    commitTitle,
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

interface HfRepoListEntry {
  id?: unknown;
  private?: unknown;
  usedStorage?: unknown;
  mainSize?: unknown;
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

async function fetchPrivateRepoStorageForType(
  accessToken: string,
  username: string,
  repoType: "datasets" | "models" | "spaces"
): Promise<{ usedBytes: number; privateCount: number }> {
  let nextUrl: string | null =
    `https://huggingface.co/api/${repoType}?author=${encodeURIComponent(username)}` +
    `&expand[]=private&limit=1000`;

  const privateRepoIds: string[] = [];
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

    for (const entry of data as HfRepoListEntry[]) {
      if (entry?.private === true && typeof entry.id === "string" && entry.id) {
        privateRepoIds.push(entry.id);
      }
    }
    nextUrl = parseNextLinkHeader(res.headers.get("link"));
  }

  if (privateRepoIds.length === 0) {
    return { usedBytes: 0, privateCount: 0 };
  }

  const sizes = await Promise.all(
    privateRepoIds.map((id) => fetchRepoUsedStorage(accessToken, repoType, id))
  );
  const totalUsedBytes = sizes.reduce((sum, s) => sum + s, 0);

  return { usedBytes: totalUsedBytes, privateCount: privateRepoIds.length };
}

export async function getHfAccountStorage(
  accessToken: string,
  username: string
): Promise<HfAccountStorageInfo> {
  const [whoAmIResult, datasetsResult, modelsResult, spacesResult] =
    await Promise.allSettled([
      whoAmI({ accessToken }),
      fetchPrivateRepoStorageForType(accessToken, username, "datasets"),
      fetchPrivateRepoStorageForType(accessToken, username, "models"),
      fetchPrivateRepoStorageForType(accessToken, username, "spaces"),
    ]);

  const isPro =
    whoAmIResult.status === "fulfilled" &&
    whoAmIResult.value.type === "user" &&
    whoAmIResult.value.isPro === true;

  const repoResults = [datasetsResult, modelsResult, spacesResult];
  const fulfilled = repoResults.filter(
    (
      r
    ): r is PromiseFulfilledResult<{ usedBytes: number; privateCount: number }> =>
      r.status === "fulfilled"
  );

  if (fulfilled.length === 0) {
    throw new Error("No se pudo consultar el uso de espacio en Hugging Face.");
  }

  const privateUsedBytes = fulfilled.reduce(
    (sum, r) => sum + r.value.usedBytes,
    0
  );
  const privateRepoCount = fulfilled.reduce(
    (sum, r) => sum + r.value.privateCount,
    0
  );
  const quotaBytes = isPro
    ? HF_PRO_PRIVATE_QUOTA_BYTES
    : HF_FREE_PRIVATE_QUOTA_BYTES;

  return {
    privateUsedBytes,
    quotaBytes,
    isPro,
    privateRepoCount,
    fetchedAt: new Date().toISOString(),
  };
}
