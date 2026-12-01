import { notFound } from "next/navigation";
import { Workspace } from "@/components/workspace/workspace";
import { dict } from "@/lib/i18n";
import { HttpError } from "@/server/auth/session";
import { localeFrom, requirePageUser } from "@/server/page-helpers";
import { getRoomState } from "@/server/services/room-state";

export default async function RoomPage({ params }: { params: Promise<{ locale: string; roomId: string }> }) {
  const locale = await localeFrom(params);
  const user = await requirePageUser(locale);
  const { roomId } = await params;
  try {
    const state = await getRoomState(user, roomId);
    return <Workspace roomId={roomId} locale={locale} t={dict(locale).ws} initial={JSON.parse(JSON.stringify(state))} />;
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) notFound();
    throw e;
  }
}
