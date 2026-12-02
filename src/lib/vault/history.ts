import { VaultManifest } from "./types";

export const MAX_HISTORY_ENTRIES = 50;

export interface VaultHistoryEntry {
  label: string;
  before: VaultManifest;
  after: VaultManifest;
}

export interface VaultHistoryState {
  undoStack: VaultHistoryEntry[];
  redoStack: VaultHistoryEntry[];
}

export const EMPTY_VAULT_HISTORY: VaultHistoryState = {
  undoStack: [],
  redoStack: [],
};

/**
 * Records a reversible manifest transition and clears the redo stack.
 */
export function pushHistoryEntry(
  state: VaultHistoryState,
  entry: VaultHistoryEntry,
  maxEntries: number = MAX_HISTORY_ENTRIES
): VaultHistoryState {
  const nextUndo = [...state.undoStack, entry];
  if (nextUndo.length > maxEntries) {
    nextUndo.splice(0, nextUndo.length - maxEntries);
  }
  return {
    undoStack: nextUndo,
    redoStack: [],
  };
}

/**
 * Pops the most recent entry from the undo stack and moves it to the redo stack.
 */
export function popUndoEntry(state: VaultHistoryState): {
  entry: VaultHistoryEntry | null;
  nextState: VaultHistoryState;
} {
  if (state.undoStack.length === 0) {
    return { entry: null, nextState: state };
  }
  const entry = state.undoStack[state.undoStack.length - 1];
  return {
    entry,
    nextState: {
      undoStack: state.undoStack.slice(0, -1),
      redoStack: [...state.redoStack, entry],
    },
  };
}

/**
 * Pops the most recent entry from the redo stack and moves it back to the undo stack.
 */
export function popRedoEntry(state: VaultHistoryState): {
  entry: VaultHistoryEntry | null;
  nextState: VaultHistoryState;
} {
  if (state.redoStack.length === 0) {
    return { entry: null, nextState: state };
  }
  const entry = state.redoStack[state.redoStack.length - 1];
  return {
    entry,
    nextState: {
      undoStack: [...state.undoStack, entry],
      redoStack: state.redoStack.slice(0, -1),
    },
  };
}
