import type { Request, Response } from "express";
import { getUserBySession, type UserRecord } from "./store.js";

export const SESSION_COOKIE = "scholaraim_session";

export function getSessionToken(req: Request): string | null {
  const token = req.cookies?.[SESSION_COOKIE];
  return typeof token === "string" && token.trim() ? token.trim() : null;
}

export function requireUser(req: Request, res: Response): UserRecord | null {
  const user = getUserBySession(getSessionToken(req));
  if (!user) {
    res.status(401).json({ detail: "Not signed in." });
    return null;
  }
  return user;
}

export function setSessionCookie(
  req: Request,
  res: Response,
  token: string,
  rememberMe: boolean
) {
  const isHttps =
    req.secure ||
    String(req.headers["x-forwarded-proto"] || "").includes("https");
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: isHttps ? "none" : "lax",
    secure: isHttps,
    ...(rememberMe ? { maxAge: 1000 * 60 * 60 * 24 * 30 } : {}),
  });
}

export function clearSessionCookie(req: Request, res: Response) {
  const isHttps =
    req.secure ||
    String(req.headers["x-forwarded-proto"] || "").includes("https");
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: isHttps ? "none" : "lax",
    secure: isHttps,
  });
}
