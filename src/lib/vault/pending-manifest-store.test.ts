import { describe, expect, it } from "vitest";
import { evaluatePendingManifestRestore } from "./pending-manifest-store";
import type { VaultManifest } from "./types";

function makeManifest(overrides: Partial<VaultManifest> = {}): VaultManifest {
  return {
    version: 1,
    canary: "CLOUDFACE_E2EE_V1",
    seq: 5,
    folders: [],
    files: [],
    updatedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

describe("evaluatePendingManifestRestore", () => {
  it("restores pending changes when remote manifest has not changed since the interrupted session", () => {
    const remote = makeManifest({ seq: 5, updatedAt: "2026-12-09T10:00:00.000Z" });
    const pendingManifest = makeManifest({
      seq: 6,
      updatedAt: "2026-12-09T10:01:00.000Z",
      folders: [
        {
          id: "f1",
          name: "Renombrada",
          parentId: null,
          color: "blue",
          starred: false,
          trashed: false,
          createdAt: "2026-12-09T09:00:00.000Z",
          updatedAt: "2026-12-09T10:01:00.000Z",
        },
      ],
    });

    const decision = evaluatePendingManifestRestore(
      remote,
      {
        baseSyncedSeq: 5,
        baseUpdatedAt: "2026-12-09T10:00:00.000Z",
      },
      pendingManifest
    );

    expect(decision.action).toBe("restore");
    if (decision.action === "restore") {
      expect(decision.manifestToPersist.seq).toBe(6);
      expect(decision.manifestToPersist.folders).toHaveLength(1);
      expect(decision.manifestToPersist.folders[0]?.name).toBe("Renombrada");
    }
  });

  it("detects already_synced when the pending commit actually succeeded before the tab closed", () => {
    const pendingManifest = makeManifest({
      seq: 6,
      updatedAt: "2026-12-09T10:01:00.000Z",
    });
    const remote = makeManifest({
      seq: 6,
      updatedAt: "2026-12-09T10:01:00.000Z",
    });

    const decision = evaluatePendingManifestRestore(
      remote,
      {
        baseSyncedSeq: 5,
        baseUpdatedAt: "2026-12-09T10:00:00.000Z",
      },
      pendingManifest
    );

    expect(decision).toEqual({ action: "already_synced" });
  });

  it("discards pending changes when remote seq increased externally", () => {
    const remote = makeManifest({
      seq: 6,
      updatedAt: "2026-12-09T10:05:00.000Z",
    });
    const pendingManifest = makeManifest({
      seq: 6,
      updatedAt: "2026-12-09T10:01:00.000Z",
    });

    const decision = evaluatePendingManifestRestore(
      remote,
      {
        baseSyncedSeq: 5,
        baseUpdatedAt: "2026-12-09T10:00:00.000Z",
      },
      pendingManifest
    );

    expect(decision).toEqual({ action: "conflict_external" });
  });

  it("discards pending changes when remote updatedAt changed externally even with matching legacy seq", () => {
    const remote = makeManifest({
      seq: undefined,
      updatedAt: "2026-12-09T10:05:00.000Z",
    });
    const pendingManifest = makeManifest({
      seq: 1,
      updatedAt: "2026-12-09T10:01:00.000Z",
    });

    const decision = evaluatePendingManifestRestore(
      remote,
      {
        baseSyncedSeq: 0,
        baseUpdatedAt: "2026-12-09T10:00:00.000Z",
      },
      pendingManifest
    );

    expect(decision).toEqual({ action: "conflict_external" });
  });
});
