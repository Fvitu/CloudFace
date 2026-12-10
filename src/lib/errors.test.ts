import { describe, expect, it } from "vitest";
import { classifyError, getFriendlyErrorMessage } from "./errors";

describe("classifyError", () => {
  it("translates Hugging Face hourly commit rate limit into a friendly message without URLs or Request IDs", () => {
    const raw =
      "You have exceeded the rate limit for repository commit creation (128 per hour). You can retry this action in about 1 hour. To reduce the number of commits, you can upload entire folders at once using the Hub Python library: https://huggingface.co/docs/huggingface_hub/guides/upload#upload-a-folder or for large folders: https://huggingface.co/docs/huggingface_hub/guides/upload#upload-a-large-folder. To increase your rate limit for this action, you can upgrade to a paid plan at https://huggingface.co/pricing.. URL: https://huggingface.co/api/datasets/fedevitu/cloudface-vault/commit/main. Request ID: Root=1-6b10d65b-132c277b66ae27de12e4a847";

    const result = classifyError(new Error(raw), undefined, "es");

    expect(result.status).toBe(429);
    expect(result.code).toBe("RATE_LIMIT_COMMITS");
    expect(result.message).toBe(
      "Alcanzaste el límite de commits por hora en Hugging Face (128/h). Podés volver a intentarlo en aproximadamente 1 hora."
    );
    expect(result.message).not.toContain("https://");
    expect(result.message).not.toContain("Request ID");

    const enResult = classifyError(new Error(raw), undefined, "en");
    expect(enResult.message).toBe(
      "You reached the Hugging Face hourly commit limit (128/h). You can try again in about 1 hour."
    );
  });

  it("handles commit rate limit with plural minutes", () => {
    const raw =
      "You have exceeded the rate limit for repository commit creation (128 per hour). You can retry this action in about 15 minutes.";
    const result = classifyError(new Error(raw), undefined, "es");

    expect(result.status).toBe(429);
    expect(result.code).toBe("RATE_LIMIT_COMMITS");
    expect(result.message).toContain("aproximadamente 15 minutos");
  });

  it("handles general 429 rate limits", () => {
    const err = Object.assign(new Error("Too Many Requests"), {
      statusCode: 429,
    });
    const result = classifyError(err, undefined, "es");

    expect(result.status).toBe(429);
    expect(result.code).toBe("RATE_LIMIT");
    expect(result.message).toContain("Demasiadas solicitudes");
  });

  it("handles 401 unauthorized / invalid token errors", () => {
    const result = classifyError(new Error("Invalid username or password."), undefined, "es");
    expect(result.status).toBe(401);
    expect(result.code).toBe("UNAUTHORIZED");
    expect(result.message).toContain("token de Hugging Face");
  });

  it("handles 403 forbidden / insufficient write permissions", () => {
    const result = classifyError(
      new Error("You don't have the rights to create a commit on this repo."),
      undefined,
      "es"
    );
    expect(result.status).toBe(403);
    expect(result.code).toBe("FORBIDDEN");
    expect(result.message).toContain("permisos suficientes");
  });

  it("handles 404 not found errors", () => {
    const err = Object.assign(new Error("Repository not found"), {
      statusCode: 404,
    });
    const result = classifyError(err);
    expect(result.status).toBe(404);
    expect(result.code).toBe("NOT_FOUND");
  });

  it("handles 413 payload too large errors", () => {
    const result = classifyError(new Error("413 Payload Too Large"));
    expect(result.status).toBe(413);
    expect(result.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("handles timeouts and upstream 5xx errors", () => {
    const timeoutErr = new DOMException("The operation timed out.", "TimeoutError");
    const result = classifyError(timeoutErr);
    expect(result.status).toBe(504);
    expect(result.code).toBe("TIMEOUT");

    const badGateway = Object.assign(new Error("Bad Gateway"), {
      statusCode: 502,
    });
    expect(classifyError(badGateway).code).toBe("TIMEOUT");
  });

  it("handles network connectivity errors", () => {
    const result = classifyError(new TypeError("Failed to fetch"), undefined, "es");
    expect(result.status).toBe(503);
    expect(result.code).toBe("NETWORK");
    expect(result.message).toContain("Error de conexión");
  });

  it("handles Web Crypto OperationError", () => {
    const err = new DOMException("Cipher operation failed", "OperationError");
    const result = classifyError(err, undefined, "es");
    expect(result.code).toBe("CRYPTO");
    expect(result.message).toContain("No se pudo descifrar");
  });

  it("preserves clean Spanish domain validation messages", () => {
    const msg = "El nuevo nombre debe ser diferente al actual.";
    expect(getFriendlyErrorMessage(new Error(msg), "Fallback")).toBe(msg);
  });

  it("falls back on raw technical or English errors", () => {
    const fallback = "No se pudo sincronizar la bóveda.";
    expect(
      getFriendlyErrorMessage(
        new Error("HF datasets API error (500)"),
        fallback
      )
    ).toBe(fallback);

    expect(
      getFriendlyErrorMessage(
        new Error("Unexpected token < in JSON at position 0"),
        fallback
      )
    ).toBe(fallback);
  });
});
