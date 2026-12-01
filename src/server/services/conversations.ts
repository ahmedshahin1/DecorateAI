/** Room conversation (one per room) and its messages. */
import { q, q1 } from "@/server/db";

export async function conversationFor(roomId: string): Promise<string> {
  const row = await q1<{ id: string }>(
    "insert into conversations(room_id) values ($1) on conflict (room_id) do update set room_id = excluded.room_id returning id",
    [roomId],
  );
  return row!.id;
}

export async function addMessage(roomId: string, role: "user" | "assistant" | "system", content: string, extra: { intent?: string; payload?: unknown; versionId?: string | null } = {}) {
  const conv = await conversationFor(roomId);
  return q1<{ id: string }>(
    "insert into messages(conversation_id, role, content, intent, payload, design_version_id) values ($1,$2,$3,$4,$5,$6) returning id",
    [conv, role, content.slice(0, 4000), extra.intent ?? null, extra.payload === undefined ? null : JSON.stringify(extra.payload), extra.versionId ?? null],
  );
}

export async function listMessages(roomId: string, limit = 100) {
  return q<{ id: string; role: string; content: string; intent: string | null; payload: unknown; design_version_id: string | null; created_at: string }>(
    `select m.id, m.role, m.content, m.intent, m.payload, m.design_version_id, m.created_at from messages m
       join conversations c on c.id = m.conversation_id where c.room_id = $1 order by m.created_at asc limit $2`,
    [roomId, limit],
  );
}
