'use client'

// Persistent amber banner that appears on every PWA screen when the
// logged-in user is a trainee in an ACTIVE Internal Training session
// (spec v0.3, 2026-12-16). Mirrors the shape of CoachingBanner but
// uses an amber palette so it's visually distinct from the purple
// Coaching Sandbox banner.
//
// Data source: `user.training_context` on /auth/me. Null for non-
// trainees (so the banner renders nothing).
//
// Mounted in the root layout so it appears across every route.
// Publishes --training-banner-h CSS variable for layout primitives
// that must not overlap the banner (same pattern as Coaching).

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { getUser, getToken, refreshUser, PWAUser } from '@/lib/auth'


const BANNER_HEIGHT_PX = 36

const ROLE_LABELS: Record<string, string> = {
  FACILITATOR: 'Facilitator',
  DEALER: 'Dealer',
  FARM_PUNDIT: 'Expert',
}

export default function TrainingBanner() {
  const [user, setUser] = useState<PWAUser | null>(null)

  useEffect(() => {
    setUser(getUser())
    // 2026-12-17 — Force one /auth/me refresh on mount so trainees
    // whose localStorage was cached BEFORE training_context started
    // landing (e.g. logged in on an older build) pick up the context.
    // Without this, the banner never shows for those users.
    //
    // CRITICAL: only fire if a token exists. On the login / landing
    // screens there's no token — /auth/me 401s — axios 401 interceptor
    // redirects to "/" — TrainingBanner re-mounts → re-fires → infinite
    // redirect loop ("page jumps" symptom). Hit on first deploy; guard
    // added same-day.
    if (getToken()) {
      void refreshUser().then(() => setUser(getUser())).catch(() => {})
    }
    const t = setInterval(() => setUser(getUser()), 3000)
    return () => clearInterval(t)
  }, [])

  const ctx = user?.training_context
  const active = !!ctx

  useEffect(() => {
    const root = document.documentElement
    if (active) {
      root.style.setProperty('--training-banner-h', `${BANNER_HEIGHT_PX}px`)
    } else {
      root.style.setProperty('--training-banner-h', '0px')
    }
    return () => {
      root.style.setProperty('--training-banner-h', '0px')
    }
  }, [active])

  if (!ctx) return null

  // Build the role chip list — Farmer always implicit at the start,
  // then any assigned extra roles in a stable order.
  const roleChips = ['Farmer', ...ctx.assigned_roles.map(r => ROLE_LABELS[r] || r)]

  return (
    <div
      className="fixed top-0 left-0 right-0 bg-gradient-to-r from-amber-500 to-amber-600 text-white px-3 text-xs font-medium shadow-sm z-[100] flex items-center justify-between gap-2"
      style={{ height: `${BANNER_HEIGHT_PX}px` }}
    >
      <div className="flex items-center gap-2 overflow-hidden">
        <span className="opacity-80 flex-shrink-0">🎓</span>
        <span className="truncate">
          TRAINING SESSION — {ctx.session_name}
        </span>
      </div>
      <div className="flex items-center gap-1.5 flex-shrink-0">
        {roleChips.map(r => (
          <span
            key={r}
            className="inline-block bg-white/25 rounded px-1.5 py-0.5 text-[10px]"
          >
            {r}
          </span>
        ))}
        {ctx.assigned_roles.includes('FACILITATOR') && (
          <Link
            href="/training/push-assign"
            className="inline-block bg-white text-amber-700 rounded px-2 py-0.5 text-[10px] font-semibold hover:bg-amber-50 ml-1"
          >
            Push-assign
          </Link>
        )}
      </div>
    </div>
  )
}
