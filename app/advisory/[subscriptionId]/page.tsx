'use client'
import { useState, useEffect, useRef, useCallback } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { getToken } from '@/lib/auth'
import PWAHeader from '@/components/layout/PWAHeader'
import BottomNav from '@/components/layout/BottomNav'
import ClientCropChip from '@/components/ClientCropChip'
import api from '@/lib/api'

interface Element { element_type: string; cosh_ref: string | null; value: string | null; unit_cosh_id: string | null }
interface Fulfilment {
  // 2026-06-29 — NOT_NEEDED added for OR-group siblings that the
  // dealer didn't pick (auto-cascaded when a peer was marked
  // AVAILABLE). They're semantically "covered by the chosen
  // alternative," not "returned by the dealer."
  status: 'PENDING' | 'AVAILABLE' | 'POSTPONED' | 'NOT_AVAILABLE' | 'NOT_NEEDED'
        | 'SENT_FOR_APPROVAL' | 'APPROVED' | 'REJECTED'
  order_id: string
  order_item_id: string
  order_status: string
  dealer_user_id: string | null
  facilitator_user_id: string | null
  // 2026-08-12 — TRUE when the item's parent order is a returned-to-
  // farmer DRAFT (farmer cancel, dealer decline, facilitator decline).
  // Overrides the status-based pill derivation so the chip reads
  // "Returned" instead of "Routed" — accurate: no dealer is actively
  // processing this, the farmer needs to forward or discard.
  is_returned_to_farmer?: boolean
  brand_name: string | null
  manufacturer_name: string | null
  given_volume: number | null
  volume_unit: string | null
  price: number | null
  postponed_until: string | null
  postpone_days_remaining: number | null
  // 2026-06-06 — Packing receipt state for the "📦 Tap to confirm
  // pickup" hint on APPROVED-but-not-yet-received advisory rows.
  packing_code?: string | null
  farmer_received_at?: string | null
  // 2026-08-14 (Phase 2 rework): dealer's Final Confirmation timestamp.
  // APPROVED items with a null timestamp are still with the dealer
  // (waiting for their commitment tap); Fulfilment chip stays "Routed"
  // until this is set.
  final_confirmed_at?: string | null
  // 2026-08-18 — Per-batch FC rollup. Advisory pickup chip fires
  // only when EVERY APPROVED item in this item's batch (same order
  // + approval_round) has been Final-Confirmed by the dealer.
  // Matches the Manage → Ready-for-pickup pill contract: one
  // packing list per batch, one farmer trip. Individual FC on one
  // item with siblings still awaiting FC chips as 'routed'.
  batch_all_final_confirmed?: boolean
  // 2026-07-13 — NPK auto-AND siblings (spec §3.2). Present when the
  // primary OrderItem is part of an NPK Mixed+Straight combo — the
  // dealer picked one Mixed + zero-to-three Straights on `npk_select`
  // and every pick got the same `relation_id` + `relation_type='AND'`.
  // PurchasedSummary renders primary + siblings together with an
  // "Apply together" hint.
  siblings?: {
    order_item_id: string
    relation_role: string | null
    brand_name: string | null
    manufacturer_name: string | null
    given_volume: number | null
    // 2026-07-13 — Per-application dose for FERTIGATION_NPK_DOSAGES
    // (spec §5.3 "Apply 2 kg today"). When present, PurchasedSummary
    // shows this instead of given_volume — the farmer applies per-
    // application on each scheduled day, not the timeline total.
    per_application_volume?: number | null
    volume_unit: string | null
  }[]
  // 2026-07-13 — Same per-application dose on the primary fulfilment.
  per_application_volume?: number | null
}
interface Practice {
  id: string; l0_type: 'INPUT' | 'NON_INPUT' | 'INSTRUCTION' | 'MEDIA'
  l1_type: string | null; l2_type: string | null
  l2_name_loc?: string | null; display_order: number
  is_special_input: boolean; elements: Element[]
  relation_id?: string | null
  relation_role?: string | null    // PART_n__OPT_m__POS_p
  relation_type?: 'AND' | 'OR' | 'IF' | null
  frequency_days?: number | null
  is_frequency_due_today?: boolean
  is_purchased?: boolean
  fulfilment?: Fulfilment | null
  // 2026-06-19 — per-occurrence acknowledgement state
  ack_status?: 'ACTIVE' | 'MARKED'
  // 2026-09-17 (v1.8) — Advisory-Only Mode two-stage ack. When
  // non-null, farmer has tapped "I've purchased this" on this INPUT
  // occurrence. Traditional flow leaves this null. Gates the
  // "I've done this" checkbox (can't be done without purchased).
  purchased_at?: string | null
  occurrence_date?: string  // ISO date
  // Brand-Lock in Advisory-Only Mode (v1.12) — when the SE locked a
  // brand at authoring time, the farmer PWA reveals the brand +
  // manufacturer strip on the PracticeCard and disables the Brands
  // button (relabelled "Brand Locked"). Names come pre-localised
  // from the backend BrandLookupCache batch.
  is_brand_locked?: boolean
  locked_brand_name?: string | null
  locked_manufacturer_name?: string | null
  // 2026-11-26 — single S3 image per brand-locked practice.
  // Rendered inline below the PracticeCard so the farmer
  // recognises the product on the dealer's shelf. NULL when
  // CM hasn't uploaded one. Only meaningful when
  // is_brand_locked is true (upload-side enforces this).
  brand_image_url?: string | null
  // v2 Checkbox 3 follow-up (2026-09-22) — brand + optional photo
  // captured on the "I've purchased this" ack (from the picker). All
  // NULL when no ack recorded or the ack has no brand attached
  // (legacy pre-v2 rows).
  purchased_brand_cosh_id?: string | null
  purchased_brand_name?: string | null
  purchased_brand_manufacturer_name?: string | null
  purchased_brand_text?: string | null
  purchased_photo_url?: string | null
  // v2 (2026-09-22 Checkbox 3) — auto-tick + lock the "I've purchased
  // this" checkbox when this practice has been received via an in-app
  // order (PackingList.farmer_received_at set on an APPROVED
  // OrderItem for this practice on this sub). Once true the checkbox
  // renders as ticked + disabled; the unpurchase endpoint refuses to
  // clear the ack (defence-in-depth).
  purchase_locked_by_order?: boolean
}
interface PendingConditionalQuestion {
  question_id: string; question_text: string; display_order: number
}
interface BlankPathQuestion {
  question_id: string; question_text: string; farmer_answer: string
}
interface TimelineItem {
  id: string; name: string; source: string   // CCA | CHA | QA
  // 2026-06-19 — Stable identifier for the per-occurrence
  // practice-acknowledgement key. Survives publishes.
  lineage_id?: string
  from_date: string; to_date: string; day_number: number
  // 2026-09-27 — half-open past cutoff. True when today >= to_date.
  // Past-window TLs render read-only: no Order, no ack, Brands
  // list visible for reference only.
  past_window?: boolean
  practices: Practice[]
  pending_conditional_question?: PendingConditionalQuestion
  has_pending_question?: boolean
  blank_path_questions?: BlankPathQuestion[]
  // CHA/QA only: name of the problem the recommendation addresses
  // (e.g. "Fruit Fly"), and the wall-clock timestamp of the diagnosis
  // commit. Used to surface the problem on the card AND to float
  // freshly-triggered timelines to the top of the list.
  problem_name?: string
  triggered_at?: string
  // Count of practices BL-03 dedup stripped from this timeline. Lets
  // us tell the farmer WHY a CHA card is empty — covered elsewhere
  // vs no plans yet.
  suppressed_count?: number
  // 2026-11-25 — ISO timestamp of the most-recent CM/CA force-push
  // that rewrote this timeline's snapshot content for this farmer.
  // Null for all unaffected timelines. "Recently updated" banner
  // renders on practice cards here iff now() - force_pushed_at
  // < 5 days.
  force_pushed_at?: string | null
  // 2026-07-02 — Phase 2C merge chip. When BL-03 merged one or more
  // sibling TLs into this one (shared OR identity + united window),
  // this array carries the display names of the members so the card
  // can show "covers TL2, TL3" beneath the date band.
  merged_from_tl_names?: string[]
}
interface AdvisoryDay {
  subscription_id: string; client_id: string; package_id: string; package_name: string
  package_type?: 'ANNUAL' | 'PERENNIAL' | string | null
  crop_cosh_id: string; crop_start_date: string | null; day_offset: number
  reference_number: string | null; timelines: TimelineItem[]
  // 2026-09-16 — Advisory-Only Mode (v1.6). Present when the cluster
  // endpoint (`/farmer/advisory/cluster`) is called; the daily endpoint
  // leaves these fields undefined and the UI falls back to the single-day
  // view.
  advisory_only_mode?: boolean
  dealer_list_enabled?: boolean
  // v2 (2026-09-22 Checkbox 3) — hybrid mode marker on the sub.
  in_app_orders_enabled?: boolean
  cluster?: {
    offset: number
    // 2026-09-27 — 'before_start' when today is before every cluster
    // (pre-sowing with no DBS TL); 'after_end' when today is after
    // every cluster (crop cycle concluded). In both states day_from /
    // day_to / date_from / date_to are null and timelines is empty;
    // PWA renders an empty state with the appropriate nav affordance.
    position: 'past' | 'current' | 'future' | 'before_start' | 'after_end'
    day_from: number | null
    day_to: number | null
    date_from: string | null  // YYYY-MM-DD
    date_to: string | null
    has_prev: boolean
    has_next: boolean
    index: number
    total: number
    current_index: number
  } | null
  ongoing_timelines?: TimelineItem[]
}
interface Subscription {
  id: string; package_id: string; client_id: string; status: string
  crop_start_date: string | null; reference_number: string | null
  // 2026-09-16 — Advisory-Only Mode snapshot. Drives:
  //   - date-picker visibility above the practice list
  //   - order-button hides on every recommended-input row
  //   - Brands button (v1.2) on fertiliser/pesticide inputs
  advisory_only_mode?: boolean
  dealer_list_enabled?: boolean
  // v2 (2026-09-22 Checkbox 3) — hybrid mode: inputs shown upfront
  // AND in-app order buttons + Orders tile visible. Regular Mode
  // subs (advisory_only_mode=false) always have orders available
  // regardless of this flag.
  in_app_orders_enabled?: boolean
  // 2026-09-17 — Farm size shown in the sticky header so an
  // advisory-only farmer can hand the phone to the dealer and the
  // dealer can size the volume from the screen alone.
  crop_measure?: 'AREA_WISE' | 'PLANT_WISE' | null
  farm_area_acres?: number | null
  area_unit?: string | null
  number_of_plants?: number | null
}

// Muted, equal-brightness tones tuned to the warm earth palette
// (Crop Green / Soil Brown / Field Cream). The four hue families
// are kept so each L0 type stays instantly distinguishable, but
// the saturation is dialled back so they no longer fight the
// surrounding cards or the green Order button.
const L0_BG: Record<string, string> = {
  INPUT: '#5B7BA8',       // muted slate blue
  NON_INPUT: '#8B6FA8',   // muted lavender
  INSTRUCTION: '#B58A4A', // warm muted gold
  MEDIA: '#A85F76',       // dusty rose
}
// Farmer-facing helpers — never expose raw enum slugs or
// timeline names; surface the actual date window instead.
function fmtDate(iso: string, locale: string): string {
  return new Date(iso).toLocaleDateString(locale, { day: '2-digit', month: 'short' })
}
function timelineDateLabel(from: string | null, to: string | null, locale: string, todayLabel: string): string {
  if (!from && !to) return todayLabel
  if (from && to && from !== to) return `${fmtDate(from, locale)} – ${fmtDate(to, locale)}`
  return fmtDate((to || from)!, locale)
}
function humanizeType(s: string | null): string {
  if (!s) return ''
  return s.toLowerCase().split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}

// 2026-06-12 — Elements that describe the SE's recommended PRODUCT
// (brand, manufacturer, formulation, AI concentration). The SE's pick
// is guidance for the *dealer* to source — when the dealer can't get
// the exact product, they substitute, and the farmer's actual purchase
// renders in PurchasedSummary. Showing the SE's recommendation alongside
// the actual purchase on the same card confuses the farmer ("which one
// did I buy?"). The SE forces a specific brand via Brand-Lock when it
// matters; absent that lock, the recommendation isn't farmer-facing.
//
// Filtered ALWAYS — pre and post purchase, on every view of the farmer's
// advisory. The dealer's own order view (different file) still shows
// these — the dealer needs them to source.
//
// Same rule mirrored in:
//   - app/facilitator/promoted-farmers/[subscriptionId]/advisory/page.tsx
//   - app/dealer/promoted-farmers/[subscriptionId]/page.tsx
const FARMER_HIDDEN_ELEMENT_TYPES = new Set<string>([
  'COMMON_NAME',          // SE authoring jargon, never useful to the farmer
  'BRAND_NAME',           // dealer-facing recommendation
  'MANUFACTURER',         // dealer-facing recommendation
  'FORMULATION',          // describes recommended product, not purchased
  'FORMULATION_AI_CONC',  // combined formulation + AI concentration
  'AI_CONCENTRATION',     // describes recommended product, not purchased
  // 2026-07-13 — NPK Handling spec §5.3. Fertigation NPK (and its
  // Chemical NPK sibling) authoring elements are SE-facing math the
  // dealer needs to pick the right Mixed + Straights. Farmer sees
  // only the practice card + (post-approval) the picked brand + volume.
  'N_DOSAGE',             // recommended N kg — dealer sourcing math
  'P_DOSAGE',             // recommended P kg — dealer sourcing math
  'K_DOSAGE',             // recommended K kg — dealer sourcing math
  'UNIT',                 // dosage unit token, folded into the volume elsewhere
  // Spec §5.3: "Farmer never sees 'every 2 days' or 'total quantity'
  // or 'number of applications'." Frequency-cadence tokens on
  // frequency-based practices (Fertigation NPK, Irrigation, Repeat)
  // are engine-side scheduling inputs — the today-advisory filter
  // already surfaces only scheduled days, so the raw interval + count
  // don't need to render.
  'FERTIGATION_INTERVAL',
  'IRRIGATION_INTERVAL',
  'REPEAT_INTERVAL',
  'NUMBER_OF_APPLICATIONS',
])

// 2026-06-12 — How to apply / how much / over what cadence is only
// useful AFTER the farmer has purchased the input. Pre-purchase the
// card is just a heads-up that an input is recommended; the precise
// instructions land once the dealer has marked the item Available and
// the farmer has approved. Hidden pre-purchase across all surfaces.
//
// Post-purchase, APPLICATION_METHOD and DOSAGE move into the
// PurchasedSummary block (alongside brand + manufacturer). VOLUME_PER_PLANT
// and INSTRUCTIONS remain in the bullet list so the farmer can see them
// without expanding to the order detail page.
const POST_PURCHASE_ONLY_ELEMENT_TYPES = new Set<string>([
  'APPLICATION_METHOD',
  'DOSAGE',
  'VOLUME_PER_PLANT',
  'INSTRUCTIONS',
])

// 2026-09-16 — Advisory-Only Mode (v1.3): the farmer is the buyer.
// The two default filters above assume the dealer sources and the
// farmer sees the actual brand only post-pickup — that whole flow
// doesn't exist here. Instead the farmer needs everything up-front:
// common name, SE-recommended brand + manufacturer (if authored),
// dosage, application method, volume-per-plant, instructions.
//
// This set is FARMER_HIDDEN_ELEMENT_TYPES minus BRAND_NAME /
// MANUFACTURER. FORMULATION + AI concentration + NPK sourcing math
// + frequency-cadence tokens stay hidden — they are still dealer/
// engine-side. COMMON_NAME hidden as of v1.9 — it's now surfaced by
// the composed chemistry identifier subheader instead. The
// POST_PURCHASE_ONLY filter is skipped entirely in advisory-only
// mode (no post-purchase moment exists).
const ADVISORY_ONLY_HIDDEN_ELEMENT_TYPES = new Set<string>([
  'COMMON_NAME',
  'FORMULATION',
  'FORMULATION_AI_CONC',
  'AI_CONCENTRATION',
  'N_DOSAGE',
  'P_DOSAGE',
  'K_DOSAGE',
  'UNIT',
  'FERTIGATION_INTERVAL',
  'IRRIGATION_INTERVAL',
  'REPEAT_INTERVAL',
  'NUMBER_OF_APPLICATIONS',
])
// Cosh refs and unit IDs sometimes arrive as bare UUIDs (backend
// hasn't joined them to a friendly name yet). Strip them in the
// UI — showing "(d79cfced-8de1-…)" to a farmer is worse than
// showing nothing.
function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
}

// 2026-09-17 (v1.9) — chemistry identifier line. For L2s where SE
// authored COMMON_NAME + AI_CONCENTRATION + FORMULATION (mandatory
// on CHEMICAL_PESTICIDES / CHEMICAL_HERBICIDES per l2_element_rules),
// compose them into one prominent header line — "Acephate 40% EC".
// Farmer + dealer need this together: dose is directly proportional
// to a.i. %, application method depends on formulation. Falls back
// gracefully to what's authored (CN alone, CN + F, or the text-box
// FORMULATION_AI_CONC variant). Returns null when nothing authored.
// Applies in BOTH modes — the display change is not advisory-only.
// v1.9 helper — resolve an element's display string. Cascade-sourced
// elements (COMMON_NAME, AI_CONCENTRATION, FORMULATION) have empty
// `.value` and the friendly name lives in `.cosh_ref` (backend
// resolves the UUID to its Cosh translation before responding).
// Text-box elements go the other way — `.value` is set, `.cosh_ref`
// is null. Try value first, fall back to a non-UUID cosh_ref.
function elementDisplay(el: Element | undefined): string {
  if (!el) return ''
  const v = el.value?.trim()
  if (v) return v
  const ref = el.cosh_ref?.trim()
  if (ref && !isUuid(ref)) return ref
  return ''
}

// v1.9.2 helper — extract the acronym from Cosh's formulation display
// name. Cosh stores formulations as "Emulsifiable Concentrate (EC)";
// farmers know the acronym "EC" from packaging, not the long form.
// Falls back to the raw string when no parenthetical is present.
function formulationAcronym(name: string): string {
  if (!name) return ''
  const m = name.match(/\(([^)]+)\)\s*$/)
  return (m ? m[1] : name).trim()
}

function composeChemistryIdentifier(elements: Element[]): string | null {
  const merged = mergeUnitElements(elements)
  const cn = merged.find(e => (e.element_type || '').toUpperCase() === 'COMMON_NAME')
  const ai = merged.find(e => (e.element_type || '').toUpperCase() === 'AI_CONCENTRATION')
  const fmt = merged.find(e => (e.element_type || '').toUpperCase() === 'FORMULATION')
  const combined = merged.find(e => (e.element_type || '').toUpperCase() === 'FORMULATION_AI_CONC')
  const cnStr = elementDisplay(cn)
  const aiStr = elementDisplay(ai)
  const fmtRaw = elementDisplay(fmt)
  const fmtStr = fmtRaw ? formulationAcronym(fmtRaw) : ''
  const combinedStr = elementDisplay(combined)
  // Cascade-authored case: AI + Formulation are separate cosh-cascade
  // elements. Preferred shape.
  if (aiStr || fmtStr) {
    const parts: string[] = []
    if (cnStr) parts.push(cnStr)
    if (aiStr) parts.push(`${aiStr}%`)
    if (fmtStr) parts.push(fmtStr)
    return parts.length > 0 ? parts.join(' ') : null
  }
  // Text-box variant: FORMULATION_AI_CONC is a free-string like "40% EC"
  // for L2s that don't run the strict cascade. Concat with CN.
  if (combinedStr) {
    return cnStr ? `${cnStr} ${combinedStr}` : combinedStr
  }
  // Only Common Name authored (or nothing).
  return cnStr || null
}

// 2026-09-16 — Advisory-Only Mode (v1.4): short synopsis for the
// collapsed PracticeCard header. Farmer scanning a Relation group of
// 3+ practices wants to identify each leg without expanding.
// Suggested: <brand> · <dose> when both are authored; degrades
// gracefully. Returns null if neither is authored.
function computeSynopsis(
  elements: Element[],
  tSuggestedLabel: string,
): string | null {
  const merged = mergeUnitElements(elements)
  const brandEl = merged.find(e => (e.element_type || '').toUpperCase() === 'BRAND_NAME')
  const dosageEl = merged.find(e => (e.element_type || '').toUpperCase() === 'DOSAGE')
  // v1.9 fix — BRAND_NAME is cascade-sourced too (see elementDisplay).
  const brand = elementDisplay(brandEl)
  const dose = dosageEl
    ? `${dosageEl.value || ''}${dosageEl.trailing_unit ? ' ' + dosageEl.trailing_unit : ''}`.trim()
    : ''
  if (brand && dose) return `${tSuggestedLabel}: ${brand} · ${dose}`
  if (brand) return `${tSuggestedLabel}: ${brand}`
  if (dose) return dose
  return null
}

// 2026-10-30 — Mirrors backend's compute_number_of_applications
// (app/modules/advisory/router.py:737). Fertigation practices carry
// a FERTIGATION_INTERVAL element (days between applications). Given
// the timeline's from/to dates, we compute how many application
// cycles fall within the window using the backend's exact formula:
//   (|to - from| - 1) // interval + 1
// Returns null when any input is missing / unparseable so the caller
// can omit the "N applications" tail without a wrong number.
function computeFertigationApplications(
  elements: Element[],
  timelineFromDate?: string,
  timelineToDate?: string,
): number | null {
  if (!timelineFromDate || !timelineToDate) return null
  const intervalEl = elements.find(
    e => (e.element_type || '').toUpperCase() === 'FERTIGATION_INTERVAL',
  )
  if (!intervalEl || !intervalEl.value) return null
  const interval = parseInt(intervalEl.value, 10)
  if (!Number.isFinite(interval) || interval < 1) return null
  const fromMs = Date.parse(timelineFromDate)
  const toMs = Date.parse(timelineToDate)
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null
  const duration = Math.abs(Math.round((toMs - fromMs) / (1000 * 60 * 60 * 24)))
  if (duration < 1) return 0
  return Math.floor((duration - 1) / interval) + 1
}

// 2026-10-30 — Advisory-Only Mode: for NPK dosage practices
// (CHEMICAL_FERTILIZERS_NPK_DOSAGES / FERTIGATION_NPK_DOSAGES) the
// SE authors N / P / K dosages + a UNIT (kg/acre, g/L, etc.) as
// four separate Elements. Rendering them as four bullets reads as
// four unrelated facts; synthesising one line "Nutrient dosages:
// N 27, P 36, K 24 kg/acre" matches the way the Dealer, SE, and
// Soil Nutrient engine already talk about these recommendations
// (per YB 2026-10-30 — present the SE's authored numbers as-is,
// no per-area multiplication). Returns null when the practice has
// no NPK elements or all three dosages are zero/absent.
const _NPK_DOSAGE_L2_TYPES = new Set<string>([
  'CHEMICAL_FERTILIZERS_NPK_DOSAGES',
  'FERTIGATION_NPK_DOSAGES',
])

