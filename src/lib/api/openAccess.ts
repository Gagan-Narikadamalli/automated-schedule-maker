import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  managerAccessRequired,
  hasManagerSession,
  MANAGER_COOKIE,
} from "./managerSession";

export type SessionRole =
  "ADMIN" | "CLINIC_MANAGER" | "SCHEDULER" | "BCBA" | "READ_ONLY";

export type SessionPayload = {
  userId: string;
  username: string;
  email: string;
  role: SessionRole;
  locationIds: string[];
};

export type ApiAuthResult =
  | { session: SessionPayload; error: null }
  | { session: null; error: NextResponse };

const schedulerSession: SessionPayload = {
  userId: "scheduler-system",
  username: "Scheduler",
  email: "",
  role: "ADMIN",
  locationIds: [],
};

export async function requireApiSession(): Promise<ApiAuthResult> {
  if (
    managerAccessRequired() &&
    !hasManagerSession((await cookies()).get(MANAGER_COOKIE)?.value)
  )
    return {
      session: null,
      error: NextResponse.json({ error: "Please sign in." }, { status: 401 }),
    };
  return {
    session: {
      ...schedulerSession,
      username: process.env.SCHEDULER_MANAGER_USERNAME!,
    },
    error: null,
  };
}

export function sessionCanAccessLocation(
  _session: SessionPayload,
  _locationId: string,
): boolean {
  return (
    _session.role === "ADMIN" || _session.locationIds.includes(_locationId)
  );
}

export function sessionHasAnyRole(
  _session: SessionPayload,
  _allowedRoles: SessionRole[],
): boolean {
  return _allowedRoles.includes(_session.role);
}

export function forbiddenResponse(
  message = "This operation is unavailable.",
): NextResponse {
  return NextResponse.json({ error: message }, { status: 403 });
}

export const SCHEDULE_WRITE_ROLES: SessionRole[] = [
  "ADMIN",
  "CLINIC_MANAGER",
  "SCHEDULER",
];

export const PEOPLE_WRITE_ROLES: SessionRole[] = [
  "ADMIN",
  "CLINIC_MANAGER",
  "SCHEDULER",
];

export const SETTINGS_WRITE_ROLES: SessionRole[] = ["ADMIN", "CLINIC_MANAGER"];
