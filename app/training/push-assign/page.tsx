'use client'

// Internal Training (spec v0.3) — trainee-facilitator push-assign a
// package to a trainee-farmer in the same session. Free subscription
// (no Razorpay, status=ACTIVE immediately). Backend endpoint:
// POST /pwa/internal-training/sessions/{sid}/push-assign.
//
// Only trainees with FACILITATOR in their assigned_roles see the
// "Push-assign" link in the training banner that lands them here;
// the backend enforces the role check too (returns 403 otherwise).

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import PWAHeader from '@/components/layout/PWAHeader'
import api from '@/lib/api'
import { getUser } from '@/lib/auth'

interface Trainee {
  user_id: string
  name: string
  phone: string
  assigned_roles: string[]
}

interface Package {
  id: string
  name: string
  crop_cosh_id: string | null
}

interface Roster {
  session_id: string
  session_name: string
  workspace_client_id: string | null
  other_trainees: Trainee[]
  packages: Package[]
}

const COLOUR = '#B45309' // amber-700 to match the training banner palette

export default function PushAssignPage() {
  const router = useRouter()
  const [roster, setRoster] = useState<Roster | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [traineeId, setTraineeId] = useState('')
  const [packageId, setPackageId] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    const user = getUser()
    if (!user?.training_context) {
      router.replace('/home')
      return
    }
    // Belt-and-suspenders role check — banner link only appears for
    // facilitators, but a deep link could land anyone here.
    if (!user.training_context.assigned_roles.includes('FACILITATOR')) {
      setError('Only trainees with the Facilitator role can push-assign packages in this session.')
      setLoading(false)
      return
    }
    void loadRoster()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function loadRoster() {
    setError('')
    try {
      const { data } = await api.get<Roster>('/pwa/internal-training/my-session/roster')
      setRoster(data)
      // Default-select the first trainee + first package for convenience
      if (data.other_trainees.length > 0) setTraineeId(data.other_trainees[0].user_id)
      if (data.packages.length > 0) setPackageId(data.packages[0].id)
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { detail?: { message?: string } | string } } })
        ?.response?.data?.detail
      setError(typeof msg === 'string' ? msg : msg?.message || 'Failed to load session roster.')
    } finally {
      setLoading(false)
    }
  }

  async function doPushAssign() {
    if (!roster || !traineeId || !packageId) return
    setSubmitting(true)
    setError('')
    setNotice('')
    try {
      await api.post(
        `/pwa/internal-training/sessions/${roster.session_id}/push-assign`,
        { trainee_user_id: traineeId, package_id: packageId },
      )
      const traineeName = roster.other_trainees.find(t => t.user_id === traineeId)?.name || 'Trainee'
      const packageName = roster.packages.find(p => p.id === packageId)?.name || 'Package'
      setNotice(`Assigned "${packageName}" to ${traineeName}. The subscription is now ACTIVE on their account — no payment needed.`)
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { detail?: { message?: string } | string } } })
        ?.response?.data?.detail
      setError(typeof msg === 'string' ? msg : msg?.message || 'Failed to push-assign.')
    } finally { setSubmitting(false) }
  }

  return (
    <>
      <PWAHeader title="Push-assign" back customColour={COLOUR} />
      <ExitBanner />
      <div className="pt-16 px-4 pb-24 max-w-md mx-auto">
        {loading && <div className="py-10 text-center text-slate-400">Loading…</div>}

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
            {error}
          </div>
        )}
        {notice && (
          <div className="mb-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
            {notice}
          </div>
        )}

        {roster && !loading && (
          <>
            <p className="text-sm text-slate-600 mb-5">
              As a Facilitator in this training session, you can assign any
              published package to a fellow trainee without them having to pay.
              The subscription becomes active instantly.
            </p>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Trainee (farmer)
                </label>
                {roster.other_trainees.length === 0 ? (
                  <div className="text-sm text-slate-400 py-2">
                    No other trainees in this session yet.
                  </div>
                ) : (
                  <select
                    value={traineeId}
                    onChange={e => setTraineeId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {roster.other_trainees.map(t => (
                      <option key={t.user_id} value={t.user_id}>
                        {t.name} ({t.phone})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Package
                </label>
                {roster.packages.length === 0 ? (
                  <div className="text-sm text-slate-400 py-2">
                    No published packages found in this Client&apos;s catalogue.
                  </div>
                ) : (
                  <select
                    value={packageId}
                    onChange={e => setPackageId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {roster.packages.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <button
                onClick={doPushAssign}
                disabled={submitting || !traineeId || !packageId}
                className="w-full py-3 rounded-lg bg-amber-600 text-white font-medium hover:bg-amber-700 disabled:opacity-50"
              >
                {submitting ? 'Assigning…' : 'Push-assign package'}
              </button>
            </div>
          </>
        )}
      </div>
    </>
  )
}

function ExitBanner() {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const u = getUser()
    if (!u?.training_context) setVisible(true)
  }, [])
  if (!visible) return null
  return (
    <div className="pt-16 px-4 text-center text-sm text-slate-500">
      You are no longer in a training session.
    </div>
  )
}
