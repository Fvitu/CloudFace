import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createProgressAwareFetch,
  createUserDataset,
  deleteUserDataset,
  getHfAccountStorage,
  getHfApiUsage,
  HF_FREE_PRIVATE_QUOTA_BYTES,
  HF_HOURLY_COMMIT_LIMIT,
  HF_PRO_PRIVATE_QUOTA_BYTES,
  HF_PUBLIC_QUOTA_BYTES,
  listCloudFaceDatasets,
  parseNextLinkHeader,
  parseRateLimitHeaders,
  renameUserDataset,
  sumPrivateRepoStorage,
  updateDatasetVisibility,
  validateOwnedRepoId,
} from "./hf-client";

const { mockWhoAmI, mockFileExists, mockRepoExists, mockCreateRepo, mockDeleteRepo } =
  vi.hoisted(() => ({
    mockWhoAmI: vi.fn(),
    mockFileExists: vi.fn(),
    mockRepoExists: vi.fn(),
    mockCreateRepo: vi.fn(),
    mockDeleteRepo: vi.fn(),
  }));

vi.mock("@huggingface/hub", () => ({
  createRepo: mockCreateRepo,
  deleteFiles: vi.fn(),
  deleteRepo: mockDeleteRepo,
  downloadFile: vi.fn(),
  fileExists: mockFileExists,
  repoExists: mockRepoExists,
  uploadFiles: vi.fn(),
  whoAmI: mockWhoAmI,
}));

describe("sumPrivateRepoStorage", () => {
  it("sums usedStorage only for private repositories with valid numeric sizes", () => {
    const result = sumPrivateRepoStorage([
      { private: true, usedStorage: 1024 },
      { private: false, usedStorage: 999999 },
      { private: true, usedStorage: 2048 },
      { private: true, usedStorage: -10 },
      { private: true },
    ]);

    expect(result).toEqual({
      usedBytes: 3072,
      privateCount: 4,
    });
  });
});

describe("parseNextLinkHeader", () => {
  it("extracts valid huggingface.co API next link and ignores untrusted origins", () => {
    expect(
      parseNextLinkHeader(
        '<https://huggingface.co/api/datasets?cursor=abc>; rel="next"'
      )
    ).toBe("https://huggingface.co/api/datasets?cursor=abc");

    expect(
      parseNextLinkHeader('<https://evil.example.com/api/datasets>; rel="next"')
    ).toBeNull();

    expect(parseNextLinkHeader(null)).toBeNull();
  });
});

