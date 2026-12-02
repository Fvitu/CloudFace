import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getHfAccountStorage,
  HF_FREE_PRIVATE_QUOTA_BYTES,
  HF_PRO_PRIVATE_QUOTA_BYTES,
  parseNextLinkHeader,
  sumPrivateRepoStorage,
} from "./hf-client";

const { mockWhoAmI } = vi.hoisted(() => ({
  mockWhoAmI: vi.fn(),
}));

vi.mock("@huggingface/hub", () => ({
  createRepo: vi.fn(),
  deleteFiles: vi.fn(),
  downloadFile: vi.fn(),
  repoExists: vi.fn(),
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
            JSON.stringify({ usedStorage: 5_000_000_000 }),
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

    const info = await getHfAccountStorage("hf_testtoken123456", "alice");

    expect(fetchSpy).toHaveBeenCalledTimes(6);
    expect(info.privateUsedBytes).toBe(8_000_000_000);
    expect(info.privateRepoCount).toBe(3);
    expect(info.isPro).toBe(false);
    expect(info.quotaBytes).toBe(HF_FREE_PRIVATE_QUOTA_BYTES);
  });

  it("uses 1TB quota when user is Pro", async () => {
    mockWhoAmI.mockResolvedValue({ type: "user", name: "prouser", isPro: true });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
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

    const info = await getHfAccountStorage("hf_testtoken123456", "prouser");

    expect(info.isPro).toBe(true);
    expect(info.quotaBytes).toBe(HF_PRO_PRIVATE_QUOTA_BYTES);
    expect(info.privateUsedBytes).toBe(3072);
  });
});