// 2026-10-30 — Apply-quantity block for NPK dosage practices. Fetches
// the farmer's recorded brand purchases + computed kg per record from
// the backend; renders one row per purchased brand: "Apply ~X kg of
// Spic Urea for your 2 acres". Nothing renders when there are no
// purchases yet (the farmer hasn't walked the Brands → "I bought this"
// flow). Fetches on mount; a window event ('rt-npk-purchases-changed')
// lets the Brands screen trigger a refetch when the farmer records a
// new brand mid-session.
function NpkApplyQuantities({
  subscriptionId, practiceId,
}: {
  subscriptionId: string
  practiceId: string
}) {
  interface Row {
    id: string
    trade_name_display: string
    apply_kg: number | null
    scope_text: string | null
    area_acres: number | null  // legacy; kept for pre-scope_text responses
    source?: 'COSH' | 'FARMER_ENTERED'
    photo_url?: string | null
  }
  const [rows, setRows] = useState<Row[]>([])
  const load = useCallback(async () => {
    try {
      const r = await api.get<{ purchases: Row[] }>(
        `/farmer/subscriptions/${subscriptionId}/practices/${practiceId}/npk-purchases`,
      )
      setRows(r.data.purchases || [])
    } catch {
      setRows([])
    }
  }, [subscriptionId, practiceId])
  useEffect(() => {
    load()
    const handler = () => load()
    window.addEventListener('rt-npk-purchases-changed', handler)
    return () => window.removeEventListener('rt-npk-purchases-changed', handler)
  }, [load])
  if (rows.length === 0) return null
  return (
    <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 text-sm">
      <p className="text-[11px] uppercase tracking-wider text-emerald-800 font-semibold mb-1">
        Apply from what you&apos;ve bought
      </p>
      <ul className="space-y-0.5">
        {rows.map(r => (
          <li key={r.id} className="text-[#4A3528]">
            <span className="font-semibold text-[#6B3F1F]">{r.trade_name_display}</span>
            {r.source === 'FARMER_ENTERED' && (
              <span className="text-[11px] text-slate-500 ml-1">(you added)</span>
            )}
            {r.apply_kg != null && r.scope_text && (
              <> — ~{r.apply_kg} kg for your {r.scope_text}</>
            )}
            {r.photo_url && (
              <> {' '}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <a href={r.photo_url} target="_blank" rel="noopener noreferrer"
                  className="inline-block align-middle">
                  <img src={r.photo_url} alt="bag"
                    className="inline-block h-6 w-6 object-cover rounded border border-slate-300" />
                </a>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function computeNpkDosageLine(
  l2Type: string | null | undefined,
  elements: Element[],
  numApplications?: number | null,
): string | null {
  if (!l2Type || !_NPK_DOSAGE_L2_TYPES.has(l2Type)) return null
  const byType = new Map<string, Element>()
  for (const el of elements) {
    const t = (el.element_type || '').toUpperCase()
    if (t === 'N_DOSAGE' || t === 'P_DOSAGE' || t === 'K_DOSAGE' || t === 'UNIT') {
      byType.set(t, el)
    }
  }
  const asNum = (el: Element | undefined): number => {
    if (!el || el.value == null) return 0
    const n = parseFloat(el.value)
    return Number.isFinite(n) ? n : 0
  }
  const n = asNum(byType.get('N_DOSAGE'))
  const p = asNum(byType.get('P_DOSAGE'))
  const k = asNum(byType.get('K_DOSAGE'))
  if (n === 0 && p === 0 && k === 0) return null
  const unitEl = byType.get('UNIT')
  const unitLabel = unitEl
    ? (unitEl.value
       || (unitEl.cosh_ref && !isUuid(unitEl.cosh_ref) ? unitEl.cosh_ref : ''))
    : ''
  const fmt = (v: number): string =>
    v === Math.trunc(v) ? String(v) : v.toFixed(2).replace(/\.?0+$/, '')
  const pieces: string[] = []
  if (n > 0) pieces.push(`N ${fmt(n)}`)
  if (p > 0) pieces.push(`P ${fmt(p)}`)
  if (k > 0) pieces.push(`K ${fmt(k)}`)
  const unitTail = unitLabel ? ` ${unitLabel}` : ''
  // 2026-10-30 — Fertigation NPK dosage: append number of applications
  // so the farmer multiplies dose × applications when planning purchase.
  const appsTail = (numApplications && numApplications > 0)
    ? ` · ${numApplications} ${numApplications === 1 ? 'application' : 'applications'}`
    : ''
  return `${pieces.join(', ')}${unitTail}${appsTail}`
}

// Author tools store a unit as its own Element row with
// element_type ending in `_UNIT` (e.g. DOSAGE / DOSAGE_UNIT pair).
// "Dosage Unit" should never appear as its own label to the
// farmer — fold it back onto its BASE sibling so the dosage card
// reads "Dosage: 5 ml" instead of "Dosage: 5" + "Dosage Unit: ml".
//
// 2026-12-21 — pair by element_type (strip `_UNIT` suffix → match
// base), not by positional adjacency. YB-reported bug: MANURES stores
// elements as DOSAGE(0), COMMON_NAME(1), DOSAGE_UNIT(2) — non-adjacent.
// Old positional merge attached kg/acre to COMMON_NAME, which then got
// hidden as redundant with the practice headline, so the unit vanished
// from the PWA. Base-type pairing is robust to any display_order.
type ElementWithUnit = Element & { trailing_unit?: string }
function mergeUnitElements(elements: Element[]): ElementWithUnit[] {
  // First pass: index unit values by their stripped base type.
  const unitByBase: Record<string, string> = {}
  for (const el of elements) {
    const type = (el.element_type || '').toUpperCase()
    if (!type.endsWith('_UNIT')) continue
    const base = type.slice(0, -'_UNIT'.length)
    const unitLabel = el.value || (el.cosh_ref && !isUuid(el.cosh_ref) ? el.cosh_ref : '') || ''
    if (base && unitLabel) unitByBase[base] = unitLabel
  }
  // Second pass: emit non-unit rows, attaching matched unit from the
  // index. Drop standalone `_UNIT` rows regardless of whether a base
  // was found — "Dosage Unit" as its own label is never farmer-facing.
  const out: ElementWithUnit[] = []
  for (const el of elements) {
    const type = (el.element_type || '').toUpperCase()
    if (type.endsWith('_UNIT')) continue
    const unit = unitByBase[type]
    out.push(unit ? { ...el, trailing_unit: unit } : { ...el })
  }
  return out
}

// ── Relation grouping helpers ───────────────────────────────────────────────
// 2026-06-06 — Visible summary block on APPROVED practice cards.
// Renders Brand · by Manufacturer + Application Method + Dosage
// (or the given_volume the dealer actually committed). Replaces
// what used to live behind the "Hide details" toggle for purchased
// items — the farmer shouldn't have to expand to see what they
// bought.
function PurchasedSummary({
  brand, manufacturer, siblings, primaryVolume, primaryUnit,
  primaryRole, primaryPerApplicationVolume,
}: {
  brand: string
  manufacturer: string | null
  // 2026-07-13 — NPK auto-AND (spec §3.2). When the practice was
  // fulfilled by a Mixed+Straight combo, the backend attaches the
  // remaining APPROVED items as `siblings[]` on the fulfilment
  // payload; we render primary + siblings as a stacked list with an
  // "Apply together" hint. When siblings is empty/undefined, the
  // component behaves exactly as before.
  siblings?: {
    order_item_id: string
    relation_role: string | null
    brand_name: string | null
    manufacturer_name: string | null
    given_volume: number | null
    per_application_volume?: number | null
    volume_unit: string | null
  }[]
  primaryVolume?: number | null
  primaryUnit?: string | null
  primaryRole?: string | null
  primaryPerApplicationVolume?: number | null
}) {
  // 2026-09-25 (revised): summary is now brand + manufacturer only.
  // Application Method + Dosage stay in the element bullet list so
  // the farmer sees a stable list before and after purchase (nothing
  // "goes missing" mid-flow). Prior version showed both here + in
  // the bullets — field-flagged as duplication.
  //
  // 2026-06-12 — Dropped the `givenVolume + volumeUnit` chip that used
  // to render next to the brand. The actual purchased volume is already
  // surfaced on the Purchased Items list — duplicating it on the
  // advisory card was noise.
  const tRel = useTranslations('practice.relations')
  const hasSiblings = !!siblings && siblings.length > 0
  // Order Mixed (POS_1) first, then Straights in position order.
  const rolePos = (r: string | null | undefined): number => {
    const m = r ? /POS_(\d+)/.exec(r) : null
    return m ? +m[1] : 999
  }
  const stack = hasSiblings
    ? [
        {
          order_item_id: 'primary',
          relation_role: primaryRole ?? null,
          brand_name: brand,
          manufacturer_name: manufacturer,
          given_volume: primaryVolume ?? null,
          per_application_volume: primaryPerApplicationVolume ?? null,
          volume_unit: primaryUnit ?? null,
        },
        ...siblings!,
      ].sort((a, b) => rolePos(a.relation_role) - rolePos(b.relation_role))
    : null
  // 2026-07-13 — Fertigation NPK per-day dose (spec §5.3). Per row,
  // prefer per_application_volume when the backend attached it —
  // that's what the farmer applies each scheduled day, not the total
  // they procured.
  const displayVolume = (row: {
    given_volume: number | null
    per_application_volume?: number | null
  }): number | null => row.per_application_volume ?? row.given_volume
  return (
    <div className="border-t border-emerald-100 bg-emerald-50/40 px-4 py-3 space-y-1">
      {stack ? (
        <>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
            {tRel('applyAllTogether', { count: stack.length })}
          </p>
          <ul className="space-y-1.5">
            {stack.map(s => {
              const vol = displayVolume(s)
              return (
              <li key={s.order_item_id} className="space-y-0.5">
                <p className="text-sm font-bold text-emerald-900 truncate">
                  {s.brand_name || ''}
                  {vol != null && s.volume_unit && (
                    <span className="ml-2 text-xs font-medium text-emerald-800">
                      · {vol} {s.volume_unit}
                    </span>
                  )}
                </p>
                {s.manufacturer_name && (
                  <p className="text-[11px] text-emerald-800">by {s.manufacturer_name}</p>
                )}
              </li>
              )
            })}
          </ul>
        </>
      ) : (
        <>
          <p className="text-base font-bold text-emerald-900 truncate">{brand}</p>
          {manufacturer && (
            <p className="text-xs text-emerald-800">by {manufacturer}</p>
          )}
        </>
      )}
    </div>
  )
}

function decodeRole(role: string): { part: number; option: number; position: number } | null {
  const m = /^PART_(\d+)__OPT_(\d+)__POS_(\d+)$/.exec(role)
  if (!m) return null
  return { part: +m[1], option: +m[2], position: +m[3] }
}

interface OptionGroup { option: number; practices: Practice[] }
interface PartGroup { part: number; options: OptionGroup[] }

function buildPartsTree(practices: Practice[]): PartGroup[] {
  const partsMap: Record<number, Record<number, { pos: number; p: Practice }[]>> = {}
  for (const p of practices) {
    const c = decodeRole(p.relation_role || '')
    if (!c) continue
    partsMap[c.part] = partsMap[c.part] || {}
    partsMap[c.part][c.option] = partsMap[c.part][c.option] || []
    partsMap[c.part][c.option].push({ pos: c.position, p })
  }
  return Object.keys(partsMap)
    .map(Number)
    .sort((a, b) => a - b)
    .map(partNum => ({
      part: partNum,
      options: Object.keys(partsMap[partNum])
        .map(Number)
        .sort((a, b) => a - b)
        .map(optNum => ({
          option: optNum,
          practices: partsMap[partNum][optNum]
            .sort((a, b) => a.pos - b.pos)
            .map(x => x.p),
        })),
    }))
}

interface PracticeRow {
  kind: 'standalone' | 'relation'
  // For 'standalone': single practice
  practice?: Practice
  // For 'relation': the grouping
  relation_id?: string
  relation_type?: 'AND' | 'OR' | 'IF'
  parts?: PartGroup[]
  // Stable display order: smallest display_order across all practices in group
  sortKey: number
}

function groupTimelinePractices(practices: Practice[]): PracticeRow[] {
  const standalones: Practice[] = []
  const byRelation: Record<string, Practice[]> = {}
  for (const p of practices) {
    if (p.relation_id) {
      byRelation[p.relation_id] = byRelation[p.relation_id] || []
      byRelation[p.relation_id].push(p)
    } else {
      standalones.push(p)
    }
  }
  const rows: PracticeRow[] = []
  for (const p of standalones) {
    rows.push({ kind: 'standalone', practice: p, sortKey: p.display_order })
  }
  for (const [relId, rPracs] of Object.entries(byRelation)) {
    const parts = buildPartsTree(rPracs)
    const minOrder = Math.min(...rPracs.map(x => x.display_order))
    const relType = (rPracs.find(x => x.relation_type)?.relation_type || 'OR') as 'AND' | 'OR' | 'IF'
    rows.push({ kind: 'relation', relation_id: relId, relation_type: relType, parts, sortKey: minOrder })
  }
  rows.sort((a, b) => a.sortKey - b.sortKey)
  return rows
}

export default function AdvisoryPage() {
  const router = useRouter()
  const tLabel = useTranslations('practice.label')
  const tEmpty = useTranslations('practice.empty')
  const tPage = useTranslations('advisory')
  const tAdvisoryOnly = useTranslations('advisoryOnly')
  const tFarm = useTranslations('farmerClientHome')
  const locale = useLocale()
  const { subscriptionId } = useParams<{ subscriptionId: string }>()
  const [advisory, setAdvisory] = useState<AdvisoryDay | null>(null)
  const [subscription, setSubscription] = useState<Subscription | null>(null)
  const [startDate, setStartDate] = useState('')
  const [savingDate, setSavingDate] = useState(false)
  const [loading, setLoading] = useState(true)
  const [orderingPractice, setOrderingPractice] = useState<string | null>(null)
  const [orderSuccess, setOrderSuccess] = useState('')
  const [answeringQuestion, setAnsweringQuestion] = useState<string | null>(null) // question_id being answered
  const [nextDate, setNextDate] = useState<{ next_date: string | null; timeline_name?: string; days_until?: number; reason?: string } | null>(null)
  const [bundleSheet, setBundleSheet] = useState<{ category: 'PESTICIDE' | 'FERTILIZER' } | null>(null)
  // Advisory-Only Mode (v1.6, 2026-09-16). Farmer navigates by cluster
  // (a non-overlapping group of active timelines) instead of by date.
  // offset=0 is the cluster containing today; Prev/Next steps -1/+1.
  // Traditional flow doesn't use this — it stays on the daily endpoint.
  const [clusterOffset, setClusterOffset] = useState<number>(0)

  useEffect(() => {
    if (!getToken()) { router.replace('/register'); return }
    load()
  }, [router, subscriptionId, clusterOffset])

  // 2026-10-31 — the NPK Brands screen fires this when it POSTs the
  // practice-ack directly (so the "I've purchased this" pill goes
  // green the moment a brand is recorded instead of needing a second
  // tap). Also fires on Start Over (unpurchase). Refetching here means
  // when the farmer returns via Done / Back, the card already shows
  // the correct ack state.
  useEffect(() => {
    const handler = () => load()
    window.addEventListener('rt-practice-ack-changed', handler)
    return () => window.removeEventListener('rt-practice-ack-changed', handler)
    // load() reads subscriptionId + clusterOffset from closure; keeping
    // deps empty is intentional — we want a single listener for the
    // page's lifetime, same as the npk-purchases handler above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const hasStart = !!subscription?.crop_start_date
    if (advisory && advisory.timelines.length === 0 && hasStart) {
      api.get<{ next_date: string | null; timeline_name?: string; days_until?: number; reason?: string }>(
        `/farmer/subscriptions/${subscriptionId}/advisory/next-date`,
      )
        .then(r => setNextDate(r.data))
        .catch(() => {})
    }
  }, [advisory, subscription, subscriptionId])

  // 2026-09-28 — Auto-scroll past expired TLs on the CURRENT cluster.
  // In a mixed-state cluster (some TLs elapsed, others still active)
  // the farmer's most useful landing point is the first still-active
  // TL. Expired TLs stay above (scroll up to review). Guards:
  //  1. Only fires for cluster.position === 'current' — never on
  //     past ('Earlier') or future ('Coming up') clusters (farmer
  //     navigated there on purpose).
  //  2. Only fires once per (subscription, cluster-offset) pair via
  //     the scrolledKeyRef guard — otherwise every ack re-render
  //     would re-scroll and disrupt the farmer.
  //  3. Skips if the state isn't actually mixed (all past or all
  //     current) — the scroll would be a no-op or jarring.
  const scrolledKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!advisory?.cluster || advisory.cluster.position !== 'current') return
    const tls = advisory.timelines || []
    if (tls.length === 0) return
    const anyPast = tls.some(tl => tl.past_window)
    const anyActive = tls.some(tl => !tl.past_window)
    if (!anyPast || !anyActive) return
    const key = `${advisory.subscription_id}:${advisory.cluster.offset}`
    if (scrolledKeyRef.current === key) return
    scrolledKeyRef.current = key
    const firstActive = [...tls]
      .sort((a, b) => {
        const aFrom = new Date(a.from_date || 0).getTime()
        const bFrom = new Date(b.from_date || 0).getTime()
        return aFrom - bFrom
      })
      .find(tl => !tl.past_window)
    if (!firstActive) return
    // Defer one frame so the DOM has finished the layout for the
    // cluster's render before scrollIntoView runs.
    const raf = requestAnimationFrame(() => {
      const el = document.getElementById(`tl-${firstActive.id}`)
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
    return () => cancelAnimationFrame(raf)
  }, [advisory])

  async function load() {
    try {
      // 2026-09-16 — v1.6: two-step so we can pick between the daily
      // and cluster endpoints based on the sub's advisory_only flag.
      // The cost is one extra round-trip on first load; subsequent
      // Prev/Next navs are single cluster fetches.
      let sub: Subscription | null = null
      try {
        const subsRes = await api.get<Subscription[]>('/farmer/my-subscriptions')
        sub = subsRes.data.find(s => s.id === subscriptionId) || null
        if (sub) { setSubscription(sub); setStartDate(sub.crop_start_date?.split('T')[0] || '') }
      } catch { /* leave subscription null; downstream renders the error state */ }

      if (sub?.advisory_only_mode) {
        try {
          const cluster = await api.get<AdvisoryDay>(
            `/farmer/advisory/cluster?subscription_id=${subscriptionId}&offset=${clusterOffset}`,
          )
          setAdvisory(cluster.data)
        } catch (e: unknown) {
          // 404 = cluster out of range (farmer tapped past the end).
          // Reset to current cluster; user sees the "Today" state.
          const err = e as { response?: { status?: number } }
          if (err?.response?.status === 404 && clusterOffset !== 0) {
            setClusterOffset(0)  // triggers re-run of load() via effect dep
          } else {
            setAdvisory(null)
          }
        }
      } else {
        try {
          const advisoryRes = await api.get<AdvisoryDay[]>('/farmer/advisory/today')
          const day = advisoryRes.data.find(a => a.subscription_id === subscriptionId)
          setAdvisory(day || null)
        } catch { setAdvisory(null) }
      }
    } finally { setLoading(false) }
  }

  async function saveStartDate() {
    if (!startDate || !startDate.trim()) {
      alert('Please choose a date. The start date cannot be removed once set.')
      return
    }
    setSavingDate(true)
    try {
      await api.put(`/farmer/subscriptions/${subscriptionId}/start-date`, {
        crop_start_date: new Date(startDate).toISOString()
      })
      await load()
    } catch (e: unknown) {
      const err = e as { response?: { data?: { detail?: string } } }
      alert(err.response?.data?.detail || 'Could not save start date')
    } finally { setSavingDate(false) }
  }

  async function answerConditional(questionId: string, answer: 'YES' | 'NO') {
    setAnsweringQuestion(questionId)
    try {
      await api.post('/farmer/advisory/conditional-answer', {
        subscription_id: subscriptionId,
        question_id: questionId,
        answer,
      })
      await load()  // Reload advisory with filtered practices
    } finally { setAnsweringQuestion(null) }
  }

  // 2026-05-21 — replaced per-practice + "Buy all" buttons with a
  // date-range bundle picker. Tapping Order on any pesticide card
  // (or adjuvant — L1=SPECIAL_INPUT) opens the picker for the
  // PESTICIDE basket; fertiliser cards open the FERTILIZER basket.
  // Picker computes the bundle server-side via /order-preview, then
  // routes to /order/new with the resolved practice_ids.
  function basketCategoryFor(l1: string | null | undefined): 'PESTICIDE' | 'FERTILIZER' | null {
    const u = (l1 || '').toUpperCase()
    if (u === 'PESTICIDE' || u === 'SPECIAL_INPUT') return 'PESTICIDE'
    if (u === 'FERTILIZER') return 'FERTILIZER'
    return null
  }
  // v2 (2026-09-22 Checkbox 3) — Hybrid mode routes to a per-practice
  // basket builder (Option 5) instead of the Regular-Mode date-range
  // orders page. The builder locks the tapped practice(s) in the
  // order and shows any other in-window candidates as opt-in
  // tickable rows — avoids the double-buy failure mode of the
  // date-range bundle when the farmer has ack'd some items offline.
  // Regular Mode subs keep the existing date-range flow.
  function openOrderFlow(
    practices: Practice[],
    timeline?: TimelineItem,
    orMutexCamps?: string[][],
  ) {
    const first = practices[0]
    if (!first) return
    const cat = basketCategoryFor(first.l1_type)
    if (!cat) return
    const isHybrid = !!(
      subscription?.advisory_only_mode && subscription?.in_app_orders_enabled
    )
    if (isHybrid) {
      // v2 (2026-09-23 OR-in-Checkbox3) — pass mutex camps. Encoded
      // as `A,B|C,D`: each camp is a comma-separated list of practice
      // ids; camps are separated by pipes. Basket-builder enforces
      // "ticking from one camp un-ticks all others."
      // Auto-detect the "shared OR button" flow: if practices span
      // MULTIPLE camps, treat as shared — no pre-tick; farmer must
      // make an explicit choice. Otherwise pre-tick the tapped
      // practices (per-item tap or AND group order).
      let preTickIds = practices.map(p => p.id)
      if (orMutexCamps && orMutexCamps.length > 1) {
        const campIndex = new Map<string, number>()
        orMutexCamps.forEach((camp, i) => camp.forEach(id => campIndex.set(id, i)))
        const distinctCamps = new Set<number>()
        for (const id of preTickIds) {
          const idx = campIndex.get(id)
          if (idx !== undefined) distinctCamps.add(idx)
        }
        if (distinctCamps.size > 1) preTickIds = []
      }
      const q = new URLSearchParams()
      if (preTickIds.length > 0) q.set('practice_ids', preTickIds.join(','))
      if (orMutexCamps && orMutexCamps.length > 1) {
        q.set('or_mutex', orMutexCamps.map(c => c.join(',')).join('|'))
      }
      if (clusterOffset !== 0) q.set('cluster_offset', String(clusterOffset))
      router.push(`/order/hybrid-builder/${subscriptionId}?${q.toString()}`)
      return
    }
    // Regular Mode — existing date-range flow.
    // Phase 3 of the Orders restructure (2026-06-02) — Advisory taps
    // route to the package's Orders page with the right accordion
    // pre-opened and the practice's date range prefilled.
    const todayIso = new Date().toISOString().split('T')[0]
    const toIso = (timeline?.to_date || '').slice(0, 10)
    const params = new URLSearchParams({
      tab: 'order',
      open: cat.toLowerCase(),
      date_from: todayIso,
    })
    if (toIso) params.set('date_to', toIso)
    router.push(`/crop-detail/${subscriptionId}/orders?${params.toString()}`)
  }

  function orderPractice(practice: Practice, timeline?: TimelineItem) {
    openOrderFlow([practice], timeline)
  }

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="w-8 h-8 border-2 border-green-600 border-t-transparent rounded-full animate-spin" />
    </div>
  )

  const hasStartDate = !!subscription?.crop_start_date

  return (
    <div className="min-h-screen bg-[#F5F0E8]">
      <PWAHeader title="Advisory" activeRole="FARMER" back={`/crop-detail/${subscriptionId}`} />
      {/* 2026-08-15 — pb-32 (was pb-24) leaves clearance for both the
          disclaimer strip AND the BottomNav below it. */}
      <div className="pt-16 pb-32">
        <ClientCropChip subscriptionId={subscriptionId} />

        {/* Phase 3 of the Orders restructure (2026-06-02) — Orders
            moved off the Advisory surface entirely. The crop dashboard
            now has its own Orders button that opens a dedicated three-
            tab page; placing them inline on Advisory crossed two
            mental contexts (what-to-do vs what-to-procure). Pre-sowing
            now lives as a sub-mode inside the Pesticide/Fertilizer
            accordions on that page. */}

        {/* Start date gate */}
        {!hasStartDate && (
          <div className="mx-4 mt-4 bg-amber-50 border border-amber-200 rounded-2xl p-5">
            <p className="font-semibold text-amber-800 text-sm mb-1">Set your crop start date</p>
            <p className="text-amber-600 text-xs mb-4">
              Advisory begins once you tell us when you sowed or transplanted.
            </p>
            <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)}
              className="w-full border border-amber-200 rounded-xl px-4 py-3 text-sm text-[#6B3F1F] bg-white focus:outline-none focus:ring-2 focus:ring-amber-400 mb-3" />
            <button onClick={saveStartDate} disabled={!startDate || savingDate}
              className="w-full py-3 rounded-xl text-white text-sm font-semibold disabled:opacity-50"
              style={{ background: '#3A7D44' }}>
              {savingDate ? 'Saving…' : 'Set start date and begin advisory'}
            </button>
          </div>
        )}

        {/* Active advisory */}
        {hasStartDate && advisory && (
          <div className="px-4 mt-4 space-y-8">
            {/* Day counter + farm size + reference. Annual packages
                anchor to crop_start_date so "Day N" (days after sowing)
                is the right label. Perennial packages are calendar-
                driven — "Day +N" would be meaningless, so we show
                today's date instead.
                2026-09-17 — farm size (acres or plant count) now
                sits between the day and the reference so an
                advisory-only farmer can hand the phone to the dealer
                and the dealer sizes the volume from the screen. Card
                is sticky in advisory-only mode (top: PWAHeader height)
                so it stays visible while scrolling the practice list. */}
            {(() => {
              const measure = subscription?.crop_measure ?? 'AREA_WISE'
              let sizeLabel: string | null = null
              if (measure === 'PLANT_WISE' && subscription?.number_of_plants != null) {
                sizeLabel = tFarm('plantsCount', { count: subscription.number_of_plants })
              } else if (measure !== 'PLANT_WISE' && subscription?.farm_area_acres != null) {
                const rawUnit = (subscription.area_unit || 'acres').toLowerCase().trim()
                const unit = (rawUnit === 'acres' || rawUnit === 'acre') ? tFarm('acres') : rawUnit
                sizeLabel = `${subscription.farm_area_acres} ${unit}`
              }
              const stickyWrap = subscription?.advisory_only_mode
                ? 'sticky top-16 z-30 bg-[#F5F0E8] -mx-4 px-4 py-2'
                : ''
              return (
                <div className={stickyWrap}>
                  <div className="bg-white rounded-2xl px-4 py-3 border border-[#DDD0B8] shadow-sm flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs text-[#7A8C7E]">{tLabel('today')}</p>
                      <p className="font-bold text-[#6B3F1F]">
                        {advisory.package_type === 'PERENNIAL'
                          ? new Date().toLocaleDateString(locale, { day: '2-digit', month: 'short', year: 'numeric' })
                          : `${tLabel('day')} ${advisory.day_offset}`}
                      </p>
                    </div>
                    {sizeLabel && (
                      <div className="text-center min-w-0">
                        <p className="text-xs text-[#7A8C7E]">{tLabel('cropSize')}</p>
                        <p className="font-bold text-[#6B3F1F] truncate">{sizeLabel}</p>
                      </div>
                    )}
                    <div className="text-right min-w-0">
                      <p className="text-xs text-[#7A8C7E]">{tLabel('reference')}</p>
                      <p className="text-xs font-mono text-[#6B3F1F] truncate">{advisory.reference_number || '—'}</p>
                    </div>
                  </div>
                </div>
              )
            })()}

            {/* Cluster navigation (2026-09-16, v1.6). Replaces the earlier
                horizontal date walker. Advisory-only farmers step through
                non-overlapping clusters of active timelines — one tap per
                chapter of the crop lifecycle. "Today" jumps back to the
                cluster containing today's date. */}
            {subscription?.advisory_only_mode && advisory?.cluster && (() => {
              const c = advisory.cluster
              const isEmpty = c.position === 'before_start'
                || c.position === 'after_end'
              const posKey = isEmpty ? 'clusterPositionNone'
                : c.position === 'past' ? 'clusterPositionPast'
                : c.position === 'future' ? 'clusterPositionFuture'
                : 'clusterPositionCurrent'
              return (
                <div className="bg-white rounded-2xl px-3 py-3 border border-[#DDD0B8] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      onClick={() => setClusterOffset(o => o - 1)}
                      disabled={!c.has_prev}
                      className="text-xs font-semibold text-[#6B3F1F] px-3 py-2 rounded-xl bg-[#F5F0E8] disabled:opacity-40 disabled:cursor-not-allowed active:scale-95">
                      ← {tAdvisoryOnly('clusterPrevious')}
                    </button>
                    <button
                      onClick={() => setClusterOffset(0)}
                      disabled={c.offset === 0}
                      className="text-xs font-semibold text-[#7D4196] px-3 py-2 rounded-xl bg-purple-50 border border-purple-200 disabled:opacity-40 disabled:cursor-not-allowed active:scale-95">
                      {tAdvisoryOnly('clusterToday')}
                    </button>
                    <button
                      onClick={() => setClusterOffset(o => o + 1)}
                      disabled={!c.has_next}
                      className="text-xs font-semibold text-[#6B3F1F] px-3 py-2 rounded-xl bg-[#F5F0E8] disabled:opacity-40 disabled:cursor-not-allowed active:scale-95">
                      {tAdvisoryOnly('clusterNext')} →
                    </button>
                  </div>
                  <div className="text-center">
                    <p className="text-[10px] uppercase tracking-wider font-semibold text-[#7A8C7E]">
                      {tAdvisoryOnly(posKey)}
                    </p>
                    {isEmpty ? (
                      // 2026-09-27 — pre-sowing / post-cycle empty
                      // states. Before start: name the crop start
                      // date, invite Next. After end: cycle
                      // concluded, invite Previous.
                      <p className="text-sm font-medium text-[#6B3F1F] mt-0.5">
                        {c.position === 'after_end'
                          ? tAdvisoryOnly('clusterAfterEnd')
                          : subscription?.crop_start_date
                            ? tAdvisoryOnly('clusterBeforeStart', {
                                date: fmtDate(
                                  subscription.crop_start_date.slice(0, 10),
                                  locale,
                                ),
                              })
                            : tAdvisoryOnly('clusterBeforeStartNoDate')}
                      </p>
                    ) : (() => {
                      // 2026-09-25 — cluster's day_to / date_to are
                      // the EXCLUSIVE upper endpoint (half-open
                      // windows). Display the LAST INCLUSIVE day so
                      // farmers see the range they actually cover.
                      // Collapse to single-day when the cluster
                      // spans just one day (from == to - 1).
                      const day_from = c.day_from as number
                      const day_to = c.day_to as number
                      const date_from = c.date_from as string
                      const date_to = c.date_to as string
                      const lastInclusiveDay = day_to - 1
                      const dateToInclusive = (() => {
                        const d = new Date(date_to + 'T00:00:00')
                        d.setDate(d.getDate() - 1)
                        return d.toISOString().slice(0, 10)
                      })()
                      const singleDay = day_from === lastInclusiveDay
                      return (
                        <>
                          <p className="text-sm font-bold text-[#6B3F1F] mt-0.5">
                            {singleDay
                              ? tAdvisoryOnly('clusterDaySingle', { day: day_from })
                              : tAdvisoryOnly('clusterDayRange', {
                                  from: day_from, to: lastInclusiveDay,
                                })}
                          </p>
                          <p className="text-[11px] text-[#7A8C7E] mt-0.5">
                            {singleDay
                              ? fmtDate(date_from, locale)
                              : `${fmtDate(date_from, locale)} – ${fmtDate(dateToInclusive, locale)}`}
                          </p>
                        </>
                      )
                    })()}
                  </div>
                </div>
              )
            })()}

            {/* "Buy all Pesticides / Fertilisers" buttons removed
                2026-05-21 — replaced by the per-card Order tap that
                opens a date-range bundling sheet. The farmer picks
                a TO date once; the bundle picks every unordered
                pesticide (or fertiliser) overlapping that window. */}

            {/* No active timelines today */}
            {advisory.timelines.length === 0 && (
              <div className="bg-white rounded-2xl p-6 text-center border border-[#DDD0B8] shadow-sm">
                <svg className="w-12 h-12 mx-auto text-[#DDD0B8]" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z"/>
                </svg>
                <p className="text-[#6B3F1F] font-semibold mt-3">{tEmpty('noAdviceToday')}</p>
                {nextDate?.next_date ? (
                  <>
                    <p className="text-[#7A8C7E] text-sm mt-2">{tEmpty('nextWindow')}</p>
                    <p className="text-[#6B3F1F] font-semibold text-base mt-1">
                      {new Date(nextDate.next_date).toLocaleDateString(locale, { day: '2-digit', month: 'short', year: 'numeric' })}
                    </p>
                    {nextDate.days_until !== undefined && (
                      <p className="text-[#7A8C7E] text-xs mt-1">
                        {tEmpty('inDays', { count: nextDate.days_until })}
                      </p>
                    )}
                  </>
                ) : nextDate?.reason === 'no_more_practices' ? (
                  <p className="text-[#7A8C7E] text-sm mt-2">{tEmpty('allDone')}</p>
                ) : (
                  <p className="text-[#7A8C7E] text-sm mt-2">{tEmpty('checkBack')}</p>
                )}
              </div>
            )}

            {/* Date-grouped sections. Order:
                  1. CHA / QA timelines first, newest triggered_at on top
                     (a fresh diagnosis or pundit response is what the
                     farmer just acted on — surface it immediately).
                  2. Then CCA timelines, latest to_date first.
                Timeline name / "(COPY)" suffix is internal jargon —
                farmer sees the actual date window + problem name
                instead. */}
            {[...advisory.timelines]
              .sort((a, b) => {
                const aIsCha = a.source === 'CHA' || a.source === 'QA'
                const bIsCha = b.source === 'CHA' || b.source === 'QA'
                if (aIsCha !== bIsCha) return aIsCha ? -1 : 1
                if (aIsCha && bIsCha) {
                  // newest CHA on top — fresh diagnosis / query response
                  // is the thing the farmer just acted on, surface it
                  // immediately. Falls back to from_date if triggered_at
                  // missing.
                  const aT = new Date(a.triggered_at || a.from_date || 0).getTime()
                  const bT = new Date(b.triggered_at || b.from_date || 0).getTime()
                  return bT - aT
                }
                // CCA — earliest from_date first (2026-09-18 field
                // feedback). Overlapping timelines in the same cluster
                // should surface in calendar order so the farmer reads
                // "what starts first" top-down. Previous rule was
                // latest to_date first, which surfaced a longer-window
                // timeline ending Oct 28 above a shorter one starting
                // Sep 28 in the same cluster. to_date as tie-break.
                const aFrom = new Date(a.from_date || 0).getTime()
                const bFrom = new Date(b.from_date || 0).getTime()
                if (aFrom !== bFrom) return aFrom - bFrom
                return new Date(a.to_date || 0).getTime()
                     - new Date(b.to_date || 0).getTime()
              })
              // 2026-09-29 — Hide TL sections that carry nothing
              // renderable. When cluster-level BL-03 dedup suppresses
              // every practice on a TL (e.g., standalone A absorbed
              // by a later TL's AND(A+B)), the section would
              // otherwise render an empty subheader + a stale
              // "no plans yet"-style message that reads as an app
              // bug to the farmer. Skip when practices is empty AND
              // there's no pending conditional Q AND no blank-path
              // Q — those two carry independent farmer-facing
              // affordances that render even without practices.
              .filter(tl => (
                (tl.practices?.length ?? 0) > 0
                || !!tl.has_pending_question
                || !!tl.blank_path_questions?.length
              ))
              .map(tl => (
              <div key={tl.id} id={`tl-${tl.id}`} className="scroll-mt-4">
                <div className="mb-3">
                  <div className="flex items-center gap-2">
                    <div className="h-px flex-1 bg-slate-200" />
                    <div className="flex items-center gap-1.5 px-2">
                      {tl.source === 'CHA' && (
                        <span className="text-xs font-bold text-[#D4682E] bg-red-50 px-1.5 py-0.5 rounded">🔬 CHA</span>
                      )}
                      {tl.source === 'QA' && (
                        <span className="text-xs font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded">🌾 Pundit</span>
                      )}
                      <p className="text-xs font-semibold text-[#6B3F1F] tracking-wide">
                        {timelineDateLabel(tl.from_date, tl.to_date, locale, tLabel('today'))}
                      </p>
                      {/* 2026-09-27 — Expired pill for TLs whose
                          window has closed. Cluster-level position
                          ("NOW" / "Earlier" / …) reflects the union
                          of all TLs in the cluster; an individual
                          TL inside a mixed-state cluster can be
                          past even while the cluster reads "NOW".
                          This pill removes the ambiguity at the TL
                          subheader — the practice cards below it
                          are already in read-only mode. */}
                      {tl.past_window && (
                        <span className="text-xs font-bold text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded">
                          {tLabel('timelineExpired')}
                        </span>
                      )}
                    </div>
                    <div className="h-px flex-1 bg-slate-200" />
                  </div>
                  {/* Problem name sits under the badge / date so the
                      farmer immediately knows which problem this set of
                      practices addresses. CCA timelines don't carry a
                      problem_name; the line is suppressed for them. */}
                  {tl.problem_name && (
                    <p className="text-center text-sm font-semibold text-[#6B3F1F] mt-1.5">
                      {tl.problem_name}
                    </p>
                  )}
                  {/* 2026-07-02 — Phase 2C merge chip. Shown when
                      BL-03 folded one or more sibling TLs' OR options
                      into this timeline's merged card. Explains the
                      wider window without cluttering the main row. */}
                  {tl.merged_from_tl_names && tl.merged_from_tl_names.length > 0 && (
                    <p className="text-center text-[11px] text-emerald-700 mt-1 italic">
                      {tLabel('coversAlso', { names: tl.merged_from_tl_names.join(', ') })}
                    </p>
                  )}
                </div>

                {/* BL-02: Show conditional question BEFORE practices */}
                {tl.has_pending_question && tl.pending_conditional_question ? (
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 mb-3">
                    <p className="text-xs font-semibold text-amber-700 mb-2 uppercase tracking-wide">{tEmpty('quickCheck')}</p>
                    <p className="font-medium text-[#6B3F1F] text-sm leading-relaxed mb-4">
                      {tl.pending_conditional_question.question_text}
                    </p>
                    <div className="flex gap-3">
                      <button
                        onClick={() => answerConditional(tl.pending_conditional_question!.question_id, 'NO')}
                        disabled={answeringQuestion === tl.pending_conditional_question.question_id}
                        className="flex-1 py-3 rounded-xl border-2 border-red-200 bg-red-50 text-red-700 font-bold disabled:opacity-50">
                        ✗ No
                      </button>
                      <button
                        onClick={() => answerConditional(tl.pending_conditional_question!.question_id, 'YES')}
                        disabled={answeringQuestion === tl.pending_conditional_question.question_id}
                        className="flex-1 py-3 rounded-xl border-2 border-green-500 bg-green-600 text-white font-bold disabled:opacity-50">
                        ✓ Yes
                      </button>
                    </div>
                    {answeringQuestion === tl.pending_conditional_question.question_id && (
                      <p className="text-xs text-amber-600 text-center mt-2">Updating your advisory…</p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {groupTimelinePractices(tl.practices).map(row => {
                      // 2026-11-25 — "Recently updated" chip renders
                      // for 5 days after a CM/CA force-push rewrote
                      // this timeline's snapshot content.
                      const recentlyUpdated = tl.force_pushed_at
                        ? (Date.now() - new Date(tl.force_pushed_at).getTime() < 5 * 86400 * 1000)
                        : false
                      if (row.kind === 'standalone' && row.practice) {
                        const p = row.practice
                        return (
                          <PracticeCard
                            key={p.id}
                            practice={p}
                            onOrder={() => orderPractice(p, tl)}
                            isOrdering={orderingPractice === p.id}
                            ordered={orderSuccess === p.id}
                            subscriptionId={subscriptionId}
                            timelineLineageId={tl.lineage_id}
                            onAckChanged={load}
                            advisoryOnly={!!subscription?.advisory_only_mode}
                            enableInAppOrders={!subscription?.advisory_only_mode || !!subscription?.in_app_orders_enabled}
                            pastWindow={!!tl.past_window}
                            timelineFromDate={tl.from_date}
                            timelineToDate={tl.to_date}
                            recentlyUpdated={recentlyUpdated}
                          />
                        )
                      }
                      // Relation row
                      return (
                        <RelationGroup
                          key={row.relation_id}
                          relationType={row.relation_type || 'OR'}
                          parts={row.parts || []}
                          orderingPractice={orderingPractice}
                          orderSuccess={orderSuccess}
                          pastWindow={!!tl.past_window}
                          timelineFromDate={tl.from_date}
                          timelineToDate={tl.to_date}
                          onOrder={(ids, orMutexCamps) => {
                            // Relation-group order tap. Regular Mode
                            // still uses the group button (bundles by
                            // date-range). Hybrid path threads through
                            // the basket-builder; orMutexCamps carries
                            // the OR camp structure when the tap
                            // originated from an OR context (shared OR
                            // button, or per-item Order button inside
                            // a compound-in-OR).
                            const idSet = new Set(ids)
                            const groupPractices = (tl.practices || []).filter(p => idSet.has(p.id))
                            if (groupPractices.length) openOrderFlow(groupPractices, tl, orMutexCamps)
                          }}
                          subscriptionId={subscriptionId}
                          timelineLineageId={tl.lineage_id}
                          advisoryOnly={!!subscription?.advisory_only_mode}
                          enableInAppOrders={!subscription?.advisory_only_mode || !!subscription?.in_app_orders_enabled}
                          onAckChanged={load}
                        />
                      )
                    })}
                    {tl.practices.length === 0 && !tl.blank_path_questions?.length && (
                      <div className="bg-[#F5F0E8] rounded-xl px-4 py-3 text-center">
                        <p className="text-xs text-[#7A8C7E]">
                          {(tl.suppressed_count ?? 0) > 0
                            ? tEmpty('coveredElsewhere')
                            : tEmpty('noPlansYet')}
                        </p>
                      </div>
                    )}
                    {/* Per spec §6.4: question-specific warm message after blank-path answer */}
                    {tl.blank_path_questions?.map(bp => (
                      <div key={bp.question_id} className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 mt-2">
                        <p className="text-xs text-amber-700 font-medium">
                          {tEmpty.rich('youAnsweredQuestion', {
                            answer: bp.farmer_answer,
                            question: bp.question_text,
                            strong: chunks => <span className="font-bold">{chunks}</span>,
                          })}
                        </p>
                        <p className="text-xs text-amber-600 mt-1">
                          {tEmpty('askAgainTomorrow')}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}

            {/* Ongoing panel (2026-09-16, v1.6). Persistent across all
                clusters — holds frequency + event-triggered practices
                (recurring fertigation, CHA/QA response windows) that
                don't fit any single cluster's date range. Collapsed by
                default so the cluster's fresh work stays the primary
                focus; tap the header to peek at what's continuously
                running in the background. */}
            {subscription?.advisory_only_mode
              && advisory.ongoing_timelines
              && advisory.ongoing_timelines.length > 0 && (
              <OngoingPanel
                timelines={advisory.ongoing_timelines}
                subscriptionId={subscriptionId}
                onAckChanged={load}
                locale={locale}
                tLabel={tLabel}
                enableInAppOrders={!subscription?.advisory_only_mode || !!subscription?.in_app_orders_enabled}
              />
            )}

            {/* Phase 3+ (2026-06-02) — Diagnose / My Orders quick links
                removed. The crop dashboard already exposes both as
                primary tiles; surfacing them again here was visual
                noise that competed with the actual advisory content. */}
          </div>
        )}
      </div>
      {/* 2026-08-15 — Fixed disclaimer strip above BottomNav. Small,
          low-emphasis copy per user direction: not to be highlighted,
          just always visible. Legal/political safety for client orgs
          that publish advisories but can't vouch for outcomes. TODO
          localise via a translation key when translations are next
          refreshed. */}
      <div
        className="fixed left-0 right-0 z-40 bg-[#F5F0E8]/95 backdrop-blur-sm border-t border-[#DDD0B8] px-4 py-1.5 text-[10px] text-[#7A8C7E] text-center leading-tight"
        style={{ bottom: 'calc(56px + env(safe-area-inset-bottom))' }}
      >
        {tPage('disclaimerFooter')}
      </div>
      <BottomNav color="#3A7D44" />

      {bundleSheet && (
        <BundleOrderSheet
          subscriptionId={subscriptionId}
          category={bundleSheet.category}
          // Default TO date = end of the latest visible timeline window.
          // The picker clamps to package_end (from /order-preview).
          defaultToDate={(() => {
            if (!advisory) return null
            const tos = advisory.timelines.map(t => t.to_date).filter(Boolean) as string[]
            if (tos.length === 0) return null
            return tos.reduce((max, d) => d > max ? d : max).split('T')[0]
          })()}
          onClose={() => setBundleSheet(null)}
          onConfirm={(practiceIds, toDate) => {
            setBundleSheet(null)
            const todayIso = new Date().toISOString().split('T')[0]
            router.push(
              `/order/new/${subscriptionId}`
              + `?practice_ids=${practiceIds.join(',')}`
              + `&order_type=${bundleSheet.category}`
              + `&date_from=${todayIso}`
              + `&date_to=${toDate}`,
            )
          }}
        />
      )}
    </div>
  )
}

// ── Bundle order sheet ────────────────────────────────────────────────────
//
// Opens when the farmer taps Order on any pesticide / fertiliser /
// adjuvant card. The farmer picks a TO date; this sheet calls
// /order-preview to compute the bundle (every unordered practice in
// the category whose timeline overlaps [today, to_date]) and shows
// a live count. Confirm hands off to /order/new with the bundled
// practice_ids — the dealer-picker continues from there.
function BundleOrderSheet({
  subscriptionId, category, defaultToDate, onClose, onConfirm,
}: {
  subscriptionId: string
  category: 'PESTICIDE' | 'FERTILIZER'
  defaultToDate: string | null
  onClose: () => void
  onConfirm: (practiceIds: string[], toDate: string) => void
}) {
  const todayIso = new Date().toISOString().split('T')[0]
  const [toDate, setToDate] = useState<string>(defaultToDate || todayIso)
  const [preview, setPreview] = useState<{
    count: number
    practices: { id: string }[]
    package_end_date: string | null
    excluded_already_ordered: number
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!toDate) return
    setLoading(true); setError(null)
    const ctrl = new AbortController()
    api.get(
      `/farmer/subscriptions/${subscriptionId}/order-preview`
      + `?category=${category}&to_date=${toDate}`,
      { signal: ctrl.signal },
    )
      .then(r => setPreview(r.data as typeof preview))
      .catch((err: unknown) => {
        if ((err as { code?: string })?.code === 'ERR_CANCELED') return
        const e = err as {
          response?: { status?: number; data?: { detail?: unknown } }
          message?: string
        }
        const detail = e?.response?.data?.detail
        const status = e?.response?.status
        if (typeof detail === 'string') setError(detail)
        else if (detail && typeof detail === 'object') {
          const m = (detail as { message?: string }).message
          setError(m || JSON.stringify(detail))
        }
        else setError(`Preview failed${status ? ` (HTTP ${status})` : ''}: ${e?.message || 'unknown error'}`)
      })
      .finally(() => setLoading(false))
    return () => ctrl.abort()
  }, [toDate, category, subscriptionId])

  const label = category === 'PESTICIDE' ? 'Pesticides + Adjuvants' : 'Fertilisers'
  const canConfirm = !loading && !error && preview != null && preview.count > 0

  return (
    <div className="fixed inset-0 z-[60] bg-black/40 flex items-end"
      onClick={onClose}>
      <div className="bg-white w-full rounded-t-3xl p-5 max-w-lg mx-auto"
        onClick={e => e.stopPropagation()}>
        <p className="font-bold text-[#6B3F1F] text-base">Choose date range</p>
        <p className="text-xs text-[#7A8C7E] mt-1">
          One {category === 'PESTICIDE' ? 'pesticide' : 'fertiliser'} order for everything you&apos;ll need between these dates. <span className="font-medium">{label}</span> are included.
        </p>

        <div className="mt-4 grid grid-cols-2 gap-3">
          <div>
            <p className="text-xs text-[#7A8C7E] mb-1">From</p>
            <div className="border border-[#DDD0B8] rounded-xl px-3 py-2.5 text-sm text-[#6B3F1F] bg-[#F5F0E8]">
              Today
            </div>
          </div>
          <div>
            <p className="text-xs text-[#7A8C7E] mb-1">To</p>
            <input
              type="date"
              value={toDate}
              min={todayIso}
              max={preview?.package_end_date || undefined}
              onChange={e => setToDate(e.target.value)}
              className="w-full border border-[#DDD0B8] rounded-xl px-3 py-2.5 text-sm text-[#6B3F1F] focus:outline-none focus:border-[#3A7D44]" />
          </div>
        </div>

        <div className="mt-3 bg-[#F5F0E8] rounded-xl px-4 py-3">
          {loading ? (
            <p className="text-sm text-[#7A8C7E]">Calculating…</p>
          ) : error ? (
            <p className="text-sm text-[#D4682E]">{error}</p>
          ) : preview ? (
            <>
              <p className="text-sm font-semibold text-[#6B3F1F]">
                {preview.count} {preview.count === 1 ? 'option' : 'options'} will be in this order
              </p>
              {preview.count > 0 && (
                <p className="text-[11px] text-[#7A8C7E] mt-0.5 leading-snug">
                  The dealer may pick between alternatives — your final list could be shorter.
                </p>
              )}
              {preview.count === 0 && (
                <p className="text-xs text-[#7A8C7E] mt-1">
                  {preview.excluded_already_ordered > 0
                    ? "Everything in this window is already in another order. Pick a later TO date if you want to add more."
                    : "No options match this date range yet. Extend the TO date."}
                </p>
              )}
              {preview.excluded_already_ordered > 0 && preview.count > 0 && (
                <p className="text-xs text-[#7A8C7E] mt-1">
                  {preview.excluded_already_ordered} {preview.excluded_already_ordered === 1 ? 'option' : 'options'} already in an existing order — not shown.
                </p>
              )}
            </>
          ) : null}
        </div>

        <div className="grid grid-cols-2 gap-3 mt-5">
          <button onClick={onClose}
            className="py-3 rounded-xl border border-[#DDD0B8] text-[#6B3F1F] text-sm font-semibold">
            Cancel
          </button>
          <button
            onClick={() => preview && onConfirm(preview.practices.map(p => p.id), toDate)}
            disabled={!canConfirm}
            className="py-3 rounded-xl text-white text-sm font-semibold disabled:opacity-40"
            style={{ background: '#3A7D44' }}>
            Continue →
          </button>
        </div>
      </div>
    </div>
  )
}

// 2026-06-21 — Advisory status chip now maps onto the Manage tab's
// four pills (Routed / For Approval / Returned / Ready for pickup) so
// the farmer sees the same vocabulary on both surfaces. The chip is a
// shortcut to the corresponding Manage pill — tap routes directly to
// /crop-detail/{sub}/orders?tab=manage&pill=…
type ManagePill = 'routed' | 'approval' | 'returned' | 'pickup'

const MANAGE_PILL_TONE: Record<ManagePill, { bg: string; fg: string }> = {
  routed:   { bg: '#dbeafe', fg: '#1e40af' },  // blue
  approval: { bg: '#ede9fe', fg: '#5b21b6' },  // purple
  returned: { bg: '#fee2e2', fg: '#991b1b' },  // red
  pickup:   { bg: '#d1fae5', fg: '#065f46' },  // emerald
}

// Returns the pill a fulfilment maps to, or null when the item is
// terminal-received (chip drops off — nothing left for the farmer to do).
function fulfilmentToPill(f: Fulfilment): ManagePill | null {
  if (f.farmer_received_at) return null
  switch (f.status) {
    case 'PENDING':
    case 'AVAILABLE':
    case 'POSTPONED':
      // 2026-08-12 — is_returned_to_farmer override only applies to
      // items still in the dealer's pre-approval phase. When the order
      // came back to the farmer (farmer cancel / dealer decline /
      // facilitator decline), those items are technically PENDING on
      // the source order but no dealer is processing them — farmer
      // holds them and needs to Send-to-another-dealer or Discard.
      // 2026-08-18 scope fix: for APPROVED items (in pickup lifecycle)
      // the order-level flag doesn't apply — those items live on their
      // own status regardless of what returned siblings triggered.
      return f.is_returned_to_farmer ? 'returned' : 'routed'
    case 'SENT_FOR_APPROVAL':
      return 'approval'
    case 'NOT_AVAILABLE':
    case 'REJECTED':
      return 'returned'
    case 'APPROVED':
      // 2026-08-18 — Batch-level gate. Advisory pickup chip only fires
      // when EVERY item in the batch has been Final-Confirmed —
      // matches the Manage → Ready-for-pickup pill (per-batch packing
      // list, one farmer trip). An individual FC on one item while
      // siblings await FC stays as "Routed". Item-level
      // final_confirmed_at kept only for legacy fallback.
      return f.batch_all_final_confirmed ? 'pickup' : 'routed'
    case 'NOT_NEEDED':
      // 2026-06-29 — OR alternative the dealer didn't pick. Not a
      // farmer-actionable state; no pill. The chosen leg's chip
      // tells the farmer what they're actually getting.
      return null
  }
}

// Advisory-Only v1.7 (2026-09-17) — math-notation separators inside
// Relation groups. Farmers with limited literacy pick up "A + B"
// and "A OR B" faster than reading "APPLY BOTH TOGETHER" text.
// The symbols are the operator; the container tint (green AND vs
// blue OR) reinforces the semantic. Sub-headers are dropped in
// advisory-only mode; only the top-level "CHOOSE ONE" header stays
// as the group name.
function BigPlusSeparator() {
  return (
    <div className="flex items-center gap-3 px-4 py-2 bg-emerald-50/30">
      <div className="h-0.5 flex-1 bg-emerald-200" />
      <span className="text-3xl font-bold text-emerald-600 leading-none">+</span>
      <div className="h-0.5 flex-1 bg-emerald-200" />
    </div>
  )
}
function BigOrSeparator() {
  return (
    <div className="flex items-center gap-3 px-4 py-2">
      <div className="h-0.5 flex-1 bg-blue-200" />
      <span className="text-base font-bold text-blue-700 tracking-widest">OR</span>
      <div className="h-0.5 flex-1 bg-blue-200" />
    </div>
  )
}

function PracticeCard({
  practice, onOrder, isOrdering, ordered,
  subscriptionId, timelineLineageId, onAckChanged,
  labelOverride, advisoryOnly = false,
  enableInAppOrders,
  collapsed = false, onToggleCollapsed,
  insideContainer = false,
  purchaseCrossOptionLocked = false,
  pastWindow = false,
  hideAckFooter = false,
  hideDoneAck = false,
  timelineFromDate,
  timelineToDate,
  recentlyUpdated = false,
}: {
  practice: Practice
  onOrder: () => void
  isOrdering: boolean
  ordered: boolean
  subscriptionId: string
  timelineLineageId: string | undefined
  onAckChanged: () => void
  // 2026-11-25 — true when the parent Timeline's snapshot was
  // force-pushed by CM/CA within the last 5 days. Renders a small
  // "Recently updated" chip on the practice card so the farmer
  // notices the guidance changed. No version numbers, no diff —
  // the SE/CM owns the editorial decision (per 2026-11-25 design).
  recentlyUpdated?: boolean
  // 2026-10-30 — Fertigation practices (NPK dosages + products)
  // show "N applications" derived from FERTIGATION_INTERVAL +
  // timeline window. Null when not fertigation or inputs missing.
  timelineFromDate?: string
  timelineToDate?: string
  purchaseCrossOptionLocked?: boolean
  // 2026-09-27 — Past-window read-only mode. When true (today >=
  // timeline.to_date under half-open semantics), the Order button
  // is hidden, purchase + done ack pills are disabled, and the
  // Brands screen (still reachable for reference) renders read-only.
  pastWindow?: boolean
  // v2 (2026-09-22 Checkbox 3) — whether in-app ordering is available
  // for this practice. Default: `!advisoryOnly` (Regular Mode has
  // orders; pure Advisory-Only does not). Hybrid callers pass true
  // explicitly so the Order button + Manage-status pill light up
  // while the inputs-shown-upfront layout of Advisory-Only stays.
  enableInAppOrders?: boolean
  // 2026-06-26 — Replaces the L2 label when set. Used by the
  // pure-OR collapsed render to show "Microbial Pesticide or
  // Botanical Pesticide" on a single card instead of asking the
  // farmer to pick a leg (OR is a dealer-side decision; farmer's
  // authority ends at Package selection).
  labelOverride?: string
  // 2026-09-16 — Advisory-Only Mode. When true, hides the Order
  // button + Manage-status pill on this card. Brands button (v1.2)
  // will render here in the alternative branch.
  advisoryOnly?: boolean
  // 2026-09-16 — Advisory-Only Mode (v1.4): accordion behavior.
  // When onToggleCollapsed is set, the header becomes tappable, a
  // chevron indicator renders on the right, and the details block
  // + ack footer hide when collapsed=true. Only ever used inside
  // Relation groups on advisory-only subs; standalone cards omit
  // both props and render fully expanded.
  collapsed?: boolean
  onToggleCollapsed?: () => void
  // 2026-09-16 — Advisory-Only Mode (v1.4): when rendered inside an
  // "Apply together" AND container, strip the outer border / shadow
  // / rounded corners so the nested card looks like a row within
  // the parent container instead of a bordered card-inside-card.
  insideContainer?: boolean
  // 2026-09-29 — Suppress the per-card PracticeAckFooter. Used by
  // AND-container callsites in Regular Mode that consolidate a
  // group-level "I've done this" (GroupAckFooter) below all
  // sibling cards — matches the "APPLY BOTH TOGETHER" semantic.
  hideAckFooter?: boolean
  // 2026-10-06 — Suppress only the per-row "I've done this" pill +
  // its hint; keep the "I've purchased this" pill + inline photo
  // row visible. Used by AND-container callsites in Advisory-Only
  // Mode so each leg can record its own brand + photo via the
  // Brands screen while the group-level GroupAckFooter still owns
  // "I've done this".
  hideDoneAck?: boolean
}) {
  const router = useRouter()
  const tEl = useTranslations('practice.element')
  const tPill = useTranslations('orders.cropOrders.manage.pill')
  const tAction = useTranslations('practice.action')
  const tAdvisoryOnlyLocal = useTranslations('advisoryOnly')
  const elementLabel = (et: string) => tEl.has(et) ? tEl(et) : humanizeType(et)
  const tL2 = useTranslations('practice.l2')
  const colour = L0_BG[practice.l0_type] || '#3A7D44'
  // v2 (2026-09-22 Checkbox 3) — resolve `enableInAppOrders` with the
  // Regular-vs-pure-Advisory-Only default. Hybrid callers override.
  const canOrderInApp = enableInAppOrders ?? !advisoryOnly
  // 2026-07-11 — L2 fallback ladder: backend `l2_name_loc` (Cosh-
  // sourced) → i18n `practice.l2.<ENUM>` (covers the enums Cosh hasn't
  // shipped: GENERAL_INSTRUCTIONS, MEDIA_*) → humanized enum.
  const l2Label =
    practice.l2_name_loc
    || (practice.l2_type && tL2.has(practice.l2_type) ? tL2(practice.l2_type) : null)
    || humanizeType(practice.l2_type)
  const fulf = practice.fulfilment ?? null
  // 2026-06-21 — Status chip now reuses the Manage tab's 4 pill names
  // (Routed / For Approval / Returned / Ready for pickup). Tapping the
  // chip navigates to the matching pill on Manage instead of opening a
  // bottom sheet — keeps the farmer in one mental model.
  const pillName = fulf ? fulfilmentToPill(fulf) : null
  const pillTone = pillName ? MANAGE_PILL_TONE[pillName] : null
  // 2026-06-21 — INPUT details (brand, dose, formulation etc.) stay
  // hidden until the farmer has actually picked up the item. The risk
  // is otherwise that someone else sees the queued purchase and tries
  // to claim it at the dealer's shop before the rightful farmer gets
  // there. Once farmer_received_at is stamped, the transaction is
  // sealed and details can surface.
  const isPurchasable = practice.l0_type === 'INPUT'
  const pickedUp = !!fulf?.farmer_received_at
  // 2026-09-16 — Advisory-Only Mode (v1.3): no purchase moment exists,
  // so the "hide until picked up" gate for INPUT cards would leave the
  // farmer with nothing but an L2 label. Always render details in
  // advisory-only; the advisoryOnly-branch filter below controls what
  // shows within the block.
  const detailsVisible =
    practice.elements.length > 0 &&
    (advisoryOnly || !isPurchasable || pickedUp)

  // 2026-09-17 (v1.9) — chemistry identifier line, both modes,
  // always visible when composable. Sits directly under the L2
  // label as the primary specification of the recommended input.
  const chemistryLine = composeChemistryIdentifier(practice.elements)
  // 2026-09-16 — v1.4 accordion (advisory-only, inside a Relation).
  // Synopsis line renders on collapsed cards when SE authored a brand
  // or dose, so the farmer can identify each leg without expanding.
  // v2 (2026-09-23 OR-in-Checkbox3): once the farmer has recorded a
  // purchase (manual ack with a brand OR in-app order pickup), the
  // synopsis flips to "Purchased: <brand>" so the SE's recommended
  // brand no longer misleads. The recorded brand is truth-of-record.
  const purchasedBrandForSynopsis =
    practice.purchased_brand_name || practice.purchased_brand_text || null
  const synopsisLine = (advisoryOnly && collapsed)
    ? (purchasedBrandForSynopsis
        ? `${tAdvisoryOnlyLocal('purchasedShort')}: ${purchasedBrandForSynopsis}`
        : computeSynopsis(practice.elements, tAdvisoryOnlyLocal('suggested')))
    : null
  // v2 (2026-09-23 OR-in-Checkbox3) — sibling lockout: when this card
  // is the LOSING side of an OR pair (farmer committed elsewhere),
  // dim the entire card so the farmer sees at a glance that this
  // alternative is no longer in play. Only applies to cards that
  // aren't themselves purchased (the chosen side keeps full opacity).
  const orSiblingLocked = purchaseCrossOptionLocked
    && !practice.purchased_at
    && !practice.purchase_locked_by_order
  const dimCls = orSiblingLocked ? ' opacity-60' : ''
  const outerCls = (insideContainer
    ? 'bg-white'
    : 'bg-white rounded-2xl border border-[#DDD0B8] shadow-sm overflow-hidden'
  ) + dimCls
  return (
    <div className={outerCls}>
      <div
        className={`flex items-center gap-3 px-4 py-3.5 ${onToggleCollapsed ? 'cursor-pointer active:bg-slate-50' : ''}`}
        onClick={onToggleCollapsed}
        role={onToggleCollapsed ? 'button' : undefined}
        tabIndex={onToggleCollapsed ? 0 : undefined}
        onKeyDown={onToggleCollapsed
          ? e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onToggleCollapsed()
              }
            }
          : undefined}
      >
        <div className="w-2 h-8 rounded-full flex-shrink-0" style={{ background: colour }} />
        <div className="flex-1 min-w-0">
          {(recentlyUpdated
            || practice.is_special_input
            || (practice.frequency_days != null && practice.frequency_days > 0)) && (
            <div className="flex items-center gap-2 flex-wrap">
              {recentlyUpdated && (
                <span className="text-xs bg-sky-100 text-sky-700 border border-sky-200 px-2 py-0.5 rounded-full">
                  Recently updated
                </span>
              )}
              {practice.is_special_input && (
                <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full">Adjuvant</span>
              )}
              {practice.frequency_days != null && practice.frequency_days > 0 && (
                <span className="text-xs bg-amber-100 text-amber-700 border border-amber-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99"/>
                  </svg>
                  {practice.frequency_days === 1 ? 'Every day' : `Every ${practice.frequency_days} days`}
                </span>
              )}
            </div>
          )}
          <p className="text-sm font-medium text-[#6B3F1F] mt-1">
            {labelOverride || l2Label || 'General Advisory'}
          </p>
          {chemistryLine && (
            <p className="text-sm font-bold text-[#6B3F1F] mt-0.5 truncate">
              {chemistryLine}
            </p>
          )}
          {synopsisLine && (
            <p className="text-xs text-[#7A8C7E] mt-0.5 truncate">{synopsisLine}</p>
          )}
        </div>
        {/* Top-right controls block (v2 2026-09-22 Checkbox 3).
            Stacks vertically (Order on top, Brands below) so hybrid
            mode fits both without truncating on narrow phones.
            Pure Advisory-Only shows only Brands (or the Brand-Locked
            pill). Regular Mode shows only the Order button / status
            pill. Hybrid shows both.
            Brands is disabled once the farmer has signalled purchase
            (either the auto-lock from an in-app pickup — reflected
            in `purchase_locked_by_order` — or the manual "I've
            purchased this" ack — reflected in `purchased_at`). Once
            purchased the brand info is no longer decision-support;
            it's history, and the receipt is already elsewhere.
            Fertilisers/pesticides only; seeds are handled by the
            crop-dashboard Recommended Seed Varieties tile. */}
        {practice.l0_type === 'INPUT' && (advisoryOnly || canOrderInApp) && (
          <div className="flex flex-col gap-1.5 shrink-0 items-end">
            {/* Order button / status pill — visible whenever in-app
                ordering is available (Regular Mode + hybrid). */}
            {canOrderInApp && (
              pillName && pillTone ? (
                <button
                  onClick={e => {
                    e.stopPropagation()
                    router.push(`/crop-detail/${subscriptionId}/orders?tab=manage&pill=${pillName}`)
                  }}
                  className="text-xs font-semibold px-3 py-2 rounded-xl"
                  style={{ background: pillTone.bg, color: pillTone.fg }}>
                  {tPill(pillName)}
                  {fulf?.status === 'POSTPONED' && fulf.postpone_days_remaining != null
                    ? ` · ${fulf.postpone_days_remaining}d` : ''}
                </button>
              ) : !fulf && !practice.is_purchased && !practice.purchased_at
                    && !purchaseCrossOptionLocked && !pastWindow ? (
                // v2 (2026-09-23 complex-in-Checkbox3): also hide the
                // Order button on the LOSING side of an OR pair —
                // committing offline elsewhere means this practice is
                // no longer in play; ordering it would be a double-buy.
                // 2026-09-27: also hidden on past-window TLs — the
                // application window has closed; ordering after the
                // fact makes no advisory sense.
                <button
                  onClick={e => { e.stopPropagation(); onOrder() }}
                  disabled={isOrdering || ordered}
                  className="text-xs font-semibold text-white px-3 py-2 rounded-xl disabled:opacity-60"
                  style={{ background: ordered ? '#16a34a' : '#3A7D44' }}>
                  {ordered ? tAction('ordered') : isOrdering ? '…' : tAction('order')}
                </button>
              ) : null
            )}
            {/* Brands button — pure Advisory-Only + hybrid. Disabled
                once the farmer has signalled purchase. Brand-Locked
                pill replaces it when the SE has locked the brand. */}
            {advisoryOnly && practice.l1_type !== 'SEED' && (
              practice.is_brand_locked ? (
                <button
                  type="button"
                  disabled
                  onClick={e => e.stopPropagation()}
                  className="text-xs font-semibold px-3 py-2 rounded-xl bg-slate-100 text-slate-500 border border-slate-200 cursor-not-allowed">
                  🔒 {tAdvisoryOnlyLocal('brandsButtonLocked')}
                </button>
              ) : (practice.purchase_locked_by_order || purchaseCrossOptionLocked) ? (
                // v2 (2026-09-23 Option A) — Brands button is disabled
                // ONLY when the practice is order-locked (in-app
                // pickup received; state is truly immutable). After a
                // manual ack the button stays enabled so the farmer
                // can re-open the Brands screen to change / edit their
                // recorded brand or photo without having to un-tick
                // first.
                // v2 (2026-09-23 OR-in-Checkbox3) — also disabled when
                // the farmer has committed to a SIBLING option in the
                // OR pair (manual ack OR in-app order on side A locks
                // out side B's Brands too, since only one of the pair
                // can be bought).
                <button
                  type="button"
                  disabled
                  onClick={e => e.stopPropagation()}
                  title={purchaseCrossOptionLocked
                    ? tAdvisoryOnlyLocal('brandsButtonDisabledOrSibling')
                    : tAdvisoryOnlyLocal('brandsButtonDisabledHint')}
                  className="text-xs font-semibold px-3 py-2 rounded-xl bg-purple-50 text-purple-400 border border-purple-100 cursor-not-allowed opacity-60">
                  {tAdvisoryOnlyLocal('brandsButton')}
                </button>
              ) : (
                <button
                  onClick={e => {
                    e.stopPropagation()
                    // Navigate with ack context (lineage + occurrence
                    // date) + existing ack state (brand + text +
                    // photo, when present) so the Brands screen can
                    // both POST the ack on Save AND pre-populate for
                    // edit mode.
                    const q = new URLSearchParams({
                      lineage: timelineLineageId || '',
                      date: practice.occurrence_date || '',
                    })
                    if (practice.purchased_brand_cosh_id) {
                      q.set('brand', practice.purchased_brand_cosh_id)
                    }
                    if (practice.purchased_brand_text) {
                      q.set('text', practice.purchased_brand_text)
                    }
                    // 2026-09-25: `?photo=` no longer passed — the
                    // Brands screen dropped its photo section; photo
                    // capture lives inline on the practice card now.
                    // 2026-09-27: signal past-window so the Brands
                    // screen renders read-only (list visible, actions
                    // disabled).
                    if (pastWindow) q.set('past', '1')
                    // 2026-10-30 — NPK dosage practices get the ranked
                    // Mixed + Straights picker screen, not the regular
                    // Brands list (which short-circuits with empty
                    // brands because NPK practices have no COMMON_NAME).
                    const route = _NPK_DOSAGE_L2_TYPES.has(practice.l2_type || '')
                      ? 'npk-brands'
                      : 'brands'
                    router.push(`/advisory/${subscriptionId}/${route}/${practice.id}?${q.toString()}`)
                  }}
                  className="text-xs font-semibold px-3 py-2 rounded-xl bg-purple-100 text-purple-800 border border-purple-200">
                  {tAdvisoryOnlyLocal('brandsButton')}
                </button>
              )
            )}
          </div>
        )}
        {/* 2026-09-16 — v1.4 accordion chevron. Rotates 180° when the
            card is expanded so the affordance state is legible from
            across the screen. Placed AFTER the Brands / Order button
            so those tap targets remain finger-easy. */}
        {onToggleCollapsed && (
          <svg
            className={`w-5 h-5 text-[#7A8C7E] shrink-0 transition-transform ${collapsed ? '' : 'rotate-180'}`}
            fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"
            aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7"/>
          </svg>
        )}
      </div>

      {/* 2026-06-06 — Post-purchase brand summary on the card itself.
          What the farmer most needs to see — brand + manufacturer —
          is visible without expanding. Common Name (SE authoring
          vocabulary) is intentionally NOT shown here; it's filtered
          out of the details below too.
          2026-06-21 — Gated on pickedUp (farmer_received_at) too:
          before pickup we hide brand identity to avoid third-party
          interception of the queued purchase at the dealer's shop.
          2026-09-16 — v1.4 accordion: also gate on !collapsed.
          2026-09-25 — extended to the MANUAL-ACK case too so both
          in-app-received and manually-ack'd purchases render brand +
          manufacturer in the same position (above the bullets). Pre-
          this, manual ack showed brand as an inline text row below
          the checkboxes — inconsistent + wrong mental order. */}
      {!collapsed && (() => {
        const orderLockedBrand = pickedUp ? (fulf?.brand_name || null) : null
        const manualAckBrand = practice.purchased_brand_name
          || practice.purchased_brand_text
          || null
        const summaryBrand = orderLockedBrand || manualAckBrand
        if (!summaryBrand) return null
        const summaryManufacturer = orderLockedBrand
          ? (fulf?.manufacturer_name ?? null)
          : (practice.purchased_brand_manufacturer_name ?? null)
        return (
          <PurchasedSummary
            brand={summaryBrand}
            // 2026-09-29 — Skip the sibling stack when this card is
            // rendered inside a parent AND container (e.g. the
            // RelationGroup emerald container). The container's
            // BigPlusSeparator + adjacent sibling cards already
            // communicate the group; a stacked "APPLY BOTH
            // TOGETHER" list per card produces the duplication the
            // user flagged on KR-26-000198. NPK auto-AND
            // (Mixed+Straight) still surfaces via the standalone
            // (non-insideContainer) render path.
            siblings={orderLockedBrand && !insideContainer ? fulf?.siblings : undefined}
            manufacturer={summaryManufacturer}
            primaryVolume={orderLockedBrand ? fulf?.given_volume : undefined}
            primaryPerApplicationVolume={orderLockedBrand ? fulf?.per_application_volume : undefined}
            primaryUnit={orderLockedBrand ? fulf?.volume_unit : undefined}
            primaryRole={null}
          />
        )
      })()}

      {!collapsed && detailsVisible && (() => {
        // Strip SE recommendations that are dealer-facing only and
        // collapse post-purchase APPLICATION_METHOD + DOSAGE into
        // PurchasedSummary to avoid duplication.
        const summaryShown = pickedUp && !!fulf?.brand_name
        const visibleEls = mergeUnitElements(practice.elements)
          .filter(el => {
            const t = (el.element_type || '').toUpperCase()
            // 2026-09-16 — Advisory-Only Mode (v1.3): swap in the
            // relaxed hidden-set (COMMON_NAME + BRAND_NAME +
            // MANUFACTURER now visible) and skip the post-purchase
            // gate entirely (no purchase moment exists).
            // v2 Checkbox 3 follow-up (2026-09-22) — hide BRAND_NAME
            // and MANUFACTURER when the SE recommended a brand but
            // did NOT lock it. Rendering them as bullets mis-signals
            // that the recommended brand is required — the farmer
            // might buy a different brand of the same chemistry and
            // tick "I've purchased this," corrupting the brand-mix
            // data. Recommended brand is now surfaced only on the
            // dedicated Brands screen (highlighted at top). Locked
            // brands keep the bullets (they carry v1.12 amber-
            // highlighted treatment upstream — must-buy signal).
            if (advisoryOnly) {
              if (ADVISORY_ONLY_HIDDEN_ELEMENT_TYPES.has(t)) return false
              if (!practice.is_brand_locked && (t === 'BRAND_NAME' || t === 'MANUFACTURER')) {
                return false
              }
              return true
            }
            if (FARMER_HIDDEN_ELEMENT_TYPES.has(t)) return false
            // 2026-07-11 — POST_PURCHASE_ONLY was designed to hide the
            // "how to apply" details before the farmer picked up an
            // INPUT. Applying it universally also hid INSTRUCTIONS on
            // L0=INSTRUCTION practices, where the Instructions text is
            // the whole point of the card and there's no purchase to
            // wait for. Gate the filter on isPurchasable so
            // non-purchasable practices always show INSTRUCTIONS +
            // VOLUME_PER_PLANT + APPLICATION_METHOD + DOSAGE. INPUT
            // pre-purchase behaviour unchanged.
            if (isPurchasable && !summaryShown && POST_PURCHASE_ONLY_ELEMENT_TYPES.has(t)) return false
            // 2026-09-25 (revised): PurchasedSummary is now brand +
            // manufacturer only. Application Method + Dosage stay in
            // the bullet list even post-purchase so the farmer sees
            // the same list they saw pre-purchase (nothing "goes
            // missing" mid-flow). Prior filter dropped.
            return true
          })
        // 2026-10-30 — don't early-exit if the synthetic NPK dosage
        // line will render below; a Chemical NPK Practice may have
        // zero other visible elements but still deserves the dosage
        // bullet in advisory-only mode.
        const willRenderNpkDosageLine = advisoryOnly
          && !!computeNpkDosageLine(practice.l2_type, practice.elements)
        if (visibleEls.length === 0 && !willRenderNpkDosageLine) return null
        // v1.12.1 (2026-09-18) — when the SE brand-locked this practice
        // in advisory-only mode, hoist BRAND_NAME then MANUFACTURER to
        // the top of the list so the farmer's shop-label reading order
        // matches ("Harrier by ADAMA"), and those two rows carry an
        // amber accent + 🔒 in the renderer below. Traditional flow
        // leaves order untouched (SE-authored display_order).
        const isLocked = !!(advisoryOnly && practice.is_brand_locked)
        const orderedVisibleEls = isLocked
          ? [
              ...visibleEls.filter(e => (e.element_type || '').toUpperCase() === 'BRAND_NAME'),
              ...visibleEls.filter(e => (e.element_type || '').toUpperCase() === 'MANUFACTURER'),
              ...visibleEls.filter(e => {
                const t = (e.element_type || '').toUpperCase()
                return t !== 'BRAND_NAME' && t !== 'MANUFACTURER'
              }),
            ]
          : visibleEls
        // 2026-10-30 — Advisory-Only Mode: inject one synthetic
        // "Nutrient dosages: N 27, P 36, K 24 kg/acre" bullet above
        // the real element bullets for NPK dosage practices. Lets
        // the farmer see the SE's authored dose up-front — critical
        // when they're the buyer (no dealer in the loop to decode
        // the N/P/K math into a product recommendation). Hidden set
        // keeps the four raw N_DOSAGE / P_DOSAGE / K_DOSAGE / UNIT
        // bullets suppressed so the synthetic line is the only
        // dosage surface.
        // 2026-10-30 — Fertigation applications count (both NPK dosage
        // and PRODUCT fertigation L2s). Shared helper mirrors backend
        // formula so dealer-side kg × applications and farmer-side
        // display stay consistent.
        const isFertigationL2 = (practice.l2_type || '') === 'FERTIGATION_NPK_DOSAGES'
          || (practice.l2_type || '') === 'CHEMICAL_FERTILIZER_FERTIGATION_PRODUCTS'
        const numApplications = (advisoryOnly && isFertigationL2)
          ? computeFertigationApplications(
              practice.elements, timelineFromDate, timelineToDate,
            )
          : null
        const npkDosageLine = advisoryOnly
          ? computeNpkDosageLine(practice.l2_type, practice.elements, numApplications)
          : null
        const npkDosagePractice = advisoryOnly
          && _NPK_DOSAGE_L2_TYPES.has(practice.l2_type || '')
        // Standalone applications bullet only for PRODUCT fertigation
        // (NPK dosage already shows it inline on the dosage line).
        const showApplicationsBullet = advisoryOnly
          && (practice.l2_type || '') === 'CHEMICAL_FERTILIZER_FERTIGATION_PRODUCTS'
          && numApplications != null && numApplications > 0
        return (
          <div className="border-t border-[#DDD0B8] px-4 pb-3 pt-2 space-y-2">
            {npkDosageLine && (
              <div className="text-sm">
                <p className="text-[#6B3F1F] font-medium text-xs mb-0.5">Nutrient dosages</p>
                <p className="text-[#4A3528]">{npkDosageLine}</p>
              </div>
            )}
            {showApplicationsBullet && (
              <div className="text-sm">
                <p className="text-[#6B3F1F] font-medium text-xs mb-0.5">Number of applications</p>
                <p className="text-[#4A3528]">
                  {numApplications} {numApplications === 1 ? 'application' : 'applications'}
                </p>
              </div>
            )}
            {npkDosagePractice && (
              <NpkApplyQuantities
                subscriptionId={subscriptionId}
                practiceId={practice.id}
              />
            )}
            {orderedVisibleEls.map((el, i) => {
              const type = (el.element_type || '').toUpperCase()
              const url = (el.value || '').trim()
              const isSafe = /^https?:\/\//i.test(url)
              // v1.12.1 — highlight the brand-lock identity rows. Amber
              // border-left, bolder text, 🔒 prefix on BRAND_NAME.
              const isLockedIdentityRow = isLocked && (type === 'BRAND_NAME' || type === 'MANUFACTURER')
              // 2026-06-24 — Media element types ship the asset URL in
              // el.value. The previous render leaked them as plain
              // text so farmers couldn't open images / play audio /
              // tap links. Mirrors the SA-portal authoring preview
              // (components/advisory-authoring/PreviewCards.tsx).
              if (type === 'UPLOAD_IMAGE' && isSafe) {
                return (
                  <div key={i} className="text-sm">
                    <p className="text-[#6B3F1F] font-medium text-xs mb-1">{elementLabel(type)}</p>
                    <a href={url} target="_blank" rel="noopener noreferrer" className="inline-block">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={url} alt="" className="max-h-48 rounded-lg border border-[#DDD0B8]" />
                    </a>
                  </div>
                )
              }
              if (type === 'UPLOAD_AUDIO' && isSafe) {
                return (
                  <div key={i} className="text-sm">
                    <p className="text-[#6B3F1F] font-medium text-xs mb-1">{elementLabel(type)}</p>
                    {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                    <audio controls src={url} className="w-full max-w-sm" />
                  </div>
                )
              }
              if (type === 'HYPERLINK' && isSafe) {
                return (
                  <div key={i} className="flex items-start gap-2 text-sm">
                    <span className="text-[#7A8C7E] text-xs mt-0.5">•</span>
                    <div className="min-w-0 flex-1">
                      <span className="text-[#6B3F1F] font-medium">{elementLabel(type)}: </span>
                      <a href={url} target="_blank" rel="noopener noreferrer"
                        className="text-blue-700 underline break-all">{url}</a>
                    </div>
                  </div>
                )
              }
              const showRef = el.cosh_ref && !isUuid(el.cosh_ref)
              const inlineUnit =
                (el.unit_cosh_id && !isUuid(el.unit_cosh_id) ? el.unit_cosh_id : '')
                || el.trailing_unit || ''
              if (isLockedIdentityRow) {
                // v1.12.1 — the two locked-brand identity rows earn a
                // distinct amber left-accent + bold label+value so the
                // farmer's eye lands on them immediately, matching the
                // "🔒 Brand Locked" affordance on the card header.
                return (
                  <div key={i} className="flex items-start gap-2 text-sm border-l-2 border-amber-400 bg-amber-50/50 pl-2 py-0.5 rounded-r">
                    <span className="text-amber-700 text-xs mt-0.5">{type === 'BRAND_NAME' ? '🔒' : '•'}</span>
                    <div>
                      <span className="text-amber-900 font-bold">{elementLabel(type)}</span>
                      {el.value
                        ? <span className="text-amber-900 font-bold ml-1">: {el.value}{inlineUnit ? ` ${inlineUnit}` : ''}</span>
                        : showRef
                          ? <span className="text-amber-900 font-bold ml-1">: {el.cosh_ref}</span>
                          : inlineUnit
                            ? <span className="text-amber-900 font-bold ml-1">: {inlineUnit}</span>
                            : null}
                    </div>
                  </div>
                )
              }
              return (
                <div key={i} className="flex items-start gap-2 text-sm">
                  <span className="text-[#7A8C7E] text-xs mt-0.5">•</span>
                  <div>
                    <span className="text-[#6B3F1F] font-medium">{elementLabel(type)}</span>
                    {el.value
                      ? <span className="text-[#6B3F1F] ml-1">: {el.value}{inlineUnit ? ` ${inlineUnit}` : ''}</span>
                      : showRef
                        ? <span className="text-[#6B3F1F] ml-1">: {el.cosh_ref}</span>
                        : inlineUnit
                          ? <span className="text-[#6B3F1F] ml-1">: {inlineUnit}</span>
                          : null}
                  </div>
                </div>
              )
            })}
          </div>
        )
      })()}
      {/* 2026-09-16 — v1.4 accordion: hide the ack footer when the
          card is collapsed. It re-appears on expand.
          2026-09-29 — Also hide when the parent AND container is
          rendering a consolidated group-level ack (hideAckFooter). */}
      {/* 2026-11-26 — Brand image for brand-locked practices.
          Rendered BEFORE the ack footer so the ack row stays at the
          bottom of the card like every other practice (farmer feedback
          2026-11-26: putting ack at the bottom is the consistent
          position, and the image sitting between practice body and ack
          makes it read as part of this practice). Dashed top-border +
          "Product image" caption tie it visually to the recommendation.
          Tap to expand full-screen. Hidden when the card is collapsed. */}
      {!collapsed && practice.is_brand_locked && practice.brand_image_url && (
        <div className="mt-3 pt-3 border-t border-dashed" style={{ borderColor: '#DDD0B8' }}>
          <p className="text-[10px] uppercase tracking-wider text-[#7A8C7E] font-semibold mb-2">
            Product image
          </p>
          <BrandImageWithLightbox src={practice.brand_image_url} />
        </div>
      )}
      {!collapsed && !hideAckFooter && (
        <PracticeAckFooter
          practice={practice}
          subscriptionId={subscriptionId}
          timelineLineageId={timelineLineageId}
          onAckChanged={onAckChanged}
          advisoryOnly={advisoryOnly}
          purchaseCrossOptionLocked={purchaseCrossOptionLocked}
          pastWindow={pastWindow}
          hideDoneAck={hideDoneAck}
        />
      )}
    </div>
  )
}

// 2026-11-26 — Inline + lightbox-on-tap image for brand-locked
// practice. Uses inline <img> (not Next/Image) because the URL
// comes from an S3 bucket and we don't need Next's optimisation
// pipeline for product packaging photos. Lightbox reuses the
// same fullscreen-on-tap pattern as the existing AvatarLightbox.
function BrandImageWithLightbox({ src }: { src: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt="Product"
        className="w-full max-h-64 object-contain rounded-lg bg-white cursor-zoom-in"
        onClick={() => setOpen(true)}
      />
      {open && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4 cursor-zoom-out"
          onClick={() => setOpen(false)}
          role="dialog" aria-modal="true"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt="Product"
            className="max-h-full max-w-full object-contain rounded"
          />
        </div>
      )}
    </>
  )
}

// 2026-06-19 — "I've done this" tick + delete button.
// Gating rules:
//   - Non-INPUT (NON_INPUT / INSTRUCTION / MEDIA): tick always renders.
//   - INPUT practices: tick renders only once the farmer has the item
//     in hand. 2026-06-21: tightened from `is_purchased` (true on
//     APPROVED) to `farmer_received_at` on the live fulfilment.
//     Rationale: between approval and pickup the farmer can't honestly
//     say "I've done this" — they don't even have the input yet. If
//     the practice has no live fulfilment but was purchased historically
//     (legacy order, item gone from active set), is_purchased remains
//     a valid fallback.
// Visual: grey circle with check icon when ACTIVE; emerald-filled
// circle when MARKED, with a small red Delete button beside it.
// First-time hide gets a one-shot confirmation sheet (the user's
// only friction — once acknowledged, subsequent hides are instant).
function PracticeAckFooter({
  practice, subscriptionId, timelineLineageId, onAckChanged,
  advisoryOnly = false,
  purchaseCrossOptionLocked = false,
  pastWindow = false,
  hideDoneAck = false,
}: {
  practice: Practice
  subscriptionId: string
  timelineLineageId: string | undefined
  onAckChanged: () => void
  // 2026-09-17 (v1.8) — Advisory-Only Mode. In this mode INPUT
  // practices get a two-stage ack (I've purchased this → I've done
  // this) and no delete option. Non-INPUT gets a single "I've done
  // this" checkbox, also no delete. Traditional flow unchanged.
  advisoryOnly?: boolean
  // 2026-09-17 (v1.9.5) — set by RelationGroup when a sibling
  // option in the same Part already has a purchased practice. OR
  // means "choose one" — committing to option X locks out purchases
  // in the alternative options.
  purchaseCrossOptionLocked?: boolean
  // 2026-09-27 — read-only past-window mode. When true, all
  // purchase / done acks are disabled. Matches the backend guard.
  pastWindow?: boolean
  // 2026-10-06 — Hide the per-row "I've done this" pill + its hint
  // so the AND container can expose per-item "I've purchased this"
  // (brand + photo) while the group-level GroupAckFooter still owns
  // the "done" state. Keeps the purchase + photo rhythm per leg.
  hideDoneAck?: boolean
}) {
  const tAck = useTranslations('practice.ack')
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [confirmHide, setConfirmHide] = useState(false)
  // 2026-11-26 — Un-marking "I've purchased this" wipes the captured
  // brand + photo + auto-unmarks "done", AND flips the RM's Farmer
  // Support status back to Due now. Every-time confirmation (not
  // one-shot like hide) because the data loss is real and farmers
  // rarely unmark a genuine purchase — the extra friction is cheap.
  const [confirmUnpurchase, setConfirmUnpurchase] = useState(false)
  const [photoPreviewOpen, setPhotoPreviewOpen] = useState(false)
  // 2026-09-25: optional photo capture for the auto-lock case
  // (purchase_locked_by_order = true). Brand comes from the dealer's
  // AVAILABLE pick and is truth-of-record — the Brands screen stays
  // disabled. But the farmer may still want to attach a verification
  // photo of the received product. This ref + state drives the
  // hidden file input beneath the "📷 Add photo" affordance.
  const photoInputRef = useRef<HTMLInputElement | null>(null)
  const [uploadingAckPhoto, setUploadingAckPhoto] = useState(false)
  // v2 (2026-09-23) — device-back handling for the photo preview
  // modal. In a PWA (installed or in browser), device back is a plain
  // browser history pop — a React-state modal doesn't intercept it,
  // so back skips right past the modal and pops the previous route
  // (e.g. the Brands screen the farmer just came from on Save). We
  // push a history entry when the modal opens and listen for popstate
  // to close the modal instead of navigating. On close via ✕/backdrop,
  // we unwind the fake entry with history.back() so history stays
  // clean.
  useEffect(() => {
    if (!photoPreviewOpen) return
    window.history.pushState({ rtModal: 'photoPreview' }, '')
    const onPop = () => setPhotoPreviewOpen(false)
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      if ((window.history.state as { rtModal?: string } | null)?.rtModal === 'photoPreview') {
        window.history.back()
      }
    }
  }, [photoPreviewOpen])
  const fulf = practice.fulfilment
  // 2026-06-22 — Tightened: INPUT cards REQUIRE a live fulfilment
  // with farmer_received_at to be ackable. Pre-fix the `is_purchased`
  // fallback (true when ANY APPROVED item has ever existed for the
  // practice) showed the tick on cards whose live fulfilment was
  // missing — e.g. when a past APPROVED item was REROUTED and the
  // replacement order hadn't yet been picked up by the farmer. The
  // farmer's mental model: "I haven't received this, why does it say
  // I've done it?" The fallback is a real edge case (purchased + then
  // timeline-archived without reroute) — those farmers won't see the
  // tick anymore, accepted trade-off.
  //
  // 2026-09-17 (v1.8): in advisory-only mode INPUT is ALWAYS ackable
  // (there's no fulfilment flow — farmer buys independently and marks
  // it themselves via the purchased checkbox).
  const ackable = advisoryOnly
    || practice.l0_type !== 'INPUT'
    || !!fulf?.farmer_received_at
  if (!ackable) return null
  if (!timelineLineageId || !practice.occurrence_date) return null

  async function call(
    action: 'mark' | 'unmark' | 'hide' | 'purchase' | 'unpurchase',
    extra?: {
      purchased_brand_cosh_id?: string | null
      purchased_brand_text?: string | null
      purchased_photo_url?: string | null
    },
  ) {
    setBusy(true)
    try {
      await api.post(`/farmer/practice-ack/${action}`, {
        subscription_id: subscriptionId,
        timeline_lineage_id: timelineLineageId,
        practice_id: practice.id,
        occurrence_date: practice.occurrence_date,
        ...(extra || {}),
      })
      onAckChanged()
    } catch { /* leave state as-is; PWA will refresh on next focus */ }
    finally { setBusy(false) }
  }

  // 2026-09-25: upload a photo for the auto-lock case + POST to the
  // photo-only ack endpoint. Doesn't touch brand or purchased_at
  // state — the backend `photo` action sets only purchased_photo_url.
  async function onAckPhotoSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setUploadingAckPhoto(true)
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('folder', 'purchase-photos')
      const { data } = await api.post<{ url: string }>('/media/upload', form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      await api.post('/farmer/practice-ack/photo', {
        subscription_id: subscriptionId,
        timeline_lineage_id: timelineLineageId,
        practice_id: practice.id,
        occurrence_date: practice.occurrence_date,
        purchased_photo_url: data.url,
      })
      onAckChanged()
    } catch { /* leave state as-is; PWA will refresh on next focus */ }
    finally { setUploadingAckPhoto(false) }
  }

  async function onHideTap() {
    const seenKey = 'rt_practice_hide_seen'
    if (typeof window !== 'undefined' && !window.localStorage.getItem(seenKey)) {
      setConfirmHide(true)
      return
    }
    await call('hide')
  }

  const marked = practice.ack_status === 'MARKED'

  // 2026-09-17 (v1.8) — Advisory-Only Mode variants. See
  // feedback_symbols_beat_text_labels_for_low_literacy.md for the
  // surrounding UX rationale.
  if (advisoryOnly) {
    // v2 (2026-09-22 Checkbox 3) — auto-tick + lock the "purchased"
    // checkbox once the item has been physically received via an
    // in-app order (hybrid mode farmers can order in-app; the moment
    // pickup happens the ack becomes an irrefutable truth). The lock
    // reads from `practice.purchase_locked_by_order` computed by the
    // backend (`_today_advisory_for_user`) — no local state.
    const orderLocked = !!practice.purchase_locked_by_order
    const purchased = orderLocked || !!practice.purchased_at
    const isInput = practice.l0_type === 'INPUT'
    // Time gate — "done" only enabled when the practice's own
    // occurrence date has passed. Farmer looking at a future
    // recommendation in the "Coming up" cluster can pre-purchase but
    // can't say they've applied something that hasn't come due yet.
    const todayIso = new Date().toISOString().slice(0, 10)
    const occDate = (practice.occurrence_date || '').slice(0, 10)
    const dueReached = !!occDate && occDate <= todayIso
    // v1.9.5 cross-option lockout: OR alternatives disable each
    // other's purchase once one is chosen. Doesn't affect already-
    // purchased items (rule is symmetrical — you can still un-mark
    // to change your mind).
    // v2 — orderLocked overrides everything: farmer cannot untick.
    // 2026-09-27 — pastWindow overrides too: the recommendation
    // window has closed, no fresh acks (matches backend guard).
    const purchaseEnabled = !busy && !orderLocked && !pastWindow
      && (!purchaseCrossOptionLocked || purchased)
    // "Done" ready when time-gate passes AND (for INPUT) purchase set.
    const doneEnabled = !busy && !pastWindow && dueReached
      && (!isInput || purchased)
    // 2026-09-27 — past-window hints reflect what the farmer actually
    // missed (four-state model). Silent when the loop was completed:
    //   INPUT + !purchased            → "missed purchasing in time"
    //   INPUT + purchased + !marked   → "missed applying in time"
    //   INPUT + purchased + marked    → (nothing — completed)
    //   non-INPUT + !marked           → "missed doing in time"
    // Rendered in the purchaseHint slot for the not-purchased case,
    // in the doneHint slot for the not-done cases so each message
    // sits under the pill it relates to.
    const purchaseHint = pastWindow && isInput && !purchased
      ? tAck('pastMissedPurchase')
      : orderLocked
        ? tAck('purchaseLockedByOrder')
        : (isInput && !purchased && purchaseCrossOptionLocked)
          ? tAck('purchaseOtherOptionChosen')
          : null
    const doneHint = pastWindow && !marked
      ? (isInput && purchased
          ? tAck('pastMissedApply')
          : !isInput
            ? tAck('pastMissedDo')
            : null)
      : !dueReached
        ? tAck('doneNotYetDue')
        : (isInput && !purchased ? tAck('donePurchaseFirst') : null)

    const CheckPill = ({
      active, enabled, label, onTap,
    }: { active: boolean; enabled: boolean; label: string; onTap: () => void }) => (
      <button
        onClick={onTap}
        disabled={!enabled}
        className="flex items-center gap-2 text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed text-left flex-1 min-w-0">
        <span
          className={`inline-flex items-center justify-center w-6 h-6 rounded-full border shrink-0 ${
            active
              ? 'bg-emerald-600 border-emerald-700 text-white'
              : 'bg-[#F5F0E8] border-[#DDD0B8] text-[#7A8C7E]'
          }`}>
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={3} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7"/>
          </svg>
        </span>
        <span className={`truncate ${active ? 'text-emerald-700' : 'text-[#6B3F1F]'}`}>
          {label}
        </span>
      </button>
    )
    return (
      <>
      <div className="border-t border-[#DDD0B8] px-4 py-2.5">
        <div className="flex items-center gap-3">
          {isInput && (
            <CheckPill
              active={purchased}
              enabled={purchaseEnabled}
              label={tAck('purchased')}
              onTap={async () => {
                if (purchased) {
                  // 2026-11-26 — Un-marking is destructive: wipes
                  // brand + photo + ack, auto-unmarks "done", AND
                  // flips RM's Farmer Support back to Due now. Show
                  // confirm dialog every time (not one-shot) — see
                  // confirmUnpurchase state hook for rationale.
                  setConfirmUnpurchase(true)
                  return
                }
                // 2026-11-20 — Brand-locked shortcut. The SE has
                // locked the brand on this practice; the Brands
                // picker would render one disabled row with nothing
                // to choose — just ceremony + a confusing dead-end.
                // Same reasoning as the NPK shortcut below; direct
                // ack, no routing. Backend derives the brand from the
                // locked BRAND_NAME element on the practice itself,
                // so reports stay accurate without a client-side
                // brand param.
                if (practice.is_brand_locked) {
                  await call('purchase')
                  return
                }
                // 2026-10-30 — NPK dosage shortcut: if the farmer has
                // already recorded brands via the NPK Brands screen
                // (per-nutrient Mixed/Straight picks + optional free-
                // text entries), tapping "I've purchased this" should
                // just mark the ack — routing them BACK to the NPK
                // Brands screen contradicts the "I'm done buying"
                // intent and bakes in a confusing dead-end.
                if (_NPK_DOSAGE_L2_TYPES.has(practice.l2_type || '')) {
                  try {
                    const r = await api.get<{ purchases: unknown[] }>(
                      `/farmer/subscriptions/${subscriptionId}/practices/${practice.id}/npk-purchases`,
                    )
                    if ((r.data.purchases || []).length > 0) {
                      await call('purchase')
                      return
                    }
                  } catch { /* fall through to routing */ }
                }
                // v2 (2026-09-23 Option A): recording a fresh purchase
                // navigates to the unified Brands + record-purchase
                // screen. Farmer picks a brand (or types Other) +
                // optional photo there and taps Save; that call
                // POSTs the ack with brand + photo. Auto-locked case
                // (in-app pickup) never reaches here — purchaseEnabled
                // is false.
                const q = new URLSearchParams({
                  lineage: timelineLineageId || '',
                  date: practice.occurrence_date || '',
                })
                // 2026-10-30 — NPK dosage practices use the npk-brands
                // picker (ranked Mixed + Straights) instead of the
                // regular brands list.
                const route = _NPK_DOSAGE_L2_TYPES.has(practice.l2_type || '')
                  ? 'npk-brands'
                  : 'brands'
                router.push(`/advisory/${subscriptionId}/${route}/${practice.id}?${q.toString()}`)
              }}
            />
          )}
          {!hideDoneAck && (
            <CheckPill
              active={marked}
              enabled={doneEnabled}
              label={tAck('mark')}
              onTap={() => call(marked ? 'unmark' : 'mark')}
            />
          )}
        </div>
        {purchaseHint && (
          <p className="text-[10px] text-[#7A8C7E] mt-1 leading-tight">
            {purchaseHint}
          </p>
        )}
        {!hideDoneAck && !marked && !purchaseHint && doneHint && (
          <p className="text-[10px] text-[#7A8C7E] mt-1 leading-tight">
            {doneHint}
          </p>
        )}
        {/* 2026-09-25: unified inline photo affordance. Applies to
            BOTH auto-lock (in-app received) and manual-ack cases so
            farmers have ONE place to capture/retake the photo of
            the received product regardless of purchase path. Camera-
            capture only (`capture="environment"`) — gallery-upload
            disallowed since uploaded images can't be trusted as
            proof of the actual purchase. Brand + manufacturer render
            in the green PurchasedSummary box above; this row is
            photo-only. */}
        {/* 2026-09-28 — Past-window: keep an already-attached photo
            viewable as a historical record; hide both Retake and
            Add-photo affordances so no fresh evidence is captured
            after the window closes. Matches the backend's rejection
            of "photo" as a mutating action on past TLs and mirrors
            the read-only stance on purchase / done acks. */}
        {purchased && isInput
          && (practice.purchased_photo_url || !pastWindow) && (
          <div className="mt-1.5 flex items-center gap-2">
            {practice.purchased_photo_url ? (
              <>
                <p className="text-[11px] text-[#7A8C7E] flex-1">
                  {tAck('photoAttached')}
                </p>
                <button
                  onClick={() => setPhotoPreviewOpen(true)}
                  className="w-8 h-8 rounded-md border border-[#DDD0B8] overflow-hidden shrink-0 active:scale-95"
                  aria-label={tAck('viewPhoto')}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={practice.purchased_photo_url}
                    alt=""
                    className="w-full h-full object-cover" />
                </button>
                {!pastWindow && (
                  <button
                    onClick={() => photoInputRef.current?.click()}
                    disabled={uploadingAckPhoto}
                    className="text-[11px] text-slate-600 underline shrink-0 disabled:opacity-50">
                    {uploadingAckPhoto ? tAck('uploadingPhoto') : tAck('photoRetake')}
                  </button>
                )}
              </>
            ) : (
              <button
                onClick={() => photoInputRef.current?.click()}
                disabled={uploadingAckPhoto}
                className="text-[11px] text-[#7A8C7E] hover:text-[#6B3F1F] flex items-center gap-1 disabled:opacity-50">
                <span>📷</span>
                <span>{uploadingAckPhoto ? tAck('uploadingPhoto') : tAck('addPhoto')}</span>
              </button>
            )}
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={onAckPhotoSelected}
            />
          </div>
        )}
        {/* Photo preview modal */}
        {photoPreviewOpen && practice.purchased_photo_url && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
            onClick={() => setPhotoPreviewOpen(false)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={practice.purchased_photo_url}
              alt=""
              className="max-w-full max-h-full rounded-lg"
              onClick={e => e.stopPropagation()} />
            <button
              onClick={() => setPhotoPreviewOpen(false)}
              className="absolute top-4 right-4 text-white text-2xl"
              aria-label={tAck('closePhoto')}>
              ✕
            </button>
          </div>
        )}
      </div>
      {/* 2026-11-26 — Un-purchase confirmation modal (AOM branch).
          Same shape as the Regular Mode branch below; needs to live
          HERE too because the Advisory-Only Mode return bypasses
          the Regular Mode's modal block entirely. */}
      {confirmUnpurchase && (
        <div className="fixed inset-0 z-[60] bg-black/50 flex items-end"
          onClick={() => !busy && setConfirmUnpurchase(false)}>
          <div className="bg-white w-full max-w-lg mx-auto rounded-t-3xl p-5"
            style={{ paddingBottom: 'max(2.5rem, calc(env(safe-area-inset-bottom) + 5rem))' }}
            onClick={e => e.stopPropagation()}>
            <p className="font-bold text-[#6B3F1F]">{tAck('confirmUnpurchaseTitle')}</p>
            <p className="text-xs text-[#7A8C7E] mt-2">
              {practice.is_brand_locked
                ? tAck('confirmUnpurchaseBodyBrandLocked')
                : tAck('confirmUnpurchaseBody')}
            </p>
            <div className="flex gap-2 mt-4">
              <button onClick={() => setConfirmUnpurchase(false)} disabled={busy}
                className="flex-1 border border-[#DDD0B8] text-[#6B3F1F] text-sm font-medium py-2.5 rounded-xl disabled:opacity-50">
                {tAck('confirmUnpurchaseCancel')}
              </button>
              <button onClick={async () => {
                setConfirmUnpurchase(false)
                await call('unpurchase')
              }} disabled={busy}
                className="flex-1 bg-[#D4682E] text-white text-sm font-semibold py-2.5 rounded-xl disabled:opacity-50">
                {busy ? '…' : tAck('confirmUnpurchaseYes')}
              </button>
            </div>
          </div>
        </div>
      )}
      </>
    )
  }

  // Traditional (non-advisory-only) flow — unchanged.
  return (
    <>
      <div className="border-t border-[#DDD0B8] px-4 py-2.5 flex items-center justify-between gap-3">
        <button
          onClick={() => call(marked ? 'unmark' : 'mark')}
          disabled={busy}
          className="flex items-center gap-2 text-xs font-medium disabled:opacity-50">
          <span
            className={`inline-flex items-center justify-center w-6 h-6 rounded-full border ${
              marked
                ? 'bg-emerald-600 border-emerald-700 text-white'
                : 'bg-[#F5F0E8] border-[#DDD0B8] text-[#7A8C7E]'
            }`}>
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={3} viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7"/>
            </svg>
          </span>
          <span className={marked ? 'text-emerald-700' : 'text-[#6B3F1F]'}>
            {marked ? tAck('done') : tAck('mark')}
          </span>
        </button>
        {marked && (
          <button
            onClick={onHideTap}
            disabled={busy}
            className="text-xs font-semibold text-[#D4682E] disabled:opacity-50">
            {tAck('delete')}
          </button>
        )}
      </div>
      {confirmHide && (
        <div className="fixed inset-0 z-[60] bg-black/50 flex items-end"
          onClick={() => !busy && setConfirmHide(false)}>
          <div className="bg-white w-full max-w-lg mx-auto rounded-t-3xl p-5"
            style={{ paddingBottom: 'max(2.5rem, calc(env(safe-area-inset-bottom) + 5rem))' }}
            onClick={e => e.stopPropagation()}>
            <p className="font-bold text-[#6B3F1F]">{tAck('confirmTitle')}</p>
            <p className="text-xs text-[#7A8C7E] mt-2">{tAck('confirmBody')}</p>
            <div className="flex gap-2 mt-4">
              <button onClick={() => setConfirmHide(false)} disabled={busy}
                className="flex-1 border border-[#DDD0B8] text-[#6B3F1F] text-sm font-medium py-2.5 rounded-xl disabled:opacity-50">
                {tAck('confirmCancel')}
              </button>
              <button onClick={async () => {
                if (typeof window !== 'undefined') {
                  window.localStorage.setItem('rt_practice_hide_seen', '1')
                }
                setConfirmHide(false)
                await call('hide')
              }} disabled={busy}
                className="flex-1 bg-[#D4682E] text-white text-sm font-semibold py-2.5 rounded-xl disabled:opacity-50">
                {busy ? '…' : tAck('confirmYes')}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 2026-11-26 — Un-purchase confirmation (see confirmUnpurchase
          state hook). Destructive action — primary CTA on the LEFT is
          "Keep purchase" (safe), destructive "Yes, remove" on the
          right. Body copy varies: brand-locked practices never
          captured a brand/photo at purchase time, so the body is
          trimmed to just the "done" cascade warning. */}
      {confirmUnpurchase && (
        <div className="fixed inset-0 z-[60] bg-black/50 flex items-end"
          onClick={() => !busy && setConfirmUnpurchase(false)}>
          <div className="bg-white w-full max-w-lg mx-auto rounded-t-3xl p-5"
            style={{ paddingBottom: 'max(2.5rem, calc(env(safe-area-inset-bottom) + 5rem))' }}
            onClick={e => e.stopPropagation()}>
            <p className="font-bold text-[#6B3F1F]">{tAck('confirmUnpurchaseTitle')}</p>
            <p className="text-xs text-[#7A8C7E] mt-2">
              {practice.is_brand_locked
                ? tAck('confirmUnpurchaseBodyBrandLocked')
                : tAck('confirmUnpurchaseBody')}
            </p>
            <div className="flex gap-2 mt-4">
              <button onClick={() => setConfirmUnpurchase(false)} disabled={busy}
                className="flex-1 border border-[#DDD0B8] text-[#6B3F1F] text-sm font-medium py-2.5 rounded-xl disabled:opacity-50">
                {tAck('confirmUnpurchaseCancel')}
              </button>
              <button onClick={async () => {
                setConfirmUnpurchase(false)
                await call('unpurchase')
              }} disabled={busy}
                className="flex-1 bg-[#D4682E] text-white text-sm font-semibold py-2.5 rounded-xl disabled:opacity-50">
                {busy ? '…' : tAck('confirmUnpurchaseYes')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

// ── Practice Relations: AND/OR group renderer ───────────────────────────────
// 2026-06-26 — Visual hierarchy + i18n pass (Phase 1 of the Relations
// workstream). Three things changed for clarity:
//   - Hardcoded English strings replaced with `practice.relations.*` keys.
//   - Between Parts (top-level AND concatenation) we now render a labeled
//     "AND" pill instead of a faint hairline, so the structural
//     `(A+B) AND (C or D)` shape is visible to the farmer rather than
//     hidden behind whitespace.
//   - Dropped the abstract "Part 1 / Part 2" headers — with the explicit
//     AND pill, the numbered labels were redundant and read as jargon
//     ("what's a Part?"). Each Part now renders as its own visually
//     bordered block; the pill between names the relationship.
//   - Pure-AND group header is count-aware: "Apply both together" for 2
//     practices, "Apply all N together" for 3+, via the ICU plural in
//     `practice.relations.applyAllTogether`.
function RelationGroup({
  relationType, parts, orderingPractice, orderSuccess, onOrder,
  subscriptionId, timelineLineageId, onAckChanged,
  advisoryOnly = false,
  enableInAppOrders,
  pastWindow = false,
  timelineFromDate,
  timelineToDate,
}: {
  relationType: 'AND' | 'OR' | 'IF'
  parts: PartGroup[]
  orderingPractice: string | null
  orderSuccess: string
  // 2026-05-21 — onOrder is now category-driven; the parent opens
  // the date-range sheet using the first practice's L1 (groups are
  // always homogeneous by L1). The unused practiceIds arg is kept
  // in the signature for backward shape so the internal callers
  // don't need rework — the parent just ignores it.
  // v2 (2026-09-23 OR-in-Checkbox3) — second arg carries the OR camp
  // structure: an outer array of camps (options) where each camp is
  // the list of practice ids in that option. Ticking any practice
  // from one camp un-ticks all practices in OTHER camps (mutex at
  // option level, not practice level).
  // Pure OR-of-singles → [[A],[B]]
  // Compound OR ((A+B) OR (C+D)) → [[A,B],[C,D]]
  onOrder: (practiceIds: string[], orMutexCamps?: string[][]) => void
  subscriptionId: string
  timelineLineageId: string | undefined
  onAckChanged: () => void
  // 2026-09-16 — forwarded to every nested PracticeCard so
  // Advisory-Only Mode hides work uniformly inside AND/OR groups.
  advisoryOnly?: boolean
  // v2 (2026-09-22 Checkbox 3) — forwarded to nested PracticeCards
  // so hybrid mode gets Order buttons back inside AND/OR groups.
  enableInAppOrders?: boolean
  // 2026-09-27 — forwarded to nested PracticeCards so past-window
  // TLs disable Order + ack across every AND/OR arrangement.
  pastWindow?: boolean
  // 2026-10-30 — forwarded to nested PracticeCards so fertigation
  // practices inside AND/OR groups also show "N applications".
  timelineFromDate?: string
  timelineToDate?: string
}) {
  const tAction = useTranslations('practice.action')
  const tRel = useTranslations('practice.relations')
  const tAdvisoryOnlyRel = useTranslations('advisoryOnly')
  // 2026-06-26 — Manage-pill chip support inside AND containers so
  // the farmer sees per-leg fulfilment status (Routed / For Approval
  // / Returned / Ready for pickup) without leaving the advisory page.
  const tPill = useTranslations('orders.cropOrders.manage.pill')
  const router = useRouter()
  // v2 (2026-09-22 Checkbox 3) — same default as PracticeCard so
  // pre-v2 callers who don't pass `enableInAppOrders` keep their
  // current behaviour (Regular Mode has orders, pure Advisory-Only
  // doesn't).
  const canOrderInApp = enableInAppOrders ?? !advisoryOnly

  // Single Part with single Option AND-group: paired card with "Order N together"
  const isPureAndGroup =
    relationType === 'AND' &&
    parts.length === 1 &&
    parts[0].options.length === 1 &&
    parts[0].options[0].practices.length > 1

  // 2026-06-26 — Pure OR (single Part, ≥ 2 single-practice
  // Options): collapse to ONE card on the farmer page. OR is a
  // dealer-side substitution path, not a farming choice — the
  // farmer's decision authority ends at Package selection, and
  // routing between OR siblings is the dealer's call (via the
  // sibling cascade in mark_item_available). To keep the farmer
  // informed about what's coming, if the options span multiple L2
  // types we splice them into the label ("Microbial Pesticide or
  // Botanical Pesticide"); if every option shares the same L2 we
  // just show that L2. Either way: one row, one Order button, no
  // "choose ONE" framing.
  const isPureOrGroup =
    relationType === 'OR' &&
    parts.length === 1 &&
    parts[0].options.length >= 2 &&
    parts[0].options.every(o => o.practices.length === 1)

  // 2026-09-16 — Advisory-Only Mode (v1.5): exclusive-expand accordion
  // state. Every leaf inside the Relation is collapsed by default;
  // tapping a leaf's header expands it AND collapses whichever leaf
  // was previously open. Tap the same leaf again to close. Rationale:
  // farmers read one option/step at a time; multiple expanded cards
  // on a small screen quickly become visual noise.
  const [expandedId, setExpandedId] = useState<string | null>(null)
  // 2026-09-17 (v1.9.5) — Cross-option purchase lockout. Once the
  // farmer marks "I've purchased this" on any practice in an OR
  // option, every practice in the SIBLING options of the same Part
  // gets its purchase disabled. Rationale: OR means "choose one" —
  // committing to option X means the alternatives are no longer in
  // play; leaving their purchase enabled invites the farmer to
  // double-buy. Compound options (A+B) stay unlocked internally —
  // farmer needs both to fulfil their chosen option.
  // v2 (2026-09-23 Checkbox 3) — commit signal broadened: an in-app
  // order that reached pickup (`purchase_locked_by_order`) also locks
  // sibling options. Symmetric with the manual-ack path.
  const purchaseLockedPracticeIds = new Set<string>()
  if (advisoryOnly) {
    for (const part of parts) {
      if (part.options.length < 2) continue  // no OR alternatives to lock
      const chosenOptionIds = new Set<number>()
      for (const opt of part.options) {
        if (opt.practices.some(p => !!p.purchased_at || !!p.purchase_locked_by_order)) {
          chosenOptionIds.add(opt.option)
        }
      }
      if (chosenOptionIds.size === 0) continue
      for (const opt of part.options) {
        if (chosenOptionIds.has(opt.option)) continue
        for (const p of opt.practices) purchaseLockedPracticeIds.add(p.id)
      }
    }
  }
  const cardCollapseProps = (p: Practice) => {
    if (!advisoryOnly) return {}
    // v2 (2026-09-23 OR-in-Checkbox3): the losing side of an OR pair
    // is force-collapsed AND non-expandable — dropping the accordion
    // toggle removes the chevron, kills the header tap-target, and
    // makes the "out of play" state unmistakable to the farmer.
    const isOrLocked = purchaseLockedPracticeIds.has(p.id)
    return {
      collapsed: isOrLocked || expandedId !== p.id,
      onToggleCollapsed: isOrLocked
        ? undefined
        : () => setExpandedId(prev => (prev === p.id ? null : p.id)),
      purchaseCrossOptionLocked: isOrLocked,
    }
  }

  if (isPureOrGroup && !advisoryOnly) {
    const orPractices = parts[0].options.map(o => o.practices[0])
    // 2026-06-29 — Pre-decision vs post-decision OR rendering.
    // Once the dealer picks a leg of the OR (the chosen leg's
    // fulfilment lands in any of these "real" states), the card
    // should reflect THAT leg's reality — its L2 label, its
    // brand details, its Manage chip — not the abstract
    // "Microbial or Botanical or…" alternatives. Sibling legs
    // are NOT_NEEDED at this point, so picking orPractices[0]
    // as head (the default) would surface a blank no-pill card
    // for the OPT_1 sibling instead of the actual fulfilment on
    // OPT_n. Pre-decision (no leg chosen yet) keeps the joined
    // OR label so the farmer sees what's coming.
    const CHOSEN_STATUSES = new Set(['AVAILABLE', 'SENT_FOR_APPROVAL', 'APPROVED'])
    const chosenPractice = orPractices.find(p => {
      const s = p.fulfilment?.status
      return s != null && CHOSEN_STATUSES.has(s)
    })
    const head = chosenPractice ?? orPractices[0]
    const labels = chosenPractice
      ? [chosenPractice.l2_name_loc || humanizeType(chosenPractice.l2_type) || '']
      : Array.from(new Set(
          orPractices.map(p => p.l2_name_loc || humanizeType(p.l2_type) || ''),
        )).filter(Boolean)
    const joinedLabel = labels.length > 1
      ? labels.join(` ${tRel('orJoin')} `)
      : labels[0]
    const ids = orPractices.map(p => p.id)
    const isOrderingAny = ids.some(id => orderingPractice === id)
    const isAnyOrdered = ids.some(id => orderSuccess === id)
    return (
      <PracticeCard
        practice={head}
        labelOverride={joinedLabel}
        onOrder={() => onOrder(ids)}
        isOrdering={isOrderingAny}
        ordered={isAnyOrdered}
        subscriptionId={subscriptionId}
        timelineLineageId={timelineLineageId}
        onAckChanged={onAckChanged}
        advisoryOnly={advisoryOnly}
        enableInAppOrders={canOrderInApp}
        pastWindow={pastWindow}
        timelineFromDate={timelineFromDate}
        timelineToDate={timelineToDate}
      />
    )
  }

  if (isPureAndGroup) {
    const opt = parts[0].options[0]
    const ids = opt.practices.map(p => p.id)
    const isOrderingAny = ids.some(id => orderingPractice === id)
    const isAnyOrdered = ids.some(id => orderSuccess === id)
    // Any leg already in flight (or post-fulfilment) suppresses the
    // "Order both together" button — same gate PracticeCard uses for
    // standalones (pillName || is_purchased).
    const anyInFlight = opt.practices.some(p => {
      const f = p.fulfilment ?? null
      return (f && fulfilmentToPill(f) != null) || p.is_purchased || !!p.purchased_at
    })
    // 2026-09-17 — v1.7: in advisory-only mode drop the text header
    // ("Apply all together") and put the emerald tint on the outer
    // border instead — the big green `+` between practices does the
    // operator work. Traditional flow keeps the header.
    // 2026-09-29 — Regular Mode now uses the same emerald-bordered
    // container as Advisory-Only, and drops the top "APPLY BOTH
    // TOGETHER" text pill. The border + BigPlusSeparator between
    // legs carries the AND semantic without an extra text label —
    // matches Advisory-Only's v1.7 symbol-over-text philosophy and
    // removes visual noise in the merged view.
    const andContainerCls = 'bg-white rounded-2xl border border-emerald-200 shadow-sm overflow-hidden'
    return (
      <div className={andContainerCls}>
        <div>
          {opt.practices.flatMap((p, i) => {
            const f = p.fulfilment ?? null
            const pillName = f ? fulfilmentToPill(f) : null
            const pillTone = pillName ? MANAGE_PILL_TONE[pillName] : null
            // 2026-09-16 — v1.4: in advisory-only mode, use the full
            // PracticeCard (with insideContainer=true to strip its
            // outer border/shadow so it looks like a row within this
            // container). InnerPracticeRow only exposes the L2 label
            // + fulfilment chip; farmer buying independently needs
            // Common Name + Brand + Dose etc., which live on
            // PracticeCard's element list.
            // 2026-09-29 — Regular Mode now ALSO uses PracticeCard
            // inside the AND container (with insideContainer +
            // hideAckFooter). Post-purchase the farmer needs the
            // same full context per leg — brand, manufacturer,
            // dose with correct unit, application method,
            // instructions, everything on the element list — that
            // he gets on a standalone card. Per-card acks are
            // suppressed; the container renders one consolidated
            // GroupAckFooter below so "I've done this" ticks every
            // leg at once, matching "APPLY BOTH TOGETHER".
            const card = (
              <PracticeCard
                key={p.id}
                practice={p}
                onOrder={() => onOrder([p.id])}
                isOrdering={orderingPractice === p.id}
                ordered={orderSuccess === p.id}
                subscriptionId={subscriptionId}
                timelineLineageId={timelineLineageId}
                onAckChanged={onAckChanged}
                advisoryOnly={advisoryOnly}
                // v2 (2026-09-22 Checkbox 3, updated 2026-09-23): in
                // hybrid mode AND is treated as "buy each separately
                // and mix and apply" — per-item Order buttons ON, no
                // group "Order both together" button. Regular Mode
                // keeps the group semantic (per-item off, group on).
                // Pure Advisory-Only: no Order buttons at all.
                enableInAppOrders={canOrderInApp}
                pastWindow={pastWindow}
        timelineFromDate={timelineFromDate}
        timelineToDate={timelineToDate}
                insideContainer
                // 2026-10-06 — Advisory-Only AND: keep the per-row
                // "I've purchased this" pill + inline photo capture
                // so each leg can record its own brand + photo via
                // the Brands screen. The group-level GroupAckFooter
                // still owns "I've done this" so the AND semantic is
                // intact. `hideDoneAck` suppresses only the per-row
                // done pill + its hint. Regular Mode keeps the
                // original `hideAckFooter` (no per-row acks of any
                // kind; group-level done handles everything).
                // 2026-09-29 — Collapse/expand is Advisory-Only for
                // now. Regular Mode intentionally omits it — user
                // wants to see how the full-height card reads next
                // to the group "Order both together" button before
                // adding accordion behavior there (a collapsed
                // card would hide the button and complicate the
                // farmer's flow).
                {...(advisoryOnly
                  ? { hideDoneAck: true, ...cardCollapseProps(p) }
                  : { hideAckFooter: true })
                }
              />
            )
            // Regular Mode's per-row fulfilment pill is preserved
            // via PracticeCard's own pill render.
            void pillName; void pillTone;
            // 2026-09-29 — big green + between legs in BOTH modes
            // (matches Advisory-Only v1.7). Regular Mode used to
            // rely on divide-y; the separator is more emphatic
            // and matches the emerald-container framing.
            return i === 0
              ? [card]
              : [<BigPlusSeparator key={`plus-${p.id}`} />, card]
          })}
        </div>
        {/* 2026-09-29 — Group-level "I've done this" for AND. The
            per-row ack was defeating the "APPLY BOTH TOGETHER"
            semantic — farmer had to tick each row separately, which
            reads as "I did this one, but the other?". One consolidated
            tick marks (or unmarks) every leg atomically via a mark-
            all / unmark-all loop. Only renders in Regular Mode when
            every leg has been picked up (has fulfilment). */}
        {!advisoryOnly && (
          <GroupAckFooter
            practices={opt.practices}
            subscriptionId={subscriptionId}
            timelineLineageId={timelineLineageId}
            onAckChanged={onAckChanged}
          />
        )}
        {/* Group "Order both together" button. Regular Mode only —
            hybrid AND uses per-item Order buttons (each ingredient is
            its own purchase decision; farmer might already have one).
            Pure Advisory-Only has no order flow. */}
        {canOrderInApp && !advisoryOnly && !anyInFlight && (
          <div className="px-4 py-3 border-t border-[#DDD0B8] flex justify-end">
            <button
              onClick={() => onOrder(ids)}
              disabled={isOrderingAny || isAnyOrdered}
              className="text-xs font-semibold text-white px-4 py-2 rounded-xl disabled:opacity-60"
              style={{ background: isAnyOrdered ? '#16a34a' : '#3A7D44' }}
            >
              {isAnyOrdered
                ? tAction('ordered')
                : isOrderingAny
                  ? '…'
                  : tRel('orderAllTogether', { count: ids.length })}
            </button>
          </div>
        )}
      </div>
    )
  }

  // Otherwise: render each Part as its own block. Between Parts: a
  // labelled "AND" pill (same shape as the OR pill within a choice
  // Part) so the top-level concatenation is visible. Within a choice
  // Part: OR pills between Options.
  // v2 (2026-09-23 complex-in-Checkbox3): when a Relation contains 2+
  // choice Parts (e.g. ((A OR B) + (C OR D))), each blue "Choose one"
  // container gets a step number in its header — "1. Choose one" /
  // "2. Choose one" — so the farmer sees the AND concatenation as
  // discrete steps rather than two independent OR lists. The AND
  // pill between the containers is easy to miss; the numbering
  // makes "you need one from each" self-evident.
  const totalChoiceParts = parts.reduce(
    (n, pt) => n + (pt.options.length > 1 ? 1 : 0),
    0,
  )
  return (
    <div className="space-y-2">
      {parts.map((part, partIdx) => {
        // 2026-06-26 — Pure-OR-at-Part-level collapse. When a Part
        // inside a multi-Part Relation has ≥ 2 single-practice
        // Options (e.g. Part 2 of (A+B) AND (C OR D)), the OR is
        // again a dealer-side substitution path that doesn't reach
        // the farmer. Collapse to ONE PracticeCard with the merged
        // L2 label, same as the top-level pure-OR collapse — without
        // this, the farmer sees "Microbial pesticides OR Microbial
        // pesticides" inside a Complex Relation.
        const isPartPureOr =
          part.options.length >= 2 &&
          part.options.every(o => o.practices.length === 1)
        // 2026-09-16 — v1.4: skip the Part-level pure-OR collapse in
        // advisory-only mode too. Farmer is the buyer and needs to
        // see each leg with its own Brands button + details.
        if (isPartPureOr && !advisoryOnly) {
          const orPractices = part.options.map(o => o.practices[0])
          // 2026-06-29 — Same pre-/post-decision swap as the
          // top-level pure-OR collapse: once a leg has been picked
          // (AVAILABLE / SENT_FOR_APPROVAL / APPROVED), use that
          // leg's data so the chip + brand details reflect the
          // farmer's actual fulfilment, not a NOT_NEEDED sibling.
          const CHOSEN_STATUSES_P = new Set(['AVAILABLE', 'SENT_FOR_APPROVAL', 'APPROVED'])
          const chosenPracticeP = orPractices.find(p => {
            const s = p.fulfilment?.status
            return s != null && CHOSEN_STATUSES_P.has(s)
          })
          const head = chosenPracticeP ?? orPractices[0]
          const labels = chosenPracticeP
            ? [chosenPracticeP.l2_name_loc || humanizeType(chosenPracticeP.l2_type) || '']
            : Array.from(new Set(
                orPractices.map(p => p.l2_name_loc || humanizeType(p.l2_type) || ''),
              )).filter(Boolean)
          const joinedLabel = labels.length > 1
            ? labels.join(` ${tRel('orJoin')} `)
            : labels[0]
          const ids = orPractices.map(p => p.id)
          const isOrderingAny = ids.some(id => orderingPractice === id)
          const isAnyOrdered = ids.some(id => orderSuccess === id)
          return (
            <div key={part.part}>
              <PracticeCard
                practice={head}
                labelOverride={joinedLabel}
                onOrder={() => onOrder(ids)}
                isOrdering={isOrderingAny}
                ordered={isAnyOrdered}
                subscriptionId={subscriptionId}
                timelineLineageId={timelineLineageId}
                onAckChanged={onAckChanged}
                advisoryOnly={advisoryOnly}
                enableInAppOrders={canOrderInApp}
                pastWindow={pastWindow}
        timelineFromDate={timelineFromDate}
        timelineToDate={timelineToDate}
              />
              {partIdx < parts.length - 1 && (
                <div className="flex items-center my-3">
                  <div className="h-px flex-1 bg-emerald-200" />
                  <span className="px-3 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded">
                    {tRel('andBetweenParts')}
                  </span>
                  <div className="h-px flex-1 bg-emerald-200" />
                </div>
              )}
            </div>
          )
        }
        // 2026-09-16 — v1.5: hoist isChoice out of the map so the
        // whole options block can be conditionally wrapped in a blue
        // "Choose one" container in advisory-only mode. The container
        // gives OR groups a visual identity that mirrors the existing
        // green "Apply all together" container for AND groups.
        const isChoicePart = part.options.length > 1
        // v2 (2026-09-23 OR-in-Checkbox3) — pure OR-of-singles: every
        // option is a single practice. Only THIS shape gets the shared
        // Order button treatment + per-item Order-button suppression.
        // Mixed OR (contains a compound option) keeps its per-item
        // Order buttons on the singles so the farmer still has an
        // order path for those legs; the compound retains its own
        // "Order all together" button as before.
        const isPurePartOrOfSingles = isChoicePart
          && part.options.every(o => o.practices.length === 1)
        const optionsBody = part.options.map((opt, optIdx) => {
            const ids = opt.practices.map(p => p.id)
            const isOrderingAny = ids.some(id => orderingPractice === id)
            const isAnyOrdered = ids.some(id => orderSuccess === id)
            const isCompound = opt.practices.length > 1
            const isChoice = isChoicePart

            return (
              <div key={opt.option}>
                {isChoice && optIdx > 0 && !advisoryOnly && (
                  <div className="flex items-center my-2">
                    <div className="h-px flex-1 bg-slate-300" />
                    <span className="px-3 text-xs font-bold text-[#7A8C7E] bg-[#F5F0E8] rounded">
                      {tRel('orSeparator')}
                    </span>
                    <div className="h-px flex-1 bg-slate-300" />
                  </div>
                )}
                {isCompound ? (() => {
                  // Same pill + Order-suppression logic as the pure-AND
                  // branch above. Repeats inline because the loop
                  // captures `opt`/`ids` per iteration.
                  const anyInFlight = opt.practices.some(p => {
                    const f = p.fulfilment ?? null
                    return (f && fulfilmentToPill(f) != null) || p.is_purchased || !!p.purchased_at
                  })
                  // v2 (2026-09-23 complex-in-Checkbox3): if this
                  // compound sits inside an OR (isChoicePart=true),
                  // per-item Order taps must carry the OR camp mutex
                  // so the basket-builder enforces "one mix only" —
                  // ticking A (from A+B camp) un-ticks C and D (the
                  // C+D camp). No mutex if the compound is standalone
                  // (isPureAndGroup handles that case).
                  const compoundCamps = isChoicePart
                    ? part.options.map(o => o.practices.map(pp => pp.id))
                    : undefined
                  // v1.7 mirror: same header-drop + emerald border +
                  // BigPlusSeparator treatment as the top-level
                  // isPureAndGroup branch above.
                  // 2026-09-29 — Mirror the pure-AND branch:
                  // emerald container + no top pill in both modes;
                  // the border + BigPlusSeparator convey the AND.
                  const innerAndCls = 'bg-white rounded-2xl border border-emerald-200 shadow-sm overflow-hidden'
                  return (
                  <div className={innerAndCls}>
                    <div>
                      {opt.practices.flatMap((p, i) => {
                        const f = p.fulfilment ?? null
                        const pillName = f ? fulfilmentToPill(f) : null
                        const pillTone = pillName ? MANAGE_PILL_TONE[pillName] : null
                        // 2026-09-16 — v1.4: same swap as the pure-AND
                        // branch above — PracticeCard (insideContainer)
                        // when advisoryOnly.
                        // 2026-09-29 — Same as pure-AND branch:
                        // Regular Mode also uses PracticeCard with
                        // insideContainer + hideAckFooter so each
                        // leg carries the full post-purchase
                        // context (brand, dose, application method,
                        // instructions) and the container renders
                        // one group-level ack.
                        const card = (
                          <PracticeCard
                            key={p.id}
                            practice={p}
                            onOrder={() => onOrder([p.id], compoundCamps)}
                            isOrdering={orderingPractice === p.id}
                            ordered={orderSuccess === p.id}
                            subscriptionId={subscriptionId}
                            timelineLineageId={timelineLineageId}
                            onAckChanged={onAckChanged}
                            advisoryOnly={advisoryOnly}
                            // v2 (2026-09-23 complex-in-Checkbox3):
                            // hybrid AND = per-item Order buttons on.
                            // Regular Mode still uses the group button
                            // below; Pure Advisory-Only shows neither.
                            enableInAppOrders={canOrderInApp}
                            pastWindow={pastWindow}
        timelineFromDate={timelineFromDate}
        timelineToDate={timelineToDate}
                            insideContainer
                            hideAckFooter
                            // 2026-09-29 — Collapse/expand
                            // Advisory-Only only; see pure-AND
                            // branch above for rationale.
                            {...(advisoryOnly ? cardCollapseProps(p) : {})}
                          />
                        )
                        void pillName; void pillTone;
                        // 2026-09-29 — separator in both modes.
                        return i === 0
                          ? [card]
                          : [<BigPlusSeparator key={`plus-${p.id}`} />, card]
                      })}
                    </div>
                    {!advisoryOnly && (
                      <GroupAckFooter
                        practices={opt.practices}
                        subscriptionId={subscriptionId}
                        timelineLineageId={timelineLineageId}
                        onAckChanged={onAckChanged}
                      />
                    )}
                    {/* Group "Order both together" — Regular Mode only.
                        Hybrid uses per-item Order buttons above so the
                        farmer can order each ingredient separately. */}
                    {canOrderInApp && !advisoryOnly && !anyInFlight && (
                      <div className="px-4 py-3 border-t border-[#DDD0B8] flex justify-end">
                        <button
                          onClick={() => onOrder(ids)}
                          disabled={isOrderingAny || isAnyOrdered}
                          className="text-xs font-semibold text-white px-4 py-2 rounded-xl disabled:opacity-60"
                          style={{ background: isAnyOrdered ? '#16a34a' : '#3A7D44' }}
                        >
                          {isAnyOrdered
                            ? tAction('ordered')
                            : isOrderingAny
                              ? '…'
                              : tRel('orderAllTogether', { count: ids.length })}
                        </button>
                      </div>
                    )}
                  </div>
                  )
                })() : (
                  // Single practice in this Option — render a normal practice card with
                  // its own Order button that sends just this practice id.
                  // 2026-09-16 — v1.5: inside a blue "Choose one"
                  // container (advisoryOnly + isChoice), strip the
                  // card's outer border so it renders as a row
                  // within the container.
                  // v2 (2026-09-23 OR-in-Checkbox3): inside an OR
                  // container in advisory-only (incl. hybrid) mode,
                  // suppress the per-item Order button — the whole
                  // "Choose one" container gets ONE shared Order
                  // button below since only one of the pair can be
                  // bought. Regular Mode keeps its per-item buttons.
                  <PracticeCard
                    practice={opt.practices[0]}
                    onOrder={() => onOrder(ids)}
                    isOrdering={isOrderingAny}
                    ordered={isAnyOrdered}
                    subscriptionId={subscriptionId}
                    timelineLineageId={timelineLineageId}
                    onAckChanged={onAckChanged}
                    advisoryOnly={advisoryOnly}
                    enableInAppOrders={canOrderInApp && !(isPurePartOrOfSingles && advisoryOnly)}
                    pastWindow={pastWindow}
        timelineFromDate={timelineFromDate}
        timelineToDate={timelineToDate}
                    insideContainer={advisoryOnly && isChoice}
                    {...cardCollapseProps(opt.practices[0])}
                  />
                )}
              </div>
            )
        })
        // v2 (2026-09-23 OR-in-Checkbox3) — shared Order button for the
        // "Choose one" container. Applies to the pure OR-of-singles
        // case (every Option has exactly one practice). Mixed OR groups
        // that contain a compound Option keep the compound's own group-
        // level "Order all together" button — layering a second shared
        // button on top would be ambiguous ("order which leg?").
        const orPractices = isPurePartOrOfSingles ? part.options.map(o => o.practices[0]) : []
        const orAnyCommitted = orPractices.some(
          p => !!p.purchased_at || !!p.purchase_locked_by_order,
        )
        const orAnyInFlight = orPractices.some(p => {
          const f = p.fulfilment ?? null
          return f != null && fulfilmentToPill(f) != null
        })
        const orIds = orPractices.map(p => p.id)
        const orShowGroupOrder = isPurePartOrOfSingles && canOrderInApp && advisoryOnly
          && !orAnyCommitted && !orAnyInFlight
        // 1-indexed ordinal of THIS choice-part among all choice-parts
        // in the current Relation. Only used when totalChoiceParts > 1
        // (single choice-part gets no number — no ambiguity to resolve).
        const choicePartOrdinal = parts
          .slice(0, partIdx + 1)
          .reduce((n, pt) => n + (pt.options.length > 1 ? 1 : 0), 0)
        const showStepNumber = totalChoiceParts > 1 && isChoicePart
        return (
        <div key={part.part}>
          {advisoryOnly && isChoicePart ? (
            <div className="bg-white rounded-2xl border border-blue-200 shadow-sm overflow-hidden">
              <div className="flex items-center gap-2 px-4 py-2 border-b border-blue-200 bg-blue-50">
                <div className="w-1 h-5 rounded-full bg-blue-500" />
                <p className="text-xs font-bold text-blue-700 uppercase tracking-wide">
                  {showStepNumber ? `${choicePartOrdinal}. ` : ''}
                  {tAdvisoryOnlyRel('chooseOne')}
                </p>
              </div>
              {/* 2026-09-17 — v1.7: intersperse a big OR pill between
                  option rows instead of a subtle divide-y. Symbol-first
                  visual language for low-literacy farmers.
                  v1.7.1: tightened padding (p-2 + space-y-1) so more
                  fits per fold on narrow phones. */}
              <div className="p-2 space-y-1">
                {optionsBody.flatMap((el, i) =>
                  i === 0
                    ? [el]
                    : [<BigOrSeparator key={`or-${i}`} />, el],
                )}
              </div>
              {orShowGroupOrder && (
                <div className="px-4 py-3 border-t border-blue-200 flex justify-end">
                  <button
                    onClick={() => onOrder(
                      orIds,
                      // Camps: each Option is a camp; here every camp
                      // is a single practice (pure OR-of-singles).
                      part.options.map(o => o.practices.map(p => p.id)),
                    )}
                    className="text-xs font-semibold text-white px-4 py-2 rounded-xl"
                    style={{ background: '#3A7D44' }}>
                    {tAdvisoryOnlyRel('orderOneOfThese')}
                  </button>
                </div>
              )}
            </div>
          ) : optionsBody}
          {partIdx < parts.length - 1 && (
            // v2 (2026-09-23 complex-in-Checkbox3): in advisory-only,
            // use the big green + between Parts (same symbol as inside
            // AND compounds) so the operator has the same visual
            // weight as the OR pill inside a Choose-one box. Reinforces
            // the "you need one from each" reading with symbol-first
            // language rather than a small mint pill lost between the
            // two blue containers.
            advisoryOnly ? (
              <BigPlusSeparator />
            ) : (
              <div className="flex items-center my-3">
                <div className="h-px flex-1 bg-emerald-200" />
                <span className="px-3 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded">
                  {tRel('andBetweenParts')}
                </span>
                <div className="h-px flex-1 bg-emerald-200" />
              </div>
            )
          )}
        </div>
        )
      })}
    </div>
  )
}

// Ongoing panel (2026-09-16, v1.6). Collapsed by default. Holds
// frequency + event-triggered timelines that don't fit any single
// cluster — a fertigation schedule that runs every 3 days, a CHA/QA
// response window that stays open until the farmer acts, etc.
// Practices render with the same accordion behaviour as inside a
// cluster (tap header to expand, exclusive-expand within the panel).
function OngoingPanel({
  timelines, subscriptionId, onAckChanged, locale, tLabel,
  enableInAppOrders = false,
}: {
  timelines: TimelineItem[]
  subscriptionId: string
  onAckChanged: () => void
  locale: string
  tLabel: (k: string, vars?: Record<string, string | number>) => string
  // v2 (2026-09-22 Checkbox 3) — forwarded to Ongoing PracticeCards
  // so hybrid mode gets Order buttons on ongoing (frequency /
  // event-triggered) practices too.
  enableInAppOrders?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const [expandedPracticeId, setExpandedPracticeId] = useState<string | null>(null)
  const tAdvisoryOnly = useTranslations('advisoryOnly')
  const totalPractices = timelines.reduce(
    (sum, tl) => sum + (tl.practices?.length || 0), 0,
  )
  if (totalPractices === 0) return null
  return (
    <div className="bg-white rounded-2xl border border-amber-200 shadow-sm overflow-hidden mt-4">
      <button
        onClick={() => setExpanded(e => !e)}
        className="w-full flex items-center justify-between px-4 py-3 bg-amber-50 active:bg-amber-100">
        <div className="flex items-center gap-2">
          <span className="text-lg" aria-hidden="true">⟳</span>
          <p className="text-sm font-bold text-amber-900">
            {tAdvisoryOnly('ongoingTitle', { count: totalPractices })}
          </p>
        </div>
        <svg
          className={`w-5 h-5 text-amber-700 transition-transform ${expanded ? 'rotate-180' : ''}`}
          fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"
          aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7"/>
        </svg>
      </button>
      {expanded && (
        <div className="p-3 space-y-4">
          {timelines.map(tl => (
            <div key={tl.id}>
              <p className="text-xs font-semibold text-[#6B3F1F] uppercase tracking-wide mb-2">
                {timelineDateLabel(tl.from_date, tl.to_date, locale, tLabel('today'))}
              </p>
              <div className="space-y-2">
                {(tl.practices || []).map(p => (
                  <PracticeCard
                    key={p.id}
                    practice={p}
                    onOrder={() => {}}
                    isOrdering={false}
                    ordered={false}
                    subscriptionId={subscriptionId}
                    timelineLineageId={tl.lineage_id}
                    onAckChanged={onAckChanged}
                    advisoryOnly
                    enableInAppOrders={enableInAppOrders}
                    pastWindow={!!tl.past_window}
                    collapsed={expandedPracticeId !== p.id}
                    onToggleCollapsed={() =>
                      setExpandedPracticeId(prev => (prev === p.id ? null : p.id))
                    }
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// Compact in-group practice row (used inside a paired AND-group card)
// 2026-09-29 — Group-level "I've done this" for AND containers in
// Regular Mode. Renders one ack pill for the whole group so ticking
// once marks every leg as done (matching the "APPLY BOTH TOGETHER"
// semantic). No-op when any leg hasn't been picked up (fulfilment
// missing farmer_received_at) — matches the per-row footer's
// pickup gate.
function GroupAckFooter({
  practices, subscriptionId, timelineLineageId, onAckChanged,
}: {
  practices: Practice[]
  subscriptionId?: string
  timelineLineageId?: string | undefined
  onAckChanged?: () => void
}) {
  const tAck = useTranslations('practice.ack')
  const [busy, setBusy] = useState(false)
  if (!subscriptionId) return null
  const allPickedUp = practices.length > 0
    && practices.every(p => !!p.fulfilment?.farmer_received_at)
  if (!allPickedUp) return null
  const allMarked = practices.every(p => p.ack_status === 'MARKED')
  async function toggle() {
    if (busy) return
    setBusy(true)
    try {
      const action = allMarked ? 'unmark' : 'mark'
      for (const p of practices) {
        await api.post(`/farmer/practice-ack/${action}`, {
          subscription_id: subscriptionId,
          timeline_lineage_id: timelineLineageId || '',
          practice_id: p.id,
          occurrence_date: p.occurrence_date || '',
        })
      }
      onAckChanged?.()
    } catch {
      // best-effort; individual failures re-surface via reload state
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="border-t border-[#DDD0B8] px-4 py-2.5">
      <button
        onClick={toggle}
        disabled={busy}
        className="flex items-center gap-2 text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed">
        <span
          className={`inline-flex items-center justify-center w-6 h-6 rounded-full border shrink-0 ${
            allMarked
              ? 'bg-emerald-600 border-emerald-700 text-white'
              : 'bg-[#F5F0E8] border-[#DDD0B8] text-[#7A8C7E]'
          }`}>
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={3} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7"/>
          </svg>
        </span>
        <span className={`${allMarked ? 'text-emerald-700' : 'text-[#6B3F1F]'}`}>
          {tAck('mark')}
        </span>
      </button>
    </div>
  )
}


function InnerPracticeRow({
  practice,
  pillName, pillTone, onPillClick, tPill,
  subscriptionId, timelineLineageId, onAckChanged,
}: {
  practice: Practice
  // 2026-06-26 — Optional Manage-pill chip on the right edge of the
  // row. Mirrors the chip PracticeCard renders for standalones, so a
  // farmer looking at an AND group can see each leg's fulfilment
  // state (Routed / For Approval / Returned / Ready for pickup)
  // without having to bounce out to the Manage tab. When any leg
  // has a pill, the parent AND container suppresses its
  // "Order both together" button — there's already an order in
  // flight.
  pillName?: ManagePill | null
  pillTone?: { bg: string; fg: string } | null
  onPillClick?: () => void
  tPill?: (k: string) => string
  // 2026-06-30 — Per-leg post-pickup affordances. When the farmer
  // has received the input for this leg (farmer_received_at set), the
  // row gains the PurchasedSummary block (brand + manufacturer +
  // dose) and the "I've done this" tick — parity with how standalone
  // PracticeCards behave after pickup. Without these, the farmer
  // looks at a picked-up AND leg and sees only the L2 label, with no
  // way to acknowledge completion and no brand context to act on.
  // Pre-fix the legs reverted to a bare label, looking identical to
  // a pending advisory.
  subscriptionId?: string
  timelineLineageId?: string | undefined
  onAckChanged?: () => void
}) {
  const l2Label = practice.l2_name_loc || humanizeType(practice.l2_type)
  const fulf = practice.fulfilment ?? null
  const pickedUp = !!fulf?.farmer_received_at
  return (
    <div>
      <div className="px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex-1 min-w-0">
          {(practice.is_special_input
            || (practice.frequency_days != null && practice.frequency_days > 0)) && (
            <div className="flex items-center gap-2 flex-wrap mb-0.5">
              {practice.is_special_input && (
                <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full">Adjuvant</span>
              )}
              {practice.frequency_days != null && practice.frequency_days > 0 && (
                <span className="text-xs bg-amber-100 text-amber-700 border border-amber-200 px-2 py-0.5 rounded-full">
                  {practice.frequency_days === 1 ? 'Every day' : `Every ${practice.frequency_days} days`}
                </span>
              )}
            </div>
          )}
          <p className="text-sm font-medium text-[#6B3F1F]">
            {l2Label || 'General Advisory'}
          </p>
        </div>
        {pillName && pillTone && tPill && (
          <button
            onClick={e => { e.stopPropagation(); onPillClick?.() }}
            className="shrink-0 text-xs font-semibold px-3 py-1.5 rounded-xl"
            style={{ background: pillTone.bg, color: pillTone.fg }}>
            {tPill(pillName)}
            {fulf?.status === 'POSTPONED' && fulf.postpone_days_remaining != null
              ? ` · ${fulf.postpone_days_remaining}d` : ''}
          </button>
        )}
      </div>
      {pickedUp && fulf?.brand_name && (
        <PurchasedSummary
          brand={fulf.brand_name}
          manufacturer={fulf.manufacturer_name}
          siblings={fulf.siblings}
          primaryVolume={fulf.given_volume}
          primaryPerApplicationVolume={fulf.per_application_volume}
          primaryUnit={fulf.volume_unit}
          primaryRole={null}
        />
      )}
      {pickedUp && subscriptionId && (
        <PracticeAckFooter
          practice={practice}
          subscriptionId={subscriptionId}
          timelineLineageId={timelineLineageId}
          onAckChanged={onAckChanged ?? (() => {})}
        />
      )}
    </div>
  )
}

// ── Batch 18 — DBS Pre-sowing inputs strip ─────────────────────────────────
//
// Per the 2026-05-31 carve-out (project_rootstalk_dbs_v1.md):
// - DBS purchase available pre-start-date, advisory listing deferred.
// - Annual packages only.
// - Window closes when crop_start_date <= today.
// - Server tells us count + has_locked_brand + practice_ids per category.
// Strip is invisible when both categories return `available: false`.
type DBSPreview = {
  category: 'PESTICIDE' | 'FERTILIZER'
  count: number
  available: boolean
  reason: string | null
  has_locked_brand: boolean
  practice_ids: string[]
  client_id: string
}

type Recipient = {
  user_id: string
  name: string
  phone: string
  shop_name?: string | null
  distance_km?: number
  is_promoter?: boolean
}

// Phase 2 of the Orders restructure (2026-06-02): show all orders
// (regular + seed) for ONE subscription, inline on its advisory page.
// Reuses the same status palette + card shape /orders uses so the
// farmer reads them consistently. Empty state explicitly says "for
// this crop" so the farmer doesn't worry about other crops' orders.

const ORDERS_STATUS_COLOUR: Record<string, string> = {
  SENT:               'bg-purple-100 text-purple-700',
  PROCESSING:         'bg-blue-100 text-blue-700',
  SENT_FOR_APPROVAL:  'bg-amber-100 text-amber-700',
  PARTIALLY_APPROVED: 'bg-orange-100 text-orange-700',
  COMPLETED:          'bg-emerald-100 text-emerald-700',
  CANCELLED:          'bg-stone-100 text-[#7A8C7E]',
  // Seed-only statuses
  DRAFT:              'bg-stone-100 text-[#7A8C7E]',
  APPROVED:           'bg-blue-100 text-blue-700',
  PURCHASED:          'bg-emerald-100 text-emerald-700',
}

type SubOrder =
  | {
      kind: 'REGULAR'
      id: string; status: string; date_from: string; date_to: string
      created_at: string
      item_count?: number; is_max_count?: boolean
      category?: 'PESTICIDE' | 'FERTILIZER' | null
    }
  | {
      kind: 'SEED'
      id: string; status: string; variety_name: string | null
      unit: string | null; quantity: number | null; total_price: number | null
      created_at: string
    }

function SubscriptionOrders({ subscriptionId }: { subscriptionId: string }) {
  const router = useRouter()
  const locale = useLocale()
  const [orders, setOrders] = useState<SubOrder[] | null>(null)

  useEffect(() => {
    let cancelled = false
    api.get<{ orders: SubOrder[] }>(
      `/farmer/subscriptions/${subscriptionId}/orders`,
    )
      .then(({ data }) => { if (!cancelled) setOrders(data.orders || []) })
      .catch(() => { if (!cancelled) setOrders([]) })
    return () => { cancelled = true }
  }, [subscriptionId])

  if (orders === null) {
    return (
      <div className="mx-4 mt-4 h-20 bg-white/60 border border-[#DDD0B8] rounded-2xl animate-pulse" />
    )
  }

  return (
    <div className="mx-4 mt-4">
      <p className="text-xs font-semibold text-[#6B3F1F] uppercase tracking-wider mb-2 px-1">
        Orders for this crop
      </p>
      {orders.length === 0 ? (
        <div className="bg-white border border-[#DDD0B8] rounded-2xl p-4 text-center">
          <p className="text-xs text-[#7A8C7E]">No orders yet for this crop.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {orders.map(o => (
            <button key={`${o.kind}:${o.id}`} onClick={() => router.push(
              o.kind === 'SEED' ? `/seed-orders/${o.id}` : `/orders/${o.id}`,
            )}
              className="w-full bg-white rounded-2xl p-3 border border-[#DDD0B8] shadow-sm text-left active:scale-[0.98] transition-transform">
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-semibold text-[#7A8C7E] uppercase tracking-wider">
                    {o.kind === 'SEED' ? 'Seed' : (o.category?.toLowerCase() || 'order')}
                  </span>
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${ORDERS_STATUS_COLOUR[o.status] || 'bg-stone-100 text-[#7A8C7E]'}`}>
                    {o.status.replace(/_/g, ' ')}
                  </span>
                </div>
                <span className="text-[10px] text-[#7A8C7E]">
                  {new Date(o.created_at).toLocaleDateString(locale, { day: '2-digit', month: 'short' })}
                </span>
              </div>
              {o.kind === 'SEED' ? (
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-sm font-semibold text-[#6B3F1F] truncate">{o.variety_name || 'Unknown variety'}</p>
                  {o.quantity != null && o.unit && (
                    <p className="text-xs text-[#7A8C7E] shrink-0">
                      {o.quantity} {o.unit}{o.total_price != null ? ` · ₹${o.total_price}` : ''}
                    </p>
                  )}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm text-[#6B3F1F]">
                    {new Date(o.date_from).toLocaleDateString(locale, { day: '2-digit', month: 'short' })}
                    {' — '}
                    {new Date(o.date_to).toLocaleDateString(locale, { day: '2-digit', month: 'short' })}
                  </p>
                  {o.item_count !== undefined && o.item_count > 0 && (
                    <span className="text-xs text-[#7A8C7E] shrink-0">
                      {o.is_max_count ? 'Max ' : ''}{o.item_count} item{o.item_count !== 1 ? 's' : ''}
                    </span>
                  )}
                </div>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function DBSStrip({ subscriptionId }: { subscriptionId: string }) {
  const router = useRouter()
  const [pesticide, setPesticide] = useState<DBSPreview | null>(null)
  const [fertilizer, setFertilizer] = useState<DBSPreview | null>(null)
  const [pickerCategory, setPickerCategory] = useState<'PESTICIDE' | 'FERTILIZER' | null>(null)
  const [pickerTab, setPickerTab] = useState<'dealers' | 'facilitators'>('dealers')
  const [dealers, setDealers] = useState<Recipient[]>([])
  const [facilitators, setFacilitators] = useState<Recipient[]>([])
  const [pickerLoading, setPickerLoading] = useState(false)
  const [sending, setSending] = useState<string | null>(null)
  const [lockedExplainer, setLockedExplainer] = useState<string | null>(null)

  useEffect(() => {
    const fetchPreview = async (category: 'PESTICIDE' | 'FERTILIZER') => {
      try {
        const { data } = await api.get<DBSPreview>(
          `/farmer/subscriptions/${subscriptionId}/dbs-bulk-preview?category=${category}`,
        )
        if (category === 'PESTICIDE') setPesticide(data)
        else setFertilizer(data)
      } catch { /* preview failures hide the strip */ }
    }
    void fetchPreview('PESTICIDE')
    void fetchPreview('FERTILIZER')
  }, [subscriptionId])

  const visible = (pesticide?.available || fertilizer?.available) ?? false
  if (!visible) return null

  async function openPicker(category: 'PESTICIDE' | 'FERTILIZER') {
    const preview = category === 'PESTICIDE' ? pesticide : fertilizer
    if (!preview || !preview.available) return
    setPickerCategory(category)
    setPickerLoading(true)
    try {
      const params = new URLSearchParams({
        category,
        practice_ids: preview.practice_ids.join(','),
      })
      const { data } = await api.get<{
        dealers: Recipient[]
        facilitators: Recipient[]
        has_locked_brand: boolean
        locked_brand_explainer: string | null
      }>(`/farmer/subscriptions/${subscriptionId}/eligible-recipients-for-new-order?${params}`)
      setDealers(data.dealers || [])
      setFacilitators(data.facilitators || [])
      setLockedExplainer(data.locked_brand_explainer)
    } finally { setPickerLoading(false) }
  }

  async function sendToRecipient(r: Recipient, isDealer: boolean) {
    if (!pickerCategory) return
    const preview = pickerCategory === 'PESTICIDE' ? pesticide : fertilizer
    if (!preview) return
    setSending(r.user_id)
    try {
      const payload = isDealer
        ? { dealer_user_id: r.user_id }
        : { facilitator_user_id: r.user_id }
      const { data } = await api.post<{ id: string }>(`/farmer/orders/dbs-bulk`, {
        subscription_id: subscriptionId,
        client_id: preview.client_id,
        category: pickerCategory,
        ...payload,
      })
      router.push(`/orders/${data.id}`)
    } catch (err: unknown) {
      const e = err as { response?: { data?: { detail?: { message?: string } } } }
      alert(e?.response?.data?.detail?.message || 'Could not send the order.')
    } finally { setSending(null) }
  }

  const pesticideCount = pesticide?.count ?? 0
  const fertilizerCount = fertilizer?.count ?? 0
  const pesticideAvailable = pesticide?.available ?? false
  const fertilizerAvailable = fertilizer?.available ?? false

  return (
    <>
      <div className="mx-4 mt-4 bg-white border border-[#DDD0B8] rounded-2xl p-4 shadow-sm">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-xl">🌾</span>
          <p className="font-semibold text-[#6B3F1F] text-sm">Pre-sowing inputs</p>
        </div>
        <p className="text-xs text-[#7A8C7E] mb-3 leading-relaxed">
          Order what you need before sowing. One bulk order per category.
          The dealer may pick between alternatives — your final list could be shorter.
        </p>
        <div className="grid grid-cols-2 gap-2">
          <button onClick={() => openPicker('PESTICIDE')}
            disabled={!pesticideAvailable}
            className="py-2.5 rounded-xl text-xs font-semibold transition-colors disabled:opacity-40"
            style={{
              background: pesticideAvailable ? '#3A7D44' : '#e5e5e5',
              color: pesticideAvailable ? 'white' : '#7A8C7E',
            }}>
            {pesticideAvailable ? `Pesticides · ${pesticideCount} ${pesticideCount === 1 ? 'option' : 'options'}` : 'Pesticides — none'}
          </button>
          <button onClick={() => openPicker('FERTILIZER')}
            disabled={!fertilizerAvailable}
            className="py-2.5 rounded-xl text-xs font-semibold transition-colors disabled:opacity-40"
            style={{
              background: fertilizerAvailable ? '#3A7D44' : '#e5e5e5',
              color: fertilizerAvailable ? 'white' : '#7A8C7E',
            }}>
            {fertilizerAvailable ? `Fertilizers · ${fertilizerCount} ${fertilizerCount === 1 ? 'option' : 'options'}` : 'Fertilizers — none'}
          </button>
        </div>
      </div>

      {/* Picker — same shape as /orders/[id]'s picker. Locked-brand
          orders show the purple banner + hide the facilitators tab. */}
      {pickerCategory && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end" onClick={() => !sending && setPickerCategory(null)}>
          <div className="bg-white rounded-t-2xl w-full max-h-[80vh] overflow-auto" onClick={e => e.stopPropagation()}
            style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
            <div className="px-4 py-3 border-b border-[#DDD0B8] flex items-center justify-between">
              <p className="font-semibold text-[#6B3F1F]">
                Send pre-sowing {pickerCategory === 'PESTICIDE' ? 'pesticides' : 'fertilizers'} to
              </p>
              <button onClick={() => !sending && setPickerCategory(null)} className="text-[#7A8C7E] text-xl">×</button>
            </div>
            {lockedExplainer && (
              <div className="mx-4 mt-3 bg-purple-50 border border-purple-200 rounded-xl px-3 py-2.5 text-xs text-purple-800 leading-relaxed">
                <p className="font-semibold mb-0.5">Brand-locked order</p>
                <p>{lockedExplainer}</p>
              </div>
            )}
            <div className="flex border-b border-[#DDD0B8]">
              {(['dealers', 'facilitators'] as const).map(t => {
                if (t === 'facilitators' && lockedExplainer) return null
                return (
                  <button key={t} onClick={() => setPickerTab(t)}
                    className={`flex-1 py-3 text-sm font-medium ${pickerTab === t ? 'text-[#6B3F1F] border-b-2 border-[#3A7D44]' : 'text-[#7A8C7E]'}`}>
                    {t === 'dealers' ? `Dealers (${dealers.length})` : `Facilitators (${facilitators.length})`}
                  </button>
                )
              })}
            </div>
            <div className="p-4 space-y-3">
              {pickerLoading ? (
                [1, 2, 3].map(i => <div key={i} className="h-20 bg-slate-100 rounded-xl animate-pulse" />)
              ) : (pickerTab === 'dealers' ? dealers : facilitators).length === 0 ? (
                <div className="text-center py-10 text-sm text-[#7A8C7E]">
                  No {pickerTab} found nearby.
                </div>
              ) : (
                (pickerTab === 'dealers' ? dealers : facilitators).map(r => {
                  const isDealer = pickerTab === 'dealers'
                  const busy = sending === r.user_id
                  return (
                    <div key={r.user_id} className="bg-white border border-[#DDD0B8] rounded-xl p-3 flex items-center justify-between">
                      <div className="min-w-0 mr-3">
                        <p className="font-semibold text-[#6B3F1F] text-sm truncate">{r.name}</p>
                        {isDealer && r.shop_name && <p className="text-xs text-[#7A8C7E] truncate">{r.shop_name}</p>}
                        {typeof r.distance_km === 'number' && <p className="text-xs text-[#7A8C7E]">{r.distance_km} km away</p>}
                        {r.is_promoter && <span className="text-[10px] text-purple-700 bg-purple-100 px-1.5 py-0.5 rounded-full font-medium">Promoter</span>}
                      </div>
                      <button onClick={() => sendToRecipient(r, isDealer)}
                        disabled={!!sending}
                        className="shrink-0 px-4 py-2 rounded-xl text-white text-sm font-semibold disabled:opacity-50"
                        style={{ background: '#3A7D44' }}>
                        {busy ? 'Sending…' : 'Send'}
                      </button>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