describe("getHfAccountStorage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mockWhoAmI.mockReset();
  });

  it("aggregates private storage across datasets, models, and spaces with 100GB free quota", async () => {
    mockWhoAmI.mockResolvedValue({ type: "user", name: "alice", isPro: false });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes("/api/datasets/alice/ds1")) {
          return new Response(
            JSON.stringify({ private: true, usedStorage: 5_000_000_000 }),
            { status: 200 }
          );
        }
        if (url.includes("/api/datasets")) {
          return new Response(
            JSON.stringify([
              { id: "alice/ds1", private: true },
              { id: "alice/ds2", private: false },
            ]),
            { status: 200 }
          );
        }
        if (url.includes("/api/models/alice/m1")) {
          return new Response(
            JSON.stringify({ usedStorage: 2_500_000_000 }),
            { status: 200 }
          );
        }
        if (url.includes("/api/models")) {
          return new Response(
            JSON.stringify([{ id: "alice/m1", private: true }]),
            { status: 200 }
          );
        }
        if (url.includes("/api/spaces/alice/s1")) {
          return new Response(
            JSON.stringify({ usedStorage: 500_000_000 }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify([{ id: "alice/s1", private: true }]),
          { status: 200 }
        );
      });

    const info = await getHfAccountStorage(
      "hf_testtoken123456",
      "alice",
      "alice/ds1"
    );

    expect(fetchSpy).toHaveBeenCalled();
    expect(info.activeRepoPrivate).toBe(true);
    expect(info.activeRepoUsedBytes).toBe(5_000_000_000);
    expect(info.privateUsedBytes).toBe(8_000_000_000);
    expect(info.publicUsedBytes).toBe(0);
    expect(info.privateRepoCount).toBe(3);
    expect(info.publicDatasetCount).toBe(1);
    expect(info.isPro).toBe(false);
    expect(info.quotaBytes).toBe(HF_FREE_PRIVATE_QUOTA_BYTES);
    expect(info.remainingBytes).toBe(
      HF_FREE_PRIVATE_QUOTA_BYTES - 8_000_000_000
    );
  });

  it("uses 6.9TB quota and sums public datasets when active repo is public", async () => {
    mockWhoAmI.mockResolvedValue({ type: "user", name: "alice", isPro: false });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/datasets/alice/pub1")) {
        return new Response(
          JSON.stringify({ private: false, usedStorage: 12_000_000_000 }),
          { status: 200 }
        );
      }
      if (url.includes("/api/datasets/alice/pub2")) {
        return new Response(
          JSON.stringify({ private: false, usedStorage: 8_000_000_000 }),
          { status: 200 }
        );
      }
      if (url.includes("/api/datasets/alice/priv1")) {
        return new Response(
          JSON.stringify({ private: true, usedStorage: 1_000_000_000 }),
          { status: 200 }
        );
      }
      if (url.includes("/api/datasets")) {
        return new Response(
          JSON.stringify([
            { id: "alice/pub1", private: false },
            { id: "alice/pub2", private: false },
            { id: "alice/priv1", private: true },
          ]),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const info = await getHfAccountStorage(
      "hf_testtoken123456",
      "alice",
      "alice/pub1"
    );

    expect(info.activeRepoPrivate).toBe(false);
    expect(info.activeRepoUsedBytes).toBe(12_000_000_000);
    expect(info.usedBytes).toBe(20_000_000_000);
    expect(info.publicUsedBytes).toBe(20_000_000_000);
    expect(info.publicDatasetCount).toBe(2);
    expect(info.quotaBytes).toBe(HF_PUBLIC_QUOTA_BYTES);
    expect(info.remainingBytes).toBe(HF_PUBLIC_QUOTA_BYTES - 20_000_000_000);
  });

  it("uses 1TB quota when user is Pro", async () => {
    mockWhoAmI.mockResolvedValue({ type: "user", name: "prouser", isPro: true });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("?expand[]=private&expand[]=usedStorage")) {
        return new Response(
          JSON.stringify({ private: true, usedStorage: 1024 }),
          { status: 200 }
        );
      }
      if (url.includes("?expand[]=usedStorage")) {
        return new Response(JSON.stringify({ usedStorage: 1024 }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify([{ id: "prouser/repo", private: true }]),
        { status: 200 }
      );
    });

    const info = await getHfAccountStorage(
      "hf_testtoken123456",
      "prouser",
      "prouser/repo"
    );

    expect(info.isPro).toBe(true);
    expect(info.quotaBytes).toBe(HF_PRO_PRIVATE_QUOTA_BYTES);
    expect(info.privateUsedBytes).toBe(3072);
  });
});

describe("validateOwnedRepoId", () => {
  it("normalizes slug and rejects other users or invalid characters", () => {
    expect(validateOwnedRepoId("alice", "my-vault")).toBe("alice/my-vault");
    expect(validateOwnedRepoId("alice", "alice/my-vault")).toBe(
      "alice/my-vault"
    );
    expect(() => validateOwnedRepoId("alice", "bob/my-vault")).toThrow();
    expect(() => validateOwnedRepoId("alice", "bad name!")).toThrow();
  });
});

