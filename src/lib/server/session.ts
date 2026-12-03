import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cookies } from "next/headers";
import { z } from "zod";

const PROD_COOKIE_NAME = "__Host-cloudface_hf_session";
const LEGACY_COOKIE_NAME = "cloudface_hf_session";
const SESSION_AAD = Buffer.from("cloudface_hf_session_v1", "utf8");
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days
const SESSION_MAX_AGE_MS = SESSION_MAX_AGE_SECONDS * 1000;
const KEY_FILE = path.join(process.cwd(), ".cloudface.session.key");

function getActiveCookieName(): string {
  return process.env.NODE_ENV === "production"
    ? PROD_COOKIE_NAME
    : LEGACY_COOKIE_NAME;
}

const SessionPayloadSchema = z.object({
  token: z.string().min(10),
  username: z.string().min(1),
  repoId: z.string().min(3),
  iat: z.number(),
});

export type HfSessionPayload = z.infer<typeof SessionPayloadSchema>;

let cachedFileKey: Buffer | null = null;

function deriveKeyFromSecret(secret: string): Buffer {
  return crypto.createHash("sha256").update(secret).digest();
}

function getSessionKey(): Buffer {
  const envSecret = process.env.CLOUDFACE_SESSION_SECRET;
  if (envSecret && envSecret.length >= 16) {
    return deriveKeyFromSecret(envSecret);
  }

  if (cachedFileKey) return cachedFileKey;

  try {
    if (fs.existsSync(KEY_FILE)) {
      const hex = fs.readFileSync(KEY_FILE, "utf8").trim();
      if (hex.length === 64) {
        cachedFileKey = Buffer.from(hex, "hex");
        return cachedFileKey;
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(KEY_FILE, generated.toString("hex"), { mode: 0o600 });
    cachedFileKey = generated;
    return cachedFileKey;
  } catch {
    // Fallback to ephemeral in-memory key if filesystem is read-only
    cachedFileKey = crypto.randomBytes(32);
    return cachedFileKey;
  }
}

function getVerificationKeys(): Buffer[] {
  const keys = [getSessionKey()];
  const prevSecret = process.env.CLOUDFACE_SESSION_SECRET_PREVIOUS;
  if (prevSecret && prevSecret.length >= 16) {
    keys.push(deriveKeyFromSecret(prevSecret));
  }
  return keys;
}

export function sealSession(payload: HfSessionPayload): string {
  const key = getSessionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(SESSION_AAD);
  const json = JSON.stringify(payload);
  const encrypted = Buffer.concat([
    cipher.update(json, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64url");
}

function tryDecryptSession(
  iv: Buffer,
  tag: Buffer,
  encrypted: Buffer,
  key: Buffer,
  useAad: boolean
): HfSessionPayload | null {
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    if (useAad) {
      decipher.setAAD(SESSION_AAD);
    }
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]).toString("utf8");
    const parsed = SessionPayloadSchema.safeParse(JSON.parse(decrypted));
    if (!parsed.success) return null;
    const ageMs = Date.now() - parsed.data.iat;
    if (ageMs > SESSION_MAX_AGE_MS || parsed.data.iat > Date.now() + 60_000) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export function unsealSession(sealed: string): HfSessionPayload | null {
  try {
    const buf = Buffer.from(sealed, "base64url");
    if (buf.length < 29) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const encrypted = buf.subarray(28);
    const keys = getVerificationKeys();

    for (const key of keys) {
      const payload = tryDecryptSession(iv, tag, encrypted, key, true);
      if (payload) return payload;
    }
    return null;
  } catch {
    return null;
  }
}

export async function getHfSession(): Promise<HfSessionPayload | null> {
  const cookieStore = await cookies();
  const activeName = getActiveCookieName();
  const raw =
    cookieStore.get(activeName)?.value ??
    (activeName !== LEGACY_COOKIE_NAME
      ? cookieStore.get(LEGACY_COOKIE_NAME)?.value
      : undefined);
  if (!raw) return null;
  return unsealSession(raw);
}

export async function setHfSessionCookie(payload: HfSessionPayload): Promise<void> {
  const cookieStore = await cookies();
  const sealed = sealSession(payload);
  cookieStore.set(getActiveCookieName(), sealed, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export async function clearHfSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  const isProd = process.env.NODE_ENV === "production";
  cookieStore.set(PROD_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "strict",
    secure: isProd,
    path: "/",
    maxAge: 0,
  });
  cookieStore.set(LEGACY_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "strict",
    secure: isProd,
    path: "/",
    maxAge: 0,
  });
}
