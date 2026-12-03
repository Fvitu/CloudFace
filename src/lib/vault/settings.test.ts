import { describe, expect, it } from "vitest";
import {
  AppSettingsSchema,
  DEFAULT_APP_SETTINGS,
  formatCommitTitle,
} from "./settings";

describe("AppSettingsSchema", () => {
  it("provides valid defaults when parsing an empty object", () => {
    const parsed = AppSettingsSchema.parse({});
    expect(parsed).toEqual(DEFAULT_APP_SETTINGS);
    expect(parsed.commitMessages.mode).toBe("descriptive");
    expect(parsed.commitMessages.prefix).toBe("CloudFace");
    expect(parsed.quotas.storageWarningThresholdPct).toBe(85);
    expect(parsed.quotas.commitWarningRemaining).toBe(20);
    expect(parsed.explorer.previewCacheMaxMb).toBe(150);
  });

  it("rejects out-of-range quota thresholds", () => {
    const invalid = AppSettingsSchema.safeParse({
      quotas: {
        storageWarningThresholdPct: 120,
        commitWarningRemaining: 20,
        customVaultQuotaGb: null,
      },
    });
    expect(invalid.success).toBe(false);
  });
});

describe("formatCommitTitle", () => {
  it("formats descriptive, minimal, and custom commit messages cleanly", () => {
    const descriptive = formatCommitTitle(
      DEFAULT_APP_SETTINGS,
      "create_folder"
    );
    expect(descriptive).toBe("CloudFace: create folder");

    const minimalSettings = {
      ...DEFAULT_APP_SETTINGS,
      commitMessages: {
        ...DEFAULT_APP_SETTINGS.commitMessages,
        mode: "minimal" as const,
        prefix: "Vault",
      },
    };
    expect(formatCommitTitle(minimalSettings, "create_folder")).toBe(
      "Vault: sync vault"
    );
    expect(formatCommitTitle(minimalSettings, "upload_blob", "abc")).toBe(
      "Vault: upload blob"
    );

    const customSettings = {
      ...DEFAULT_APP_SETTINGS,
      commitMessages: {
        mode: "custom" as const,
        prefix: "MyDrive",
        customSyncMessage: "encrypted snapshot",
      },
    };
    expect(formatCommitTitle(customSettings, "move_items")).toBe(
      "MyDrive: encrypted snapshot"
    );
  });

  it("clamps commit titles to 120 characters", () => {
    const longDetail = "x".repeat(200);
    const title = formatCommitTitle(
      DEFAULT_APP_SETTINGS,
      "upload_blob",
      longDetail
    );
    expect(title.length).toBe(120);
  });
});