describe("listCloudFaceDatasets", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mockFileExists.mockReset();
  });

  it("filters to only datasets containing vault.meta.json", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/datasets/alice/cf-private")) {
        return new Response(JSON.stringify({ usedStorage: 4096 }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify([
          {
            id: "alice/cf-private",
            private: true,
            lastModified: "2026-12-01T10:00:00Z",
          },
          {
            id: "alice/ml-corpus",
            private: false,
            lastModified: "2026-12-02T10:00:00Z",
          },
        ]),
        { status: 200 }
      );
    });

    mockFileExists.mockImplementation(async ({ repo }) => {
      return repo.name === "alice/cf-private";
    });

    const list = await listCloudFaceDatasets("hf_testtoken123456", "alice");
    expect(list).toEqual([
      {
        id: "alice/cf-private",
        name: "cf-private",
        private: true,
        usedBytes: 4096,
        updatedAt: "2026-12-01T10:00:00Z",
      },
    ]);
  });
});

describe("createUserDataset", () => {
  afterEach(() => {
    mockRepoExists.mockReset();
    mockCreateRepo.mockReset();
  });

  it("creates a public or private dataset and rejects duplicates", async () => {
    mockRepoExists.mockResolvedValueOnce(false);
    mockCreateRepo.mockResolvedValueOnce({ repoUrl: "https://hf.co", id: "1" });

    const ds = await createUserDataset(
      "hf_testtoken123456",
      "alice",
      "shared-pub",
      false
    );
    expect(ds.id).toBe("alice/shared-pub");
    expect(ds.private).toBe(false);
    expect(mockCreateRepo).toHaveBeenCalledWith({
      repo: { type: "dataset", name: "alice/shared-pub" },
      accessToken: "hf_testtoken123456",
      visibility: "public",
    });

    mockRepoExists.mockResolvedValueOnce(true);
    await expect(
      createUserDataset("hf_testtoken123456", "alice", "shared-pub", true)
    ).rejects.toThrow("Ya existe un dataset");
  });
});

describe("deleteUserDataset", () => {
  afterEach(() => {
    mockDeleteRepo.mockReset();
  });

  it("deletes an owned dataset and rejects foreign repos", async () => {
    mockDeleteRepo.mockResolvedValueOnce(undefined);

    const deleted = await deleteUserDataset(
      "hf_testtoken123456",
      "alice",
      "alice/old-vault"
    );
    expect(deleted).toBe("alice/old-vault");
    expect(mockDeleteRepo).toHaveBeenCalledWith({
      repo: { type: "dataset", name: "alice/old-vault" },
      accessToken: "hf_testtoken123456",
    });

    await expect(
      deleteUserDataset("hf_testtoken123456", "alice", "bob/other-vault")
    ).rejects.toThrow("El repositorio debe pertenecer a tu cuenta");
  });
});

describe("parseRateLimitHeaders", () => {
  it("parses IETF RateLimit and RateLimit-Policy headers", () => {
    const headers = new Headers({
      RateLimit: '"api";r=412;t=180',
      "RateLimit-Policy": '"api";q=500;w=300',
    });
    expect(parseRateLimitHeaders(headers)).toEqual({
      name: "api",
      remaining: 412,
      limit: 500,
      resetSeconds: 180,
      windowSeconds: 300,
    });
  });

  it("returns null when no rate limit headers exist", () => {
    expect(parseRateLimitHeaders(new Headers())).toBeNull();
  });
});

describe("renameUserDataset & updateDatasetVisibility", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("calls HF /api/repos/move for owned datasets", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const result = await renameUserDataset(
      "hf_testtoken123456",
      "alice",
      "alice/old-name",
      "new-name"
    );

    expect(result).toEqual({
      fromRepoId: "alice/old-name",
      toRepoId: "alice/new-name",
      name: "new-name",
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://huggingface.co/api/repos/move",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          fromRepo: "alice/old-name",
          toRepo: "alice/new-name",
          type: "dataset",
        }),
      })
    );
  });

  it("updates dataset visibility via settings endpoint", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const result = await updateDatasetVisibility(
      "hf_testtoken123456",
      "alice",
      "alice/my-vault",
      false
    );

    expect(result).toEqual({ repoId: "alice/my-vault", private: false });
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://huggingface.co/api/datasets/alice/my-vault/settings",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ private: false }),
      })
    );
  });
});

