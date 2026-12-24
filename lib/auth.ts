import { useEffect, useState } from "react";
import api from "./api";

export interface PWAUser {
  id: string;
  phone: string | null;
  name: string | null;
  language_code: string;
  roles: { role_type: string; status: string }[];
  portal_role?: string | null;
  pwa_roles?: string[];
  // 2026-05-20 — surfaced on /auth/me so Profile + farmer-context
  // screens can read location/GPS without a second hop. All
  // optional; fresh accounts won't have them populated yet.
  state_cosh_id?: string | null;
  district_cosh_id?: string | null;
  sub_district_cosh_id?: string | null;
  gps_lat?: number | null;
  gps_lng?: number | null;
  photo_url?: string | null;
  // 2026-05-21 — drives the /facilitator/home gate. Non-null
  // means the user confirmed the declaration on
  // /facilitator/profile. Self-claiming the FACILITATOR role
  // alone doesn't unlock /facilitator/home.
  facilitator_declared_at?: string | null;
  // 2026-05-21 — drives the /dealer/home gate AND the right
  // drawer's "Set up →" vs "Switch to" label for the DEALER
  // row. False until every required shop field is filled.
  dealer_profile_complete?: boolean;
  // 2026-06-24 — Server-driven Razorpay amounts so the PWA can render
  // ₹{price} templates from the catalog instead of hardcoding "Rs. 199".
  // Defaults match production (₹199 / ₹20) on legacy payloads.
  subscription_amount_inr?: number;
  query_amount_inr?: number;
  // 2026-09-01 — Coaching Sandbox context. Non-null for a user who
  // is a coaching student in an OPEN (DRAFT / ACTIVE) session.
  // Drives the persistent purple banner across every PWA screen so
  // the student always knows they're in practice mode. Non-students
  // get null and no banner renders.
  coaching_context?: {
    session_id: string;
    session_status: string;
    coach_name: string | null;
    reference_client_name: string;
    workspace_client_id: string;
    assigned_pwa_roles: string[];
  } | null;
  // 2026-12-16 — Internal Training (spec v0.3). Non-null for a user
  // who is a trainee in an ACTIVE session. Drives the amber training
  // banner + role switcher. DRAFT / ENDED sessions return null here
  // so the banner disappears automatically.
  training_context?: {
    session_id: string;
    session_name: string;
    session_ends_at: string | null;
    real_client_id: string;
    real_client_name: string;
    workspace_client_id: string | null;
    assigned_roles: string[];  // subset of FACILITATOR / DEALER / FARM_PUNDIT; FARMER implicit
    trainee_name: string;
    is_existing_user: boolean;
  } | null;
  // 2026-09-09 — Farmer privacy toggle for the dealer's Farmer
  // Ledger "Purchased From Another Dealer" rows. Default false.
  // Farmer flips it via /auth/me/profile.
  share_cross_dealer_purchases?: boolean;
}

export async function requestOtp(
  phone: string,
): Promise<{ dev_otp?: string; coaching_temp?: boolean; training_temp?: boolean }> {
  const { data } = await api.post("/auth/request-otp", { phone });
  return data;
}

export async function verifyOtp(phone: string, otp_code: string): Promise<void> {
  const { data } = await api.post("/auth/verify-otp", { phone, otp_code });
  localStorage.setItem("rt_pwa_token", data.access_token);
  // Fetch user profile separately — if this fails, the token is still stored
  // and the user IS logged in. Don't let a /me failure consume the OTP silently.
  try {
    const me = await api.get<PWAUser>("/auth/me");
    localStorage.setItem("rt_pwa_user", JSON.stringify(me.data));
    // 2026-07-12 — Sync the pre-login language pick to the backend.
    // The root-page onboarding picker calls `changeLanguage` before
    // login, but `changeLanguage` skips the PUT when no token exists.
    // Result: user picks Hindi, logs in, backend User.language_code
    // is still 'en' (default). Server-side translation pipelines that
    // trust language_code (SE-content read paths, query/response
    // English pivot) then serve English despite the UI being Hindi.
    // Fix: unconditional sync PUT here — idempotent, and only fires
    // when the local choice differs from the freshly-fetched backend
    // language, so no wasted round-trips on the common case where
    // they already match.
    try {
      const stored = localStorage.getItem("rt_pwa_lang");
      if (stored && stored !== me.data.language_code) {
        await api.put("/auth/me/profile", { language_code: stored });
        // Refresh cached user so downstream reads see the sync'd value.
        me.data.language_code = stored;
        localStorage.setItem("rt_pwa_user", JSON.stringify(me.data));
      }
    } catch {
      // Best-effort — never fail the login on the sync PUT.
    }
  } catch {
    // Token stored; user data will reload on next visit
  }
}

export function logout(): void {
  localStorage.removeItem("rt_pwa_token");
  localStorage.removeItem("rt_pwa_user");
  window.location.href = "/";
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("rt_pwa_token");
}

export function getUser(): PWAUser | null {
  if (typeof window === "undefined") return null;
  try { return JSON.parse(localStorage.getItem("rt_pwa_user") || ""); }
  catch { return null; }
}

/**
 * 2026-12-24 — SSR-safe wrapper around getUser() for use in 'use client'
 * component render bodies. Calling getUser() directly in a component
 * body causes a React hydration mismatch (error #418): the server
 * renders with null (no localStorage), the client renders with the
 * actual user, React 19 + Next.js 16.5+ strict hydration catches the
 * divergence and complains. This hook returns null on the first render
 * (matches the SSR pass) then fills in the real user after mount via
 * useEffect — eliminating the mismatch.
 *
 * Use this ANYWHERE you'd write `const user = getUser()` at the top of
 * a component. The downside: one-frame flash where UI thinks there's
 * no user before it updates — in practice invisible to the farmer.
 */
export function useAuthUser(): PWAUser | null {
  const [user, setUser] = useState<PWAUser | null>(null)
  useEffect(() => { setUser(getUser()) }, [])
  return user
}

/** Re-fetch /auth/me and overwrite the cached user. Used after a
 * client-side action changes the user's state (e.g. claiming a
 * Dealer or Facilitator role) so the role-driven nav and gates
 * pick it up without a full reload. */
export async function refreshUser(): Promise<PWAUser | null> {
  try {
    const { data } = await api.get<PWAUser>("/auth/me");
    localStorage.setItem("rt_pwa_user", JSON.stringify(data));
    return data;
  } catch {
    return null;
  }
}

export function getActiveRoles(user: PWAUser | null): string[] {
  if (!user) return [];
  const neytiriRoles = user.roles.filter(r => r.status === "ACTIVE").map(r => r.role_type);
  const pwaRoles = user.pwa_roles || [];
  return [...neytiriRoles, ...pwaRoles];
}

export function hasRole(user: PWAUser | null, role: string): boolean {
  return getActiveRoles(user).includes(role);
}

// Role colour system from design documents
export const ROLE_COLOURS: Record<string, string> = {
  FARMER:       "#1A5C2A",
  DEALER:       "#7D4196",
  FACILITATOR:  "#7D4E00",
  FARM_PUNDIT:  "#3C3489",
};

export const ROLE_LABELS: Record<string, string> = {
  FARMER:       "Farmer",
  DEALER:       "Dealer",
  FACILITATOR:  "Facilitator",
  FARM_PUNDIT:  "FarmPundit",
};
