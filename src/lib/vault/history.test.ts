import { describe, expect, it } from "vitest";
import {
  EMPTY_VAULT_HISTORY,
  popRedoEntry,
  popUndoEntry,
  pushHistoryEntry,
} from "./history";
import { VaultManifest } from "./types";

function makeManifest(updatedAt: string, folderNames: string[]): VaultManifest {
  return {
    canary: "CLOUDFACE_E2EE_V1",
    version: 1,
    updatedAt,
    folders: folderNames.map((name, idx) => ({
      id: `f-${idx}`,
      name,
      parentId: null,
      color: "#3B82F6",
      starred: false,
      trashed: false,
      createdAt: updatedAt,
      updatedAt,
    })),
    files: [],
  };
}

describe("vault undo/redo history", () => {
  it("pushes entries, undoes, redoes, and clears redo on new mutation", () => {
    const m0 = makeManifest("2026-01-01T00:00:00.000Z", []);
    const m1 = makeManifest("2026-01-01T00:01:00.000Z", ["Docs"]);
    const m2 = makeManifest("2026-01-01T00:02:00.000Z", ["Docs", "Fotos"]);

    let state = pushHistoryEntry(EMPTY_VAULT_HISTORY, {
      label: "crear carpeta",
      before: m0,
      after: m1,
    });
    state = pushHistoryEntry(state, {
      label: "crear carpeta",
      before: m1,
      after: m2,
    });

    expect(state.undoStack).toHaveLength(2);
    expect(state.redoStack).toHaveLength(0);

    const u1 = popUndoEntry(state);
    expect(u1.entry?.before.folders).toHaveLength(1);
    state = u1.nextState;
    expect(state.undoStack).toHaveLength(1);
    expect(state.redoStack).toHaveLength(1);

    const r1 = popRedoEntry(state);
    expect(r1.entry?.after.folders).toHaveLength(2);
    state = r1.nextState;
    expect(state.undoStack).toHaveLength(2);
    expect(state.redoStack).toHaveLength(0);

    // Undo once then push new action -> redoStack must clear
    state = popUndoEntry(state).nextState;
    expect(state.redoStack).toHaveLength(1);
    state = pushHistoryEntry(state, {
      label: "renombrar",
      before: m1,
      after: makeManifest("2026-01-01T00:03:00.000Z", ["Documentos"]),
    });
    expect(state.redoStack).toHaveLength(0);
    expect(state.undoStack).toHaveLength(2);
  });

  it("caps undo stack to maxEntries", () => {
    const base = makeManifest("2026-01-01T00:00:00.000Z", []);
    let state = EMPTY_VAULT_HISTORY;
    for (let i = 0; i < 5; i++) {
      state = pushHistoryEntry(
        state,
        { label: `step-${i}`, before: base, after: base },
        3
      );
    }
    expect(state.undoStack.map((e) => e.label)).toEqual([
      "step-2",
      "step-3",
      "step-4",
    ]);
  });
});