describe("getHfApiUsage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("counts commits within the last hour out of 128 and computes next slot release", async () => {
    const nowMs = Date.parse("2026-12-03T15:00:00.000Z");
    const commits = [
      {
        id: "aaaa111",
        title: "CloudFace: add file",
        date: "2026-12-03T14:50:00.000Z",
        authors: [{ user: "alice" }],
      },
      {
        id: "bbbb222",
        title: "CloudFace: create folder",
        date: "2026-12-03T14:15:00.000Z",
        authors: [{ user: "alice" }],
      },
      {
        id: "cccc333",
        title: "CloudFace: older commit",
        date: "2026-12-03T13:30:00.000Z",
        authors: [{ user: "alice" }],
      },
    ];

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify(commits), {
        status: 200,
        headers: {
          RateLimit: '"api";r=495;t=240',
          "RateLimit-Policy": '"api";q=500;w=300',
        },
      })
    );

    const usage = await getHfApiUsage(
      "hf_testtoken123456",
      "alice",
      "alice/my-vault",
      nowMs
    );

    expect(usage.commitsLimitPerHour).toBe(HF_HOURLY_COMMIT_LIMIT);
    expect(usage.commitsUsedLastHour).toBe(2);
    expect(usage.commitsRemaining).toBe(126);
    expect(usage.oldestCommitInWindowAt).toBe("2026-12-03T14:15:00.000Z");
    expect(usage.nextSlotReleaseAt).toBe("2026-12-03T15:15:00.000Z");
    expect(usage.recentCommits).toHaveLength(3);
    expect(usage.apiRateLimit?.remaining).toBe(495);
  });
});

describe("createProgressAwareFetch", () => {
  it("streams Blob bodies in chunks, sets content-length, and reports incremental progress", async () => {
    const payload = new Uint8Array(150 * 1024); // > 2 x 64 KiB chunks
    const progressEvents: number[] = [];
    let receivedLength = 0;
    let contentLengthHeader: string | null = null;

    const mockBaseFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      contentLengthHeader = new Headers(init?.headers).get("content-length");
      const reader = (init?.body as ReadableStream<Uint8Array>).getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) receivedLength += value.byteLength;
      }
      return new Response("ok", { status: 200 });
    });

    const wrappedFetch = createProgressAwareFetch(mockBaseFetch as unknown as typeof fetch);
    await wrappedFetch("https://huggingface.co/upload", {
      method: "PUT",
      body: new Blob([payload]),
      progressHint: {
        progressCallback: (p: number) => progressEvents.push(p),
      },
    } as RequestInit);

    expect(contentLengthHeader).toBe(String(payload.byteLength));
    expect(receivedLength).toBe(payload.byteLength);
    expect(progressEvents.length).toBeGreaterThanOrEqual(3);
    expect(progressEvents[0]).toBeGreaterThan(0);
    expect(progressEvents[0]).toBeLessThan(1);
    expect(progressEvents[progressEvents.length - 1]).toBe(0.999);
  });

  it("aggregates multipart upload progress across parts", async () => {
    const partBytes = new Uint8Array(32 * 1024);
    const progressEvents: number[] = [];
    const sharedCallback = (p: number) => progressEvents.push(p);

    const mockBaseFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const reader = (init?.body as ReadableStream<Uint8Array>).getReader();
      while (!(await reader.read()).done) {
        // drain
      }
      return new Response("ok", { status: 200 });
    });

    const wrappedFetch = createProgressAwareFetch(mockBaseFetch as unknown as typeof fetch);

    await wrappedFetch("https://huggingface.co/part1", {
      method: "PUT",
      body: new Blob([partBytes]),
      progressHint: { progressCallback: sharedCallback, part: 1, numParts: 2 },
    } as RequestInit);

    expect(progressEvents[progressEvents.length - 1]).toBeCloseTo(0.4995, 3);

    await wrappedFetch("https://huggingface.co/part2", {
      method: "PUT",
      body: new Blob([partBytes]),
      progressHint: { progressCallback: sharedCallback, part: 2, numParts: 2 },
    } as RequestInit);

    expect(progressEvents[progressEvents.length - 1]).toBe(0.999);
  });
});
