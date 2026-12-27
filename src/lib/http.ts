import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { getDb } from "@/db";
import { resolveUserByToken, SESSION_COOKIE_NAME } from "@/domain/auth";
import { checkRateLimit } from "@/domain/rate-limit";
import { DomainError, type UserProfileSummary } from "@/domain/types";

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}

export function extractToken(req: NextRequest, options?: { bearerOnly?: boolean }): string | null {
  const bearer = extractBearerToken(req);
  if (bearer) return bearer;
  if (options?.bearerOnly) return null;
  return req.cookies.get(SESSION_COOKIE_NAME)?.value ?? null;
}

export async function requireAuth(
  req: NextRequest,
  options?: { bearerOnly?: boolean },
): Promise<{ user: UserProfileSummary; token: string }> {
  const token = extractToken(req, options);
  if (!token) {
    throw new DomainError("UNAUTHORIZED", "Authentication required.", 401);
  }
  const user = await resolveUserByToken(getDb(), token);
  if (!user) {
    throw new DomainError("UNAUTHORIZED", "Invalid or expired token.", 401);
  }
  return { user, token };
}

export function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() || "unknown";
  return req.headers.get("x-real-ip") ?? "local";
}

export function enforceRateLimit(
  req: NextRequest,
  bucket: string,
  maxRequests = 30,
  windowMs = 60_000,
): NextResponse | null {
  const ip = getClientIp(req);
  const result = checkRateLimit(`${bucket}:${ip}`, { maxRequests, windowMs });
  if (result.allowed) return null;
  return NextResponse.json(
    {
      ok: false,
      error: {
        code: "RATE_LIMITED",
        message: "Too many requests. Please slow down and try again.",
      },
    },
    {
      status: 429,
      headers: { "Retry-After": String(result.retryAfterSeconds) },
    },
  );
}

export function setSessionCookie(res: NextResponse, token: string, expiresAt: Date | null): void {
  res.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt ?? undefined,
  });
}

export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export function handleRouteError(err: unknown): NextResponse {
  if (err instanceof DomainError) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
      { status: err.status },
    );
  }
  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request payload.",
          details: { issues: err.issues },
        },
      },
      { status: 400 },
    );
  }
  if (err instanceof SyntaxError) {
    return NextResponse.json(
      {
        ok: false,
        error: { code: "VALIDATION_ERROR", message: "Invalid JSON body." },
      },
      { status: 400 },
    );
  }
  console.error("Unhandled route error:", err);
  return NextResponse.json(
    {
      ok: false,
      error: { code: "INTERNAL_ERROR", message: "Unexpected server error." },
    },
    { status: 500 },
  );
}
