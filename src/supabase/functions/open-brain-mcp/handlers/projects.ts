import { z } from "https://esm.sh/zod@3.23.8";
import { supabase } from "../client.ts";

// --- Projects handlers ---

export async function handleManageProject(params: Record<string, unknown>) {
  const input = z
    .object({
      name: z.string().min(1),
      description: z.string().optional(),
      status: z.enum(["active", "paused", "completed", "archived"]).optional(),
      area: z.string().optional(),
      deadline: z.string().optional(),
      metadata: z.record(z.unknown()).optional(),
      // A project that cannot say what happens next is a wish, not a
      // project. Not enforced as required — that would break existing callers —
      // but the tool description asks for it on active projects.
      next_action: z.string().optional(),
      next_action_thought_id: z.string().uuid().optional(),
      // project имеет конец (срок, следующий шаг,
      // завершение), area поддерживается вечно и имеет только ритм ревизии.
      // Общий порог застоя врал примерно на половине карточек.
      kind: z.enum(["project", "area", "goal"]).optional(),
      review_every_days: z.coerce.number().optional(),
      // Цель, которой служит проект. Связь необязательна: горизонт целей
      // заполняется по желанию, и пустой слой ничего не требует.
      parent: z.string().optional(),
    })
    .parse(params);

  // Родительская цель по имени — как и проект у мысли, по частичному совпадению.
  let parentId: string | null | undefined = undefined;
  if (input.parent !== undefined) {
    if (!input.parent.trim()) {
      parentId = null;
    } else {
      const { data: g } = await supabase
        .from("projects").select("id").eq("kind", "goal")
        .ilike("name", `%${input.parent}%`).limit(1);
      parentId = g?.[0]?.id ?? null;
    }
  }

  const { data, error } = await supabase
    .from("projects")
    .upsert(
      {
        name: input.name,
        ...(input.description !== undefined && { description: input.description }),
        ...(input.status !== undefined && { status: input.status }),
        ...(input.area !== undefined && { area: input.area }),
        ...(input.deadline !== undefined && { deadline: input.deadline }),
        ...(input.metadata !== undefined && { metadata: input.metadata }),
        ...(input.next_action !== undefined && { next_action: input.next_action }),
        ...(input.next_action_thought_id !== undefined && {
          next_action_thought_id: input.next_action_thought_id,
        }),
        ...(input.kind !== undefined && { kind: input.kind }),
        ...(parentId !== undefined && { parent_id: parentId }),
        ...(input.review_every_days !== undefined && { review_every_days: input.review_every_days }),
        // Writing to a card IS looking at it. Without this, reviewed_at would
        // only ever move through a weekly review and every card
        // touched by hand would keep reading as stale.
        reviewed_at: new Date().toISOString(),
      },
      { onConflict: "name" }
    )
    .select();

  if (error) throw new Error(error.message);
  return { success: true, project: data?.[0] };
}

export async function handleDeleteProject(params: Record<string, unknown>) {
  const input = z
    .object({
      id: z.string().uuid(),
    })
    .parse(params);

  const { data, error } = await supabase
    .from("projects")
    .delete()
    .eq("id", input.id)
    .select()
    .single();

  if (error) throw new Error(`Failed to delete project: ${error.message}`);
  return { success: true, deleted: data };
}

export async function handleListProjects(params: Record<string, unknown>) {
  const input = z
    .object({
      status: z.string().optional(),
      area: z.string().optional(),
      search: z.string().optional(),
      limit: z.number().default(20),
      // A weekly review asks for "what has gone quiet".
      stale_days_gt: z.coerce.number().optional(),
      kind: z.enum(["project", "area", "goal"]).optional(),
    })
    .parse(params);

  let query = supabase
    .from("projects")
    .select("*")
    .order("reviewed_at", { ascending: true, nullsFirst: true })
    .limit(input.limit);

  if (input.status) {
    query = query.eq("status", input.status);
  }
  if (input.area) {
    query = query.eq("area", input.area);
  }
  if (input.kind) {
    query = query.eq("kind", input.kind);
  }
  if (input.search) {
    query = query.or(`name.ilike.%${input.search}%,description.ilike.%${input.search}%`);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  // stale_days is derived, not stored — storing it would go stale by definition.
  // Null reviewed_at reads as infinitely stale rather than as zero: a card
  // nobody ever confirmed is the worst case, not the best one.
  const now = Date.now();
  const rows = (data || []).map((p: Record<string, unknown>) => {
    const reviewed = p.reviewed_at as string | null;
    const staleDays = reviewed
      ? Math.floor((now - new Date(reviewed).getTime()) / 86_400_000)
      : null;
    // Доля собственного ритма важнее абсолютных дней: 60 дней для проекта с
    // двухнедельным ритмом — просрочка вчетверо, для области с квартальным —
    // ещё норма. Сравнивать их по одному числу нельзя.
    const rhythm = (p.review_every_days as number | null) ?? (p.kind === "area" ? 90 : 14);
    const overdueRatio = staleDays === null ? null : Math.round((staleDays / rhythm) * 10) / 10;
    return { ...p, stale_days: staleDays, review_overdue_ratio: overdueRatio };
  });

  return input.stale_days_gt === undefined
    ? rows
    : rows.filter((p) => p.stale_days === null || (p.stale_days as number) > input.stale_days_gt!);
}

/**
 * Снимок всего, что ждёт решения владельца.
 *
 * Для разбора в диалоге с AI-клиентом: нужен снимок с контекстом, а не очередь
 * со статусами. Считается живьём из исходных данных — второй источник правды не
 * заводится.
 */
export async function handleReviewContext(params: Record<string, unknown>) {
  const input = z.object({ limit: z.coerce.number().default(8) }).parse(params);
  const { data, error } = await supabase.rpc("review_context", { p_limit: input.limit });
  if (error) throw new Error(error.message);
  return data;
}
