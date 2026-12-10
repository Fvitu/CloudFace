import { NextResponse } from "next/server";
import { z } from "zod";
import { toFriendlyApiErrorResponse } from "@/lib/server/api-error";
import {
  createUserDataset,
  deleteUserDataset,
  downloadRepoFile,
  listCloudFaceDatasets,
  renameUserDataset,
  updateDatasetVisibility,
  uploadRepoFiles,
} from "@/lib/server/hf-client";
import { getHfSession, setHfSessionCookie } from "@/lib/server/session";
import { VaultMetaSchema } from "@/lib/vault/types";

const CreateDatasetSchema = z.object({
  name: z.string().min(1, "Nombre de dataset requerido").max(96),
  visibility: z.enum(["private", "public"]).default("private"),
});

const DeleteDatasetSchema = z.object({
  repoId: z.string().min(1, "Repositorio requerido").max(160),
});

const PatchDatasetSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("rename"),
    repoId: z.string().min(1, "Repositorio requerido").max(160),
    newName: z.string().min(1, "Nuevo nombre requerido").max(96),
  }),
  z.object({
    action: z.literal("visibility"),
    repoId: z.string().min(1, "Repositorio requerido").max(160),
    visibility: z.enum(["private", "public"]),
  }),
]);

export async function GET() {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { error: "Sesión de Hugging Face no conectada." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const datasets = await listCloudFaceDatasets(
      session.token,
      session.username
    );
    return NextResponse.json(
      {
        datasets,
        activeRepoId: session.repoId,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(
      err,
      "No se pudieron listar los datasets de Hugging Face.",
      { defaultStatus: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { error: "Sesión de Hugging Face no conectada." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const body = await request.json();
    const parsed = CreateDatasetSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Datos inválidos" },
        { status: 400 }
      );
    }

    const { name, visibility } = parsed.data;
    const dataset = await createUserDataset(
      session.token,
      session.username,
      name,
      visibility === "private"
    );

    return NextResponse.json(
      { dataset },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(
      err,
      "No se pudo crear el dataset en Hugging Face.",
      { defaultStatus: 400 }
    );
  }
}

export async function DELETE(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { error: "Sesión de Hugging Face no conectada." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const body = await request.json();
    const parsed = DeleteDatasetSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Datos inválidos" },
        { status: 400 }
      );
    }

    const deletedRepoId = await deleteUserDataset(
      session.token,
      session.username,
      parsed.data.repoId
    );

    return NextResponse.json(
      { ok: true, repoId: deletedRepoId },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(
      err,
      "No se pudo eliminar el dataset en Hugging Face.",
      { defaultStatus: 400 }
    );
  }
}

export async function PATCH(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { error: "Sesión de Hugging Face no conectada." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const body = await request.json();
    const parsed = PatchDatasetSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Datos inválidos" },
        { status: 400 }
      );
    }

    if (parsed.data.action === "rename") {
      const result = await renameUserDataset(
        session.token,
        session.username,
        parsed.data.repoId,
        parsed.data.newName
      );

      if (result.fromRepoId === session.repoId) {
        await setHfSessionCookie({
          token: session.token,
          username: session.username,
          repoId: result.toRepoId,
          iat: session.iat,
        });
      }

      // Best-effort: if this is a legacy vault without an immutable vaultId,
      // record the previous repoId in vault.meta.json so locked vaults can
      // still be unlocked seamlessly after a rename.
      try {
        const metaBlob = await downloadRepoFile(
          session.token,
          result.toRepoId,
          "vault.meta.json"
        );
        if (metaBlob) {
          const parsedMeta = VaultMetaSchema.safeParse(
            JSON.parse(await metaBlob.text())
          );
          if (parsedMeta.success && !parsedMeta.data.vaultId) {
            const existingPrev = parsedMeta.data.previousRepoIds ?? [];
            if (!existingPrev.includes(result.fromRepoId)) {
              const nextPrev = [...existingPrev, result.fromRepoId].slice(-20);
              const updatedMeta = {
                ...parsedMeta.data,
                previousRepoIds: nextPrev,
              };
              await uploadRepoFiles(
                session.token,
                result.toRepoId,
                [
                  {
                    path: "vault.meta.json",
                    content: new Blob([JSON.stringify(updatedMeta, null, 2)], {
                      type: "application/json",
                    }),
                  },
                ],
                "CloudFace: record previous repository name"
              );
            }
          }
        }
      } catch {
        // Ignore metadata update failures; the rename itself succeeded
      }

      return NextResponse.json(
        { ok: true, ...result },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const result = await updateDatasetVisibility(
      session.token,
      session.username,
      parsed.data.repoId,
      parsed.data.visibility === "private"
    );

    return NextResponse.json(
      { ok: true, ...result },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(
      err,
      "No se pudo actualizar el dataset en Hugging Face.",
      { defaultStatus: 400 }
    );
  }
}
