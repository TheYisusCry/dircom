import { getSessionProfile } from "@/lib/auth/session";
import { createSessionClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { UUID_PATTERN } from "@/lib/auth/validation";
import { CELEBRATION_IMAGE_BUCKET, celebrationImagePath } from "@/lib/celebrations/image-config";

export const dynamic = "force-dynamic";
const headers = {
  "Cache-Control": "private, no-store",
  "Vary": "Cookie",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const viewer = await getSessionProfile();
  if (!viewer) return new Response(null, { status: 401, headers });
  const { id } = await params;
  if (!UUID_PATTERN.test(id)) return new Response(null, { status: 404, headers });

  // Employees retain the celebration directory's active-member/employee RLS checks.
  const client = viewer.role === "admin" ? createAdminClient() : await createSessionClient();
  const row = await client.from("birthday_celebrations").select("image_url").eq("id", id).maybeSingle();
  const path = celebrationImagePath(id, row.data?.image_url ?? null);
  if (row.error || !path) return new Response(null, { status: 404, headers });

  const file = await createAdminClient().storage.from(CELEBRATION_IMAGE_BUCKET).download(path);
  if (file.error || !file.data) return new Response(null, { status: 404, headers });
  return new Response(await file.data.arrayBuffer(), {
    headers: { ...headers, "Content-Type": "image/webp" },
  });
}
