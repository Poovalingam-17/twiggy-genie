import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { and, asc, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { chatMessages, chatSessions } from "@/db/schema";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const db = getDb();
    const sessionId = req.nextUrl.searchParams.get("session_id");

    const [session] = sessionId
      ? await db
          .select()
          .from(chatSessions)
          .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, user.id)))
          .limit(1)
      : await db
          .select()
          .from(chatSessions)
          .where(eq(chatSessions.userId, user.id))
          .orderBy(desc(chatSessions.updatedAt))
          .limit(1);

    if (!session) {
      return NextResponse.json({ ok: true, session: null, messages: [] });
    }

    const messages = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.sessionId, session.id))
      .orderBy(asc(chatMessages.createdAt));

    return NextResponse.json({
      ok: true,
      session: {
        id: session.id,
        title: session.title,
        updated_at: session.updatedAt.toISOString(),
      },
      messages: messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        tool_calls: m.toolCalls ?? [],
        created_at: m.createdAt.toISOString(),
      })),
    });
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const db = getDb();
    const id = randomUUID();
    const now = new Date();
    const [session] = await db
      .insert(chatSessions)
      .values({ id, userId: user.id, title: "New order", createdAt: now, updatedAt: now })
      .returning();

    return NextResponse.json(
      { ok: true, session: { id: session!.id, title: session!.title, updated_at: now.toISOString() } },
      { status: 201 },
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
