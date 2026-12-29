import { NextResponse } from "next/server";
import {
  readerLogin,
  checkManagerPassword,
  configuredManagerPassword,
  makeManagerSession,
  MANAGER_COOKIE,
  sessionMaxAge,
} from "@/lib/api/managerSession";
export async function POST(request: Request) {
  if (!configuredManagerPassword())
    return NextResponse.json(
      { error: "Manager sign-in is not configured." },
      { status: 503 },
    );
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json"))
    return NextResponse.json(
      { error: "Invalid sign-in request." },
      { status: 400 },
    );
  const body = await request.json().catch(() => null);
  const reader = readerLogin(body?.username, body?.password);
  if (
    !reader &&
    (body?.username !== process.env.SCHEDULER_MANAGER_USERNAME?.trim() ||
      typeof body?.password !== "string" ||
      body.password.length > 512 ||
      !checkManagerPassword(body.password))
  ) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    return NextResponse.json(
      { error: "Incorrect username or password." },
      { status: 401 },
    );
  }
  const response = NextResponse.json({ ok: true, reader: !!reader });
  response.cookies.set(MANAGER_COOKIE, reader || makeManagerSession(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: sessionMaxAge,
  });
  return response;
}
export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set(MANAGER_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
  return response;
}
