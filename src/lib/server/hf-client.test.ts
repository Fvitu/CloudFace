import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createUserDataset,
  deleteUserDataset,
  getHfAccountStorage,
  HF_FREE_PRIVATE_QUOTA_BYTES,
  HF_PRO_PRIVATE_QUOTA_BYTES,
  HF_PUBLIC_QUOTA_BYTES,
  listCloudFaceDatasets,
  parseNextLinkHeader,
  sumPrivateRepoStorage,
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
