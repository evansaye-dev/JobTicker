import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, fileToBase64 } from "@hatch/space-sdk/client";
import { api, adoptSessionToken, setStayLoggedIn, type ApiResponse } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { EditLayer } from "./edit-mode";

// Form inputs take their limits (maxLength, min/max, required, …)
// from the server actions' own request schemas, so the page and the
// server can never disagree about what a field accepts.
const FIELDS = actionFields<typeof Actions>();

type Bootstrap = ApiResponse<typeof api, "getBootstrap">;
type Lead = Bootstrap["leads"][number];
type Profile = Bootstrap["profiles"][number];

const STAGES = [
  "Applied",
  "First Interview",
  "Second Interview",
  "Third Interview",
  "Offer",
  "Accepted",
  "Rejected",
  "No Reply",
  "Declined",
  "Withdrew",
];

const TABS = [
  { id: "home", label: "Home" },
  { id: "search", label: "Search Jobs" },
  { id: "list", label: "My Jobs" },
  { id: "sankey", label: "Sankey" },
  { id: "resume", label: "Resume" },
  { id: "settings", label: "Settings" },
  { id: "how", label: "How it works" },
] as const;
// "admin" is not in TABS: the admin panel is admin-only, reached
// from Settings ("Open admin panel") and from the notifications
// panel's join-request rows.
type TabId = (typeof TABS)[number]["id"] | "admin" | "hidden" | "claude";

const DOCK_OVERFLOW_TABS: TabId[] = ["list", "sankey", "resume", "settings", "how"];

// Home Discovery flavour chips (test copy design): All is the
// best-match order; Fun / Gig filter to the picks carrying that
// tag; High pay, Closest, and Newest reorder the whole feed.
const HOME_FLAVOURS = [
  { id: "match", label: "All" },
  { id: "fun", label: "Fun" },
  { id: "gig", label: "Gig" },
  { id: "highpay", label: "High pay" },
  { id: "nearest", label: "Closest" },
  { id: "newest", label: "Newest" },
] as const;

function payTier(lead: Lead, profile: Profile): "strong" | "meets" | "below" | "unknown" {
  if (lead.hourlyLow == null) return "unknown";
  if (lead.hourlyLow >= profile.strongPayHourly) return "strong";
  if (lead.hourlyLow >= profile.payFloorHourly) return "meets";
  return "below";
}

// Salary options (per user, 2026-11-19: "needs salary options"):
// every pay amount in the app is stored and compared as an hourly
// rate (salary postings are converted at 2080 hours a year — see
// SALARY_HOURS_PER_YEAR below), but the Search filters and the pay
// badge must be readable in BOTH units. These helpers format an
// hourly amount as hourly, as its annual salary equivalent, or as
// both, so a salary-only search never has to be filtered with
// hourly-only labels.
const HOURS_PER_YEAR_FOR_LABELS = 2080;
function fmtUsd(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}
function hourlyToAnnual(hourly: number): number {
  return Math.round(hourly * HOURS_PER_YEAR_FOR_LABELS);
}
// The hourly value a salary minimum-pay option filters on: the
// annual amount converted back to hourly, rounded to cents so the
// stored filter value stays a short, stable string.
function annualToHourlyValue(annual: number): string {
  return String(Math.round((annual / HOURS_PER_YEAR_FOR_LABELS) * 100) / 100);
}
// Round annual amounts offered as salary minimum-pay options, on
// top of the hourly options that were always there.
const SALARY_MIN_PAY_OPTIONS: number[] = [
  40000, 50000, 60000, 70000, 80000, 90000, 100000, 125000, 150000, 200000,
];
const HOURLY_MIN_PAY_OPTIONS: number[] = [15, 20, 22, 25, 28, 30, 40, 50];

function payBadge(
  tier: ReturnType<typeof payTier>,
  profile: Profile,
  leadPayType?: string,
): string {
  // A salary posting's badge reads in salary; an hourly posting's
  // reads hourly; anything else follows the profile's own scale.
  const asSalary =
    leadPayType === "salary" ||
    (leadPayType !== "hourly" && profile.payType === "salary");
  const strong = asSalary
    ? `${fmtUsd(hourlyToAnnual(profile.strongPayHourly))}/yr`
    : `$${profile.strongPayHourly}/hr`;
  const floor = asSalary
    ? `${fmtUsd(hourlyToAnnual(profile.payFloorHourly))}/yr`
    : `$${profile.payFloorHourly}/hr`;
  switch (tier) {
    case "strong":
      return `Strong pay · ${strong}+`;
    case "meets":
      return `Meets ${floor} floor`;
    case "below":
      return `Below ${floor} floor`;
    default:
      return "Pay not listed";
  }
}

function stars(rating: number): string {
  const full = Math.round(rating);
  return "★".repeat(full) + "☆".repeat(Math.max(0, 5 - full));
}

function linkTypeLabel(linkType: string): string {
  switch (linkType) {
    case "employer_posting":
      return "Employer's own posting";
    case "employer_careers_page":
      return "Employer's careers page";
    case "board_posting":
      return "Board posting";
    default:
      return "No direct link found";
  }
}

// L4 repair (ported from the test copy, 2026-11-20): all dates
// render in America/New_York, matching the server's pinned "today",
// whatever timezone the viewer's device is in.
const NY_TZ = "America/New_York";
function fmtDate(iso: string): string {
  // Stored YYYY-MM-DD is a New York calendar date. Anchor it at noon
  // UTC so formatting it in New York can never shift it a day either way.
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12));
  return dt.toLocaleDateString("en-US", { timeZone: NY_TZ, month: "short", day: "numeric", year: "numeric" });
}

// Clean, user-level outcome for a crawl run. The stored run summary
// is the crawl agent's raw working narration (sourcing steps, slug
// and dedupe detail, token logs, source lists) — diagnostics only,
// never shown to the user. Every place that mentions a run derives
// its one short sentence from the run's status and counts here.
function cleanRunOutcome(run: { status: string; newCount: number; removedCount: number }): string {
  if (run.status === "running") return "Still checking — new listings will appear here when it finishes.";
  if (run.status === "failed") return "This check didn't finish, so your listings weren't changed.";
  if (run.newCount > 0 && run.removedCount > 0) return "Your list was refreshed — new matches added and closed listings removed.";
  if (run.newCount > 0) return "New matches were added to your list.";
  if (run.removedCount > 0) return "Listings that are no longer open were removed.";
  return "No changes — everything on your list is still current.";
}

// ---------- Combined build (2026-11-19): dashboard features -----------------
// Remote display: a remote job's worksite is home, so its stored
// distance is 0 — it must read "Remote", never "0.0 mi".
function isRemoteLead(lead: Lead): boolean {
  return /\bremote\b|work from home|work-from-home/i.test(
    `${lead.location} ${lead.title}`,
  );
}

function distanceLabel(lead: Lead): string {
  if (isRemoteLead(lead)) return "Remote";
  if (lead.distanceUnpinned) return "distance not pinned";
  return `${lead.distanceMi.toFixed(1)} mi`;
}

// One status line per card (replaces the separate Verified /
// Confirmed badges, which could contradict each other on one card).
function statusLine(lead: Lead): string {
  const rechecked = lead.lastRecheckDate
    ? ` · rechecked ${fmtDate(lead.lastRecheckDate)}`
    : "";
  // How the lead was extracted (ATS feed, structured data, board
  // or search listing) is crawl internals — it is not named on the
  // card (per owner, 2026-12-08: analyst / crawl narration does not
  // belong visible in the app). A flagged posting link is stated
  // only in plain user terms: it is being rechecked.
  const flagLabel =
    lead.closureFlag === "http_404" || lead.closureFlag === "http_410"
      ? " · Posting link no longer works — waiting on a recheck"
      : lead.closureFlag
        ? " · This posting is being rechecked"
        : "";
  let base: string;
  if (lead.verified && lead.recheckStatus === "confirmed") {
    base = `Real and local · verified on the employer's own posting${rechecked}`;
  } else if (lead.verified) {
    base = `Verified on the employer's own posting · not yet confirmed local${rechecked}`;
  } else if (lead.recheckStatus === "confirmed") {
    base = `Real and local · seen on a job board, employer posting not read${rechecked}`;
  } else if (lead.linkType === "employer_careers_page") {
    base = `Check before applying · employer's careers page, posting not read${rechecked}`;
  } else {
    base = `Check before applying · job-board listing only${rechecked}`;
  }
  return `${base}${flagLabel}`;
}

// QA fix (2026-12-08): a lead whose posting link answered 404/410
// is dead until a recheck finds it live again — it is not shown as
// verified (the server demotes it) and its Apply / Open listing
// controls are disabled, so nobody is sent to a dead posting.
function postingGone(lead: Lead): boolean {
  return lead.closureFlag === "http_404" || lead.closureFlag === "http_410";
}

// Scores never display below 0, whatever an older stored row holds.
function displayScore(lead: Lead): number {
  return Math.max(0, lead.matchScore);
}

// Data completeness (scoring fix, 2026-12-14): the fit score counts
// ONLY what is known about a listing, so what is missing — pay,
// verification, an employer rating, an apply link — is shown as its
// own indicator instead of silently dragging the score down. A
// strong-fit listing with thin data reads "strong fit, data
// incomplete", never just a low number.
function dataCompletenessShort(lead: Lead): string {
  if (lead.dataMissing.length === 0) return "Data complete";
  return `Data incomplete — missing: ${lead.dataMissing.join(", ")}`;
}

function dataCompletenessLine(lead: Lead): string {
  if (lead.dataMissing.length === 0) {
    return "Data complete — pay, verification, employer rating, and apply link are all on file.";
  }
  return `Data incomplete (${lead.dataCompleteness}% on file) — missing: ${lead.dataMissing.join(", ")}. The fit score counts only what's known, so missing data doesn't lower it.`;
}

// --- Profile hunt settings applied to Search (per user, 2026-11-19:
// "These settings didn't apply to the search filter") ----------------
// The server enforces a profile's hunt settings only when a listing
// is first imported: a listing that violates them is never stored as
// a Search match. But listings already in the cached reserve were
// imported under the settings of their day — when the user later
// changed Settings (for example, a manager who picked "Below my
// current role"), Search kept showing the old manager-level listings
// because the Search filter only ever applied its own manual
// filters, never the profile's saved settings. These helpers mirror
// the server's import-time checks (criteriaViolations + the pay
// floor, distance, and degree checks in actions.ts) against the
// fields every stored listing carries, so Search can re-check the
// whole reserve against the CURRENT settings on every render.
// Changing a setting therefore takes effect on the existing list
// immediately, and loosening a setting brings listings back —
// nothing is deleted or demoted. The one setting that cannot be
// re-checked this way is desk-vs-floor work setting: postings do
// not state it reliably, so (exactly as on the server) it guides
// the hunt and scoring, not this filter.
const PROFILE_LEVEL_LADDER = [
  "entry",
  "lead",
  "coordinator",
  "supervisor",
  "manager",
  "director",
  "executive",
] as const;

function effectiveProfileLevels(profile: Profile): string[] {
  const out = new Set<string>();
  for (const l of profile.roleLevels) {
    if ((PROFILE_LEVEL_LADDER as readonly string[]).includes(l)) out.add(l);
  }
  const idx = (PROFILE_LEVEL_LADDER as readonly string[]).indexOf(profile.currentLevel);
  if (idx >= 0) {
    if (profile.relativeLevel === "below") {
      for (const l of PROFILE_LEVEL_LADDER.slice(0, idx)) out.add(l);
    } else if (profile.relativeLevel === "same") {
      const cur = (PROFILE_LEVEL_LADDER as readonly string[])[idx];
      if (cur) out.add(cur);
    } else if (profile.relativeLevel === "above") {
      for (const l of PROFILE_LEVEL_LADDER.slice(idx + 1)) out.add(l);
    }
  }
  return [...out];
}

// The level a job title sits at, from its level words — the same
// ladder the server reads (titleLevel in actions.ts); null when the
// title carries no level signal.
function titleLevelOf(title: string): string | null {
  const t = title.toLowerCase();
  if (/\bchief\b|vice president|\bvp\b|executive/.test(t)) return "executive";
  if (/director/.test(t)) return "director";
  if (/manager/.test(t)) return "manager";
  if (/supervisor/.test(t)) return "supervisor";
  if (/coordinator/.test(t)) return "coordinator";
  if (/\blead\b/.test(t)) return "lead";
  if (/entry[- ]level|junior|trainee|\bintern\b/.test(t)) return "entry";
  return null;
}

// Every hunt setting on the profile that this listing falls outside,
// as short labels (empty = the listing fits the settings). Mirrors
// the server's criteriaViolations checks on the same stored text —
// the listing's stated requirements, title, company, category, and
// pay line — plus its pay floor, distance limit, and degree rule.
function profileCriteriaViolations(lead: Lead, profile: Profile): string[] {
  const out: string[] = [];
  if (!isRemoteLead(lead) && lead.distanceMi > profile.maxDistanceMi)
    out.push("past your distance limit");
  if (lead.hourlyLow != null && lead.hourlyLow < profile.payFloorHourly)
    out.push("below your pay floor");
  if (profile.excludeDegree && lead.bachelorRequired) out.push("degree required");
  const req = lead.requirements.join("\n").toLowerCase();
  const title = lead.title.toLowerCase();
  const company = lead.company.toLowerCase();
  const reqTitle = `${req}\n${title}`;
  if (profile.noManualLabor) {
    if (
      /\blift(s|ing|ed)?\b[^.\n]{0,24}\b([4-9]\d|\d{3,})\s*(lbs?|pounds)\b/.test(req) ||
      /\bfrequent(ly)?\b[^.\n]{0,16}\blift(s|ing|ed)?\b[^.\n]{0,24}\b\d+\s*(lbs?|pounds)\b/.test(req) ||
      /\bstand(s|ing)?\b[^.\n]{0,32}\bentire shift\b/.test(req) ||
      /\bmanual labor\b|\bphysically demanding\b|\bprolonged standing\b/.test(reqTitle)
    ) {
      out.push("manual labor");
    }
  }
  if (profile.noGovernment || profile.privateOnly) {
    if (
      /\bcity of\b|\bcounty of\b|\bstate of\b|\bfederal (government|agency|agencies)\b|\bu\.s\. government\b|\bgovernment (agency|agencies|department)\b|\busps\b|\bu\.s\. (army|navy|air force|postal)\b|\.gov\b/.test(
        `${company} ${title}`,
      ) ||
      lead.category.toLowerCase() === "government"
    ) {
      out.push("government / public sector");
    }
  }
  if (profile.excludeWeekends && /\bweekends?\b/.test(req)) out.push("weekend work");
  if (
    profile.excludeNights &&
    /\bnight shift\b|\bovernight shift\b|\bthird shift\b|\bgraveyard shift\b/.test(reqTitle)
  ) {
    out.push("night shifts");
  }
  if (
    profile.excludeContract &&
    /\bcontract (position|role|job|work)\b|\btemp-to-hire\b|\btemporary position\b/.test(reqTitle)
  ) {
    out.push("contract / temp work");
  }
  if (profile.excludePartTime && /\bpart[- ]time\b/.test(`${title} ${lead.payText.toLowerCase()}`)) {
    out.push("part-time work");
  }
  if (profile.excludeCommission && /\bcommission[- ]only\b|\b100% commission\b/.test(req)) {
    out.push("commission-only pay");
  }
  if (profile.excludeOnCall && /\bon[- ]call\b/.test(req)) out.push("on-call work");
  const levels = effectiveProfileLevels(profile);
  if (levels.length > 0) {
    const tl = titleLevelOf(lead.title);
    if (tl && !levels.includes(tl)) out.push("role level outside your chosen levels");
  }
  return out;
}

function passesProfileCriteria(lead: Lead, profile: Profile): boolean {
  return profileCriteriaViolations(lead, profile).length === 0;
}

// Plain-language note for a card whose listing sits outside the
// profile's settings (per owner, 2026-12-08: "Just because the jobs
// don't fit doesn't mean I'm not interested in them" — fit is
// information, not a gate). Names the specifics from the stored
// listing itself: the actual pay against the floor, the actual
// distance against the limit, plus the short rule labels for the
// rest. Null when the listing fits (or is saved/applied — those are
// the user's own picks, never flagged as outside anything).
function outsideSettingsNote(lead: Lead, profile: Profile): string | null {
  if (lead.applied || lead.saved) return null;
  const violations = profileCriteriaViolations(lead, profile);
  if (violations.length === 0) return null;
  const parts: string[] = [];
  for (const v of violations) {
    if (v === "below your pay floor" && lead.hourlyLow != null) {
      parts.push(
        `pays $${lead.hourlyLow.toFixed(2)}/hr, below your $${profile.payFloorHourly} floor`,
      );
    } else if (v === "past your distance limit" && !lead.distanceUnpinned) {
      parts.push(
        `${Math.round(lead.distanceMi)} miles away, past your ${profile.maxDistanceMi}-mile limit`,
      );
    } else {
      parts.push(v);
    }
  }
  return `Outside your settings: ${parts.join(" · ")}`;
}

// --- Smarter search ---------------------------------------------------------
// Whole-word, punctuation-insensitive, plural-tolerant matching with
// synonyms and one-typo tolerance, over the full card text. The
// index is built ONCE per lead list (a useMemo in App) and reused on
// every keystroke; the input itself is debounced before it reaches
// the filter.
function normTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t));
}

const SEARCH_SYNONYMS: Record<string, string[]> = {
  csr: ["customer", "service", "representative"],
  rep: ["representative"],
  admin: ["administrative", "administration", "office"],
  administrator: ["administrative", "administration"],
  dispatcher: ["dispatch"],
  dispatching: ["dispatch"],
  remote: ["remote", "wfh"],
  wfh: ["remote"],
  hr: ["human", "resource"],
  helpdesk: ["help", "desk", "support"],
  clerk: ["office", "administrative"],
  warehouse: ["warehouse", "logistic", "shipping"],
  logistics: ["logistic", "shipping", "warehouse"],
  coordinator: ["coordination"],
  ga: ["georgia"],
  atl: ["atlanta"],
};

function expandQueryToken(token: string): string[] {
  const out = new Set<string>([token]);
  for (const s of SEARCH_SYNONYMS[token] ?? []) out.add(s);
  return [...out];
}

function editDistanceAtMost1(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (la === lb) {
    let diffs = 0;
    for (let i = 0; i < la; i++) if (a[i] !== b[i] && ++diffs > 1) return false;
    return true;
  }
  const [short, long] = la < lb ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i++;
      j++;
    } else {
      if (skipped) return false;
      skipped = true;
      j++;
    }
  }
  return true;
}

interface SearchIndexEntry {
  tokens: Set<string>;
  locationTokens: Set<string>;
}

function buildSearchIndex(leads: Lead[]): Map<number, SearchIndexEntry> {
  const map = new Map<number, SearchIndexEntry>();
  for (const l of leads) {
    const reqs = l.requirements.join(" ");
    const all = normTokens(
      `${l.title} ${l.company} ${l.location} ${l.category} ${l.payText} ${l.fitNote} ${reqs}`,
    );
    map.set(l.id, {
      tokens: new Set(all),
      locationTokens: new Set(normTokens(l.location)),
    });
  }
  return map;
}

function tokenMatches(token: string, indexTokens: Set<string>): boolean {
  for (const variant of expandQueryToken(token)) {
    if (indexTokens.has(variant)) return true;
  }
  // One typo tolerated, for words long enough that a one-letter
  // slip is unambiguous.
  if (token.length >= 5) {
    for (const candidate of indexTokens) {
      if (Math.abs(candidate.length - token.length) <= 1 && editDistanceAtMost1(token, candidate)) {
        return true;
      }
    }
  }
  return false;
}

function searchMatches(query: string, entry: SearchIndexEntry | undefined): boolean {
  if (!entry) return false;
  const qt = normTokens(query);
  return qt.every((t) => tokenMatches(t, entry.tokens));
}

function locationMatches(query: string, entry: SearchIndexEntry | undefined): boolean {
  if (!entry) return false;
  const qt = normTokens(query);
  return qt.every(
    (t) => tokenMatches(t, entry.locationTokens) || tokenMatches(t, entry.tokens),
  );
}

// Hurried-reader helpers: show 2-3 sentences up front, full text one tap away.
function firstSentences(text: string, max = 3): { short: string; rest: string } {
  const parts = text.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [text];
  const clean = parts.map((x) => x.trim()).filter(Boolean);
  if (clean.length <= max) return { short: text.trim(), rest: "" };
  return { short: clean.slice(0, max).join(" "), rest: clean.slice(max).join(" ") };
}

function ExpandableText({
  text,
  className = "",
  sentences = 3,
}: {
  text: string;
  className?: string;
  sentences?: number;
}) {
  const [open, setOpen] = useState(false);
  const { short, rest } = firstSentences(text, sentences);
  if (!rest) return <p className={className}>{text}</p>;
  return (
    <p className={className}>
      {open ? text : short}{" "}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="font-semibold whitespace-nowrap text-[var(--accent)] hover:underline"
      >
        {open ? "Show less" : "Read more"}
      </button>
    </p>
  );
}

function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: NY_TZ,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// --- Resume parsing for the homepage profile header -------------------------
// The resume is stored as plain text: line 0 = name, line 1 = occupational
// title line (e.g. "Shipping • Dispatch • ..."), line 2 = contact line,
// then headed sections. These helpers pull the pieces the homepage shows;
// they return empty values when a profile has no resume so the homepage
// can show an honest empty state instead of inventing a title or history.

// Heading matching is forgiving on purpose: real resumes — especially
// the wildly different ones different hunters paste or upload — write
// the same section many ways ("Core Skills", "SKILLS:", "Technical
// Skills", "Work Experience"). Matching is case-insensitive, ignores
// a trailing colon, and accepts the common aliases below, so skills,
// summary, and history parse for every profile, not just one format.
function normHeading(line: string): string {
  return line.trim().toLowerCase().replace(/:$/, "");
}
const HEADING_ALIASES: Record<string, string[]> = {
  "Professional Summary": ["professional summary", "summary", "profile", "professional profile", "objective", "about"],
  "Core Skills": ["core skills", "skills", "technical skills", "key skills", "skills & abilities", "qualifications", "core competencies", "competencies"],
  "Summary of Qualifications": ["summary of qualifications"],
  "Professional Experience": ["professional experience", "experience", "work experience", "employment history", "work history", "professional background"],
  Education: ["education", "education & training", "academic background"],
  Expertise: ["expertise", "areas of expertise", "technical expertise"],
  // A section boundary only: resumes that end with a References
  // section keep those lines out of the Education box and render
  // the word as a heading in the Resume tab.
  References: ["references"],
};
const RESUME_HEADINGS_NORM = new Set(Object.values(HEADING_ALIASES).flat());
function isResumeHeading(line: string): boolean {
  return RESUME_HEADINGS_NORM.has(normHeading(line));
}








function profileInitials(name: string): string {
  const parts = name.replace(/[^a-zA-Z ]/g, " ").split(/\s+/).filter(Boolean);
  const usable = parts.length >= 3 ? parts.slice(-2) : parts;
  return usable
    .slice(0, 2)
    .map((p) => (p[0] ?? "").toUpperCase())
    .join("") || "?";
}

function profilePictureSrc(profile: Profile): string | null {
  if (!profile.pictureUrl) return null;
  return profile.pictureUrl;
}


function isOwnerProfile(profile: Profile): boolean {
  return profile.isOwner;
}
// Distinctive skill/tool words a lead's notes mention AND the
// profile's own resume also names — the overlap a person can
// honestly lead with on an application.
const SKILL_WORDS = [
  "sap", "inventory", "dispatch", "shipping", "receiving", "logistics",
  "scheduling", "data entry", "excel", "microsoft office", "customer service",
  "phones", "supervision", "management", "warehouse", "forklift",
  "billing", "invoicing", "tracking", "coordination",
];
function leadStrengths(lead: Lead, profile: Profile): string[] {
  const hay = `${lead.title} ${lead.category} ${lead.fitNote}`.toLowerCase();
  const resume = (profile.resumeText ?? "").toLowerCase();
  const out: string[] = [];
  for (const w of SKILL_WORDS) {
    if (out.length >= 3) break;
    if (hay.includes(w) && resume.includes(w)) {
      out.push(`Your resume covers ${w} — name it in the posting's own words.`);
    }
  }
  const roleHit = (profile.roles ?? "")
    .split(",")
    .map((r) => r.trim())
    .filter((r) => r.length >= 3 && `${lead.title} ${lead.category}`.toLowerCase().includes(r.toLowerCase()));
  if (roleHit.length > 0) {
    out.unshift(`This is one of your target roles: ${roleHit[0]}.`);
  }
  if (out.length === 0) {
    out.push("Lead with the experience on your resume that matches this posting's requirements list.");
  }
  return out.slice(0, 3);
}
// The decision framing for the "The call on this one" panel: a plain
// verdict (apply / worth a try / skip), then only the notes that
// change what the person does next — a hard screen that makes an
// application pointless, or a stated schedule to check first. The
// same rules for every profile.
function leadDecision(lead: Lead): { verdict: string; kind: "apply" | "try" | "skip"; notes: string[] } {
  const hay = `${lead.title} ${lead.category} ${lead.fitNote}`.toLowerCase();
  const notes: string[] = [];
  let verdict: string;
  let kind: "apply" | "try" | "skip";
  if (lead.bachelorRequired) {
    kind = "skip";
    verdict = "Skip — a degree is required. Hard screen.";
  } else if (lead.band === "Fair" || lead.band === "Stretch") {
    kind = "try";
    verdict = "Worth a try — after your strong matches. Lead with the work that transfers.";
  } else {
    kind = "apply";
    verdict = "Apply — a strong match on your criteria. Nothing screens you out.";
  }
  if (
    kind !== "skip" &&
    (hay.includes("2nd shift") || hay.includes("overnight") || hay.includes("sunday-thursday"))
  ) {
    notes.push("Check the shift first — the posting states a 2nd-shift or overnight schedule.");
  }
  return { verdict, kind, notes: notes.slice(0, 3) };
}

// --- Discovery feed: for fun, no limits — but not technically advanced -----
// Discovery is exploration, not a recommendation list. It is deliberately
// NOT filtered by the profile's criteria: no pay floor, no distance limit,
// no private-sector / no-government / no-manual-labor rules, and no role
// list. Dirty and hands-on jobs are only one small part of it — the point
// is breadth in any direction: unusual, surprising, government, manual,
// outdoor, niche, far away, or simply a workplace you would never think
// to search for. Main Search Jobs leads still follow the criteria exactly;
// only this feed has no limits. Leads flagged isDiscovery were found by
// the crawl specifically for this feed. Until a crawl brings some in, the
// feed surfaces the most unexpected picks from the current list and labels
// them honestly as current-list picks.
//
// One limit DOES apply (per user: "Most of the jobs in discovery are too
// technically advanced. It's supposed to be a fun and informative
// feature."): Discovery is for everyday, interesting work you can
// picture doing or learn something from browsing — not senior tech,
// engineering, software, data-science, or other specialist roles that
// need an advanced degree, years of specialised experience, programming
// languages, or advanced certifications. Those picks are kept OUT of
// this feed entirely (they can still appear in Search when they match
// the criteria there). The old fallback made this worse: it sorted the
// current list by lowest match first, which floats exactly the most
// specialised, worst-fit roles to the top.
const DISCOVERY_TECH_TITLE =
  /\b(software|data|machine learning|ml|ai|artificial intelligence|cloud|devops|network|systems?|security|cyber|database|full[- ]stack|back[- ]end|front[- ]end|electrical|mechanical|civil|structural|chemical|biomedical|aerospace)\b[^.]*\b(engineer|developer|programmer|architect|scientist|analyst|administrator|coordinator|specialist)\b|\b(engineer|developer|programmer|solutions? architect|data scientist|data analyst|systems administrator|network administrator|database administrator)\b/i;
const DISCOVERY_TECH_STACK =
  /\b(python|java|javascript|typescript|c\+\+|c#|kubernetes|terraform|docker|aws|azure|google cloud|gcp|sql server|oracle database|linux administration|splunk|siem)\b/i;
const DISCOVERY_ADVANCED_DEGREE_FIELD =
  /bachelor'?s|master'?s|\bph\.?d\b|doctorate/i;
const DISCOVERY_TECH_FIELD =
  /computer science|information (technology|systems)|software|engineering|data science|cyber|network/i;
function isTooTechnicalForDiscovery(lead: Lead): boolean {
  const titleCat = `${lead.title} ${lead.category}`;
  const reqText = lead.requirements.join(" ");
  const all = `${titleCat} ${lead.fitNote} ${reqText}`;
  // A degree requirement is a hard screen, not fun browsing — degree
  // picks stay in Search, never in Discovery.
  if (lead.bachelorRequired) return true;
  // Senior-level titles and high level numerals (Senior …, Executive
  // …, Admin Support Agent V) are advanced by definition.
  if (/\b(senior|sr\.|lead|principal|staff|chief|executive|director|head of)\b/i.test(lead.title)) return true;
  if (/\b(III|IV|V|VI)\b/.test(lead.title)) return true;
  // A 5+ year experience bar in the stated requirements (including
  // ranges ending at 5+, like 3-5+ or 4-7 years).
  if (/\b([5-9]|1\d)\+?\s*years?\b/i.test(reqText) || /\b\d+\s*[-–]\s*([5-9]|1\d)\+?\s*years?\b/i.test(reqText)) return true;
  // Advanced technical / specialist title (software engineer, data
  // scientist, cloud architect, senior network engineer, …).
  if (DISCOVERY_TECH_TITLE.test(titleCat)) return true;
  if (/\b(senior|lead|principal|staff|chief)\b/i.test(lead.title) && /\b(engineer|developer|analyst|scientist|architect|specialist|consultant|technician)\b/i.test(lead.title) && DISCOVERY_TECH_STACK.test(all)) return true;
  // A technical job that names its stack as the work itself.
  if (DISCOVERY_TECH_STACK.test(titleCat) && /\b(engineer|developer|programmer|analyst|architect|administrator|specialist)\b/i.test(titleCat)) return true;
  // Graduate degree required (master's / PhD / doctorate) — specialist
  // by definition, whatever the field.
  if (/\bmaster'?s\b|\bph\.?d\b|\bdoctorate\b/i.test(reqText) || /\bmaster'?s\b|\bph\.?d\b|\bdoctorate\b/i.test(lead.fitNote)) return true;
  // Degree in a technical field required.
  if (lead.bachelorRequired && DISCOVERY_ADVANCED_DEGREE_FIELD.test(reqText) && DISCOVERY_TECH_FIELD.test(reqText)) return true;
  if (lead.bachelorRequired && DISCOVERY_TECH_FIELD.test(titleCat)) return true;
  // 5+ years of specialised technical experience asked for.
  if (/\b([5-9]|1\d)\+?\s*years?\b/i.test(reqText) && DISCOVERY_TECH_FIELD.test(reqText)) return true;
  if (/\b([5-9]|1\d)\+?\s*years?\b/i.test(all) && DISCOVERY_TECH_STACK.test(all) && /\b(experience|engineer|developer|programming|software|cloud|network|security|data)\b/i.test(all)) return true;
  // Advanced technical certifications as a requirement.
  if (/\b(aws certified|ccna|ccnp|cissp|comptia security\+|pmp|professional engineer|\bpe license\b|cpa license)\b/i.test(reqText)) return true;
  return false;
}
// --- Discovery flavours & sorting --------------------------------------------
// The Discovery feed sorts by flavour: Wild mix (the default — flagged
// Discovery picks first, then the most interesting current-list picks),
// Best match, Newest, Crazy, Dirty, Fun, and Gig. Wild mix, Best match,
// and Newest reorder the whole pool and never hide anything. A FLAVOUR
// sort (Crazy / Dirty / Fun / Gig) is different: it shows ONLY the
// listings that actually carry that flavour tag, best flavour score
// first. It used to merely float matches to the top of the full list —
// so with zero genuinely dirty jobs in the pool, "Sort by Dirty"
// presented a screen of office jobs (State Farm customer relations,
// a stadium admin assistant, a data entry clerk) as if they were the
// dirty picks, which is exactly what the user called out ("Tell me
// how any of these are dirty. A single one of them."). When no
// listing carries the chosen flavour, the feed says so plainly
// instead of showing unrelated jobs under that label. (Technically
// advanced picks never enter the pool at all — see above.) The same
// flavour tags show on each item so the sort is legible.
const DISCOVERY_FLAVOUR_PATTERNS: Record<"fun" | "gig", RegExp> = {
  // Word boundaries on the collision-prone terms: unanchored, "event"
  // matched inside "prevent" and "sport" inside "transportation",
  // tagging plain logistics jobs Fun.
  fun: /\b(?:museum|library|theat\w*|cinema|film|studio|arena|stadium|event\w*|zoo|animal\w*|aquarium|park|garden\w*|brew\w*|bakery|cafe|coffee|restaurant|music\w*|arcade|game\w*|sport\w*|entertainment|tour\w*|festival|winery|distillery)\b/i,
  gig: /part-time|part time|temporary|seasonal|contract|gig|freelance|on-call|per diem|event days|weekends/i,
};
// Dirty means the job ITSELF is dirty work (per user: "dirty like
// construction, garbage, plumbing, maintenance") — the trades, waste,
// and grime. It is matched against the job's own title + category
// only, on word boundaries. The old pattern ran over the whole
// listing text with no boundaries, so it matched substrings inside
// other words ("farm" in State Farm, "ranch" in Branch, "roof" in
// Proof) and employer-industry mentions in the fit notes — which is
// how plain office jobs got tagged Dirty while no genuinely dirty
// job was in the list. An office job at a construction company is
// not a dirty job, and neither is office cleaning on its own.
const DISCOVERY_DIRTY_PATTERN =
  /\b(?:construction|demolition|excavat\w+|sanitation|sewer|septic|wastewater|waste|garbage|trash|landfill|refuse|plumb\w+|maintenance|roofing|roofer|concrete|asphalt|paving|hvac|mechanic|welding|welder|laborer|landscap\w+|groundskeep\w+|lawn care|tree service|pest control|chimney|pressure wash\w+|gutter|agricultur\w+|farm (?:hand|worker|laborer)|ranch (?:hand|worker))\b/i;
function discoveryIsDirty(lead: Lead): boolean {
  return DISCOVERY_DIRTY_PATTERN.test(`${lead.title} ${lead.category}`);
}
const DISCOVERY_CRAZY_PATTERN =
  /animal|zoo|aquarium|museum|casino|circus|haunted|mortuary|funeral|beekeeper|diving|tower|lighthouse|ferry|cruise|winery|brewery|distillery|arcade|escape room|tour guide|mascot|race track|bowling|skating|taste tester|food tester|product tester|mystery shopper|pet sitter|dog walker|house sitter|movie extra|santa claus/i;
type DiscoveryFlavour = "crazy" | "dirty" | "fun" | "gig";
const DISCOVERY_FLAVOUR_LABELS: Record<DiscoveryFlavour, string> = {
  crazy: "Crazy",
  dirty: "Dirty",
  fun: "Fun",
  gig: "Gig",
};
function discoveryHay(lead: Lead): string {
  return `${lead.title} ${lead.company} ${lead.category} ${lead.fitNote} ${lead.payText}`;
}
// Restaurant gate (ported from the test copy, 2026-11-20): restaurant
// work NEVER gets the Fun tag. The gate checks category, title,
// company, AND the listing's notes together, so a restaurant lead
// filed under a non-restaurant category (a "Team Member" title at a
// diner company) is still gated — checking the category alone let
// exactly that trap through.
const DISCOVERY_RESTAURANT_PATTERN =
  /restaurant|food service|food prep|kitchen|cook|server|bartend|diner|grill|pizza|burger|waffle|cafe|café|barista|dishwash|busser/i;
function discoveryIsRestaurant(lead: Lead): boolean {
  return DISCOVERY_RESTAURANT_PATTERN.test(
    `${lead.category} ${lead.title} ${lead.company} ${lead.fitNote}`,
  );
}
function discoveryFlavours(lead: Lead): DiscoveryFlavour[] {
  const hay = discoveryHay(lead);
  const out: DiscoveryFlavour[] = [];
  // Crazy comes only from genuinely unusual work in the listing's own
  // text — a very low match score no longer tags a pick Crazy, because
  // that was labelling the most technical, worst-fit roles as the fun
  // ones.
  if (DISCOVERY_CRAZY_PATTERN.test(hay)) out.push("crazy");
  if (discoveryIsDirty(lead)) out.push("dirty");
  if (!discoveryIsRestaurant(lead) && DISCOVERY_FLAVOUR_PATTERNS.fun.test(hay)) out.push("fun");
  if (DISCOVERY_FLAVOUR_PATTERNS.gig.test(hay)) out.push("gig");
  return out;
}
function discoveryFlavourScore(lead: Lead, flavour: DiscoveryFlavour, profile: Profile): number {
  const hay = discoveryHay(lead);
  if (flavour === "crazy") {
    let score = 0;
    if (DISCOVERY_CRAZY_PATTERN.test(hay)) score += 4;
    if (lead.distanceMi > profile.maxDistanceMi) score += 2;
    if (lead.isDiscovery) score += 1;
    return score;
  }
  if (flavour === "dirty") {
    // Dirty is judged on the job itself (title + category), not on
    // words that happen to appear anywhere in the listing text.
    let score = 0;
    if (discoveryIsDirty(lead)) score += 4;
    if (lead.isDiscovery) score += 1;
    return score;
  }
  if (flavour === "fun" && discoveryIsRestaurant(lead)) {
    // Restaurant gate: a restaurant lead scores zero for Fun, so the
    // Fun sort can never float one up as a fun pick either.
    return 0;
  }
  const matches = hay.match(new RegExp(DISCOVERY_FLAVOUR_PATTERNS[flavour], "gi"));
  return (matches ? matches.length : 0) * 2 + (lead.isDiscovery ? 1 : 0);
}
function sortDiscovery(leads: Lead[], sortKey: string, profile: Profile): Lead[] {
  const arr = [...leads];
  const byMatch = (a: Lead, b: Lead) => b.matchScore - a.matchScore || a.distanceMi - b.distanceMi;
  switch (sortKey) {
    case "match":
      return arr.sort(byMatch);
    case "newest":
      return arr.sort((a, b) => b.foundDate.localeCompare(a.foundDate) || b.id - a.id);
    case "crazy":
    case "dirty":
    case "fun":
    case "gig": {
      const flavour = sortKey as DiscoveryFlavour;
      return arr.sort(
        (a, b) =>
          discoveryFlavourScore(b, flavour, profile) - discoveryFlavourScore(a, flavour, profile) ||
          byMatch(a, b),
      );
    }
    default:
      return arr;
  }
}


// --- Theme control (System / Light / Dark) -----------------------------------
function ThemeControl({
  theme,
  onTheme,
  id,
}: {
  theme: string;
  onTheme: (t: string) => void;
  id: string;
}) {
  const opts = [
    { v: "system", label: "System" },
    { v: "light", label: "Light" },
    { v: "dark", label: "Dark" },
  ] as const;
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Color scheme">
      {opts.map((o) => (
        <button
          key={o.v}
          type="button"
          id={`${id}-${o.v}`}
          aria-pressed={theme === o.v}
          aria-label={`Color scheme: ${o.label}${o.v === "system" ? " (follow device)" : ""}`}
          onClick={() => onTheme(o.v)}
          className={
            theme === o.v
              ? "rounded-md bg-[var(--btn)] px-3 py-2 text-sm font-bold text-[var(--btn-fg)]"
              : btnSecondary
          }
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function sortLeads(leads: Lead[], sort: string): Lead[] {
  const arr = [...leads];
  const byMatch = (a: Lead, b: Lead) =>
    b.matchScore - a.matchScore || (b.hourlyLow ?? -1) - (a.hourlyLow ?? -1) || a.distanceMi - b.distanceMi;
  const byMatchWorst = (a: Lead, b: Lead) =>
    a.matchScore - b.matchScore || (a.hourlyLow ?? Infinity) - (b.hourlyLow ?? Infinity) || a.distanceMi - b.distanceMi;
  switch (sort) {
    case "newest":
    case "posted-newest":
      // Date found — newest first (launch-audit M14: the sort keys on
      // foundDate, the date the crawl found the listing — the label
      // now says so instead of claiming it is the posting date). Uses foundDate, the date the listing
      // was posted/found in this list (the closest posted date on record).
      return arr.sort((a, b) => b.foundDate.localeCompare(a.foundDate) || b.id - a.id);
    case "oldest":
    case "posted-oldest":
      return arr.sort((a, b) => a.foundDate.localeCompare(b.foundDate) || a.id - b.id);
    case "match-worst":
    case "worst":
      return arr.sort(byMatchWorst);
    case "dist":
    case "nearest":
      return arr.sort((a, b) => a.distanceMi - b.distanceMi || byMatch(a, b));
    case "dist-far":
    case "furthest":
      return arr.sort((a, b) => b.distanceMi - a.distanceMi || byMatch(a, b));
    case "paydesc":
      return arr.sort(
        (a, b) => (b.hourlyLow ?? -Infinity) - (a.hourlyLow ?? -Infinity) || byMatch(a, b),
      );
    case "payasc":
      return arr.sort(
        (a, b) => (a.hourlyLow ?? Infinity) - (b.hourlyLow ?? Infinity) || byMatch(a, b),
      );
    case "rev":
      return arr.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || byMatch(a, b));
    case "title":
      return arr.sort((a, b) => a.title.localeCompare(b.title));
    default:
      return arr.sort(byMatch);
  }
}

const btnPrimary =
  "jt-btn-gradient rounded-full px-5 py-2.5 text-sm font-extrabold tracking-tight transition-all hover:scale-[1.02] active:scale-[0.99] disabled:opacity-50 disabled:hover:scale-100";
const btnSecondary =
  "rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 text-sm font-bold transition-colors hover:border-[var(--accent-strong)] hover:bg-[var(--surface2)]";
const inputCls =
  "w-full rounded-2xl border-2 border-[var(--border)] bg-[var(--input-bg)] px-4 py-2.5 text-sm transition-colors placeholder:text-[var(--dim)] focus:border-[var(--accent-strong)]";
const selectCls =
  "w-full rounded-2xl border-2 border-[var(--border)] bg-[var(--input-bg)] px-4 py-2.5 text-sm transition-colors";
const labelCls = "block text-[11px] font-extrabold uppercase tracking-[0.08em] text-[var(--dim)] mb-1.5";
// One-box section system (per user): every section is ALL IN ONE BOX —
// headline and body together inside a single outlined box. Bold pass:
// 20px radius, 2px blue border, soft colored shadow.
const boxCls =
  "rounded-[var(--radius)] border-2 border-[var(--border)] bg-[var(--surface)] p-5 shadow-[0_10px_32px_rgba(29,64,102,0.25)]";

const MOVING_DISTANCE_MI = 50;
const isMovingDistance = (distanceMi: number) => distanceMi > MOVING_DISTANCE_MI;
// Section headlines (per user): the same treatment for EVERY title like
// Summary — attention-grabbing display font (.section-headline in
// theme.css), sitting at the top left of its box, shifted slightly to
// the right (ml-2), and close to the body below it (tight leading; the
// body follows with a small mt-1 / mt-1.5 gap, never a wide one).
const sectionTitleCls = "section-headline ml-1 text-[28px] leading-[1.05] tracking-tight";
const sectionTitleSmCls = "section-headline ml-1 text-lg leading-tight";
// Outline system (per user): normal entries get the plain outline;
// critical details get the highlight outline. Bold pass: both are
// rounder and the critical outline is a thick sky-blue frame on a
// pale blue wash so it cannot be missed.
const outlineCls = "rounded-[var(--radius)] border-2 border-[var(--border)] bg-[var(--surface2)] p-4";
const critCls = "rounded-[var(--radius)] border-[3px] border-[var(--hl-bd)] bg-[var(--hl-bg)] p-4 shadow-[0_8px_24px_rgba(74,138,181,0.22)]";

// ---------- Sankey funnel ---------------------------------------------------
// Rebuilt for the combined build (2026-11-19): Source (Direct /
// Recruiter) flows straight to stage — no redundant Total middle
// bar. Styled after the owner's reference diagram: smooth curved
// flows with a gradient that blends the source node's colour into
// the stage node's colour, a percentage label on every flow,
// distinct colours per node, and labels that never overlap
// (nodes stack with gaps and the height grows with the number of
// stages). Tap a flow or a node to inspect its jobs; tap a job to
// jump to it in Search.
// Size fix (2026-12-08, per owner: the diagram was "very small"):
// the inline render is now full content width and roughly twice
// as tall as the old 240-unit flow area, with 16px node labels,
// and a "View larger" control opens the same diagram full-screen
// at a still larger size (see renderDiagram inside Sankey).

interface SankeyProps {
  leads: Lead[];
  onOpenLead?: (lead: Lead) => void;
}

const SANKEY_SOURCE_COLORS: Record<string, string> = {
  Direct: "#2f6bd6",
  Recruiter: "#a98a68",
};
const SANKEY_STAGE_COLORS: Record<string, string> = {
  Applied: "#3a7bd5",
  "First Interview": "#5b8dc9",
  "Second Interview": "#6fa3b8",
  "Third Interview": "#7ba8a0",
  Offer: "#2e9e5b",
  Accepted: "#1f7a44",
  Rejected: "#c0453e",
  "No Reply": "#8a8f98",
  Declined: "#b07d2b",
  Withdrew: "#5f7a8a",
};

function Sankey({ leads, onOpenLead }: SankeyProps) {
  const applied = leads.filter((l) => l.applied);
  const total = applied.length;
  const [inspect, setInspect] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [hoverKey, setHoverKey] = useState<string | null>(null);

  // Escape closes the full-screen view (the Close button and the
  // backdrop do too).
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  if (total === 0) {
    return (
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface2)] p-5 text-center">
        <p className="font-semibold">You haven&apos;t listed any applications yet.</p>
        <p className="mt-2 text-[var(--dim)]">
          In Search, tick <strong className="text-[var(--text)]">Applied</strong> on a job — the funnel fills in.
        </p>
      </div>
    );
  }

  const sources = ["Direct", "Recruiter"]
    .map((s) => ({
      label: s,
      value: applied.filter((l) => l.source === s).length,
      color: SANKEY_SOURCE_COLORS[s] ?? "#666",
    }))
    .filter((s) => s.value > 0);
  const stageOrder = [
    "Applied",
    "First Interview",
    "Second Interview",
    "Third Interview",
    "Offer",
    "Accepted",
    "Rejected",
    "No Reply",
    "Declined",
    "Withdrew",
  ];
  const stagesPresent = stageOrder
    .map((s) => ({
      label: s,
      value: applied.filter((l) => (l.stage || "Applied") === s).length,
      color: SANKEY_STAGE_COLORS[s] ?? "#666",
    }))
    .filter((s) => s.value > 0);

  // Flows: one per (source, stage) pair that exists.
  interface FlowDef {
    key: string;
    source: string;
    stage: string;
    value: number;
    sourceColor: string;
    stageColor: string;
    jobs: Lead[];
  }
  const flows: FlowDef[] = [];
  for (const s of sources) {
    for (const g of stagesPresent) {
      const jobs = applied.filter(
        (l) => l.source === s.label && (l.stage || "Applied") === g.label,
      );
      if (jobs.length > 0) {
        flows.push({
          key: `${s.label}->${g.label}`,
          source: s.label,
          stage: g.label,
          value: jobs.length,
          sourceColor: s.color,
          stageColor: g.color,
          jobs,
        });
      }
    }
  }

  const inspectJobs: Lead[] | null = inspect
    ? (flows.find((x) => x.key === inspect)?.jobs ??
      applied.filter(
        (l) =>
          l.source === inspect || (l.stage || "Applied") === inspect,
      ))
    : null;
  const toggleInspect = (key: string) =>
    setInspect((cur) => (cur === key ? null : key));

  // One diagram renderer, two sizes (Sankey size fix, 2026-12-08,
  // per owner: "the way it's currently set up is very small"). The
  // old render capped the whole flow area at 240 units tall with
  // 12px labels inside a 720-wide viewBox, so on a phone it shrank
  // to a thumbnail. The inline render now gives the flows 460
  // units of height, a wider 1020-unit canvas, and 16px node
  // labels; the full-screen render goes further
  // (700 units tall, 1240 wide, 20px labels) so flow widths and
  // stage names read comfortably. Gradient ids carry a size suffix
  // because the inline and full-screen copies can be in the DOM at
  // the same time.
  const renderDiagram = (large: boolean) => {
    const W = large ? 1240 : 1020;
    const PAD_TOP = large ? 28 : 20;
    const GAP = large ? 22 : 16;
    const scaleTotal = large ? 700 : 460;
    const scale = scaleTotal / total;
    const minNodeH = large ? 26 : 20;
    const nodeH = (v: number) => Math.max(minNodeH, v * scale);
    const srcStackH =
      sources.reduce((acc, s) => acc + nodeH(s.value), 0) + GAP * Math.max(0, sources.length - 1);
    const stgStackH =
      stagesPresent.reduce((acc, s) => acc + nodeH(s.value), 0) +
      GAP * Math.max(0, stagesPresent.length - 1);
    const H = PAD_TOP * 2 + Math.max(srcStackH, stgStackH);
    // Shift-left + widen (per owner): the left margin is only as
    // wide as the source labels need ("Recruiter" plus its count),
    // so the diagram starts near the left edge instead of leaving
    // an empty band; the right margin is sized to the longest
    // stage label ("Second Interview") so stage labels stay fully
    // on screen at the wider canvas width.
    const marginLeft = large ? 128 : 104;
    const marginRight = large ? 208 : 172;
    const srcX = marginLeft;
    const srcW = large ? 38 : 30;
    const stgX = W - marginRight - srcW;
    const labelSrcX = srcX - 12;
    const labelStgX = stgX + srcW + 12;
    const nameFs = large ? 20 : 16;
    const countFs = large ? 16 : 13;
    const pctFs = large ? 15 : 13;
    const gradSuffix = large ? "lg" : "sm";

    const layoutNodes = (
      items: { label: string; value: number }[],
      x: number,
    ): Map<string, { x: number; y: number; h: number; cy: number }> => {
      const stackH =
        items.reduce((acc, s) => acc + nodeH(s.value), 0) + GAP * Math.max(0, items.length - 1);
      let y = PAD_TOP + (H - PAD_TOP * 2 - stackH) / 2;
      const map = new Map<string, { x: number; y: number; h: number; cy: number }>();
      for (const it of items) {
        const h = nodeH(it.value);
        map.set(it.label, { x, y, h, cy: y + h / 2 });
        y += h + GAP;
      }
      return map;
    };
    const srcNodes = layoutNodes(sources, srcX);
    const stgNodes = layoutNodes(stagesPresent, stgX);

    // Running offsets inside each node so stacked flows tile exactly.
    const srcOff = new Map<string, number>();
    const stgOff = new Map<string, number>();
    const flowGeom = flows.map((f) => {
      const sn = srcNodes.get(f.source);
      const gn = stgNodes.get(f.stage);
      const h = Math.max(3, f.value * scale);
      const sOff = srcOff.get(f.source) ?? 0;
      const gOff = stgOff.get(f.stage) ?? 0;
      srcOff.set(f.source, sOff + h);
      stgOff.set(f.stage, gOff + h);
      const y1 = (sn?.y ?? 0) + sOff + h / 2;
      const y2 = (gn?.y ?? 0) + gOff + h / 2;
      const x1 = srcX + srcW;
      const x2 = stgX;
      const mx = (x1 + x2) / 2;
      const d =
        `M ${x1} ${y1 - h / 2} C ${mx} ${y1 - h / 2}, ${mx} ${y2 - h / 2}, ${x2} ${y2 - h / 2} ` +
        `L ${x2} ${y2 + h / 2} C ${mx} ${y2 + h / 2}, ${mx} ${y1 + h / 2}, ${x1} ${y1 + h / 2} Z`;
      return { f, d, midY: (y1 + y2) / 2, midX: mx, h };
    });

    return (
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`Application funnel: ${total} applications by source and stage`}
      >
        <defs>
          {flows.map((f) => (
            <linearGradient key={`grad-${f.key}`} id={`sankey-grad-${gradSuffix}-${f.source}-${f.stage}`.replace(/[^a-zA-Z0-9-]/g, "-")} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor={f.sourceColor} />
              <stop offset="100%" stopColor={f.stageColor} />
            </linearGradient>
          ))}
        </defs>
        {flowGeom.map(({ f, d, midY, midX, h }) => {
          const pct = Math.round((f.value / total) * 100);
          const gradId = `sankey-grad-${gradSuffix}-${f.source}-${f.stage}`.replace(/[^a-zA-Z0-9-]/g, "-");
          const active = inspect === f.key || hoverKey === f.key;
          return (
            <g key={f.key}>
              <title>{`${f.source} to ${f.stage}: ${f.value} job${f.value === 1 ? "" : "s"} (${pct}%)`}</title>
              <path
                d={d}
                fill={`url(#${gradId})`}
                opacity={active ? 0.9 : 0.55}
                onClick={() => toggleInspect(f.key)}
                onMouseEnter={() => setHoverKey(f.key)}
                onMouseLeave={() => setHoverKey(null)}
                style={{ cursor: "pointer" }}
                aria-label={`${f.source} to ${f.stage}: ${f.value} jobs (${pct}%)`}
              />
              {h >= (large ? 15 : 13) && (
                <text
                  x={midX}
                  y={midY + pctFs / 3}
                  textAnchor="middle"
                  fontSize={pctFs}
                  fontWeight={700}
                  fill="var(--text)"
                  style={{ pointerEvents: "none" }}
                >
                  {f.value} · {pct}%
                </text>
              )}
            </g>
          );
        })}
        {sources.map((s) => {
          const n = srcNodes.get(s.label);
          if (!n) return null;
          return (
            <g
              key={`src-${s.label}`}
              onClick={() => toggleInspect(s.label)}
              onMouseEnter={() => setHoverKey(s.label)}
              onMouseLeave={() => setHoverKey(null)}
              style={{ cursor: "pointer" }}
            >
              <title>{`${s.label}: ${s.value} job${s.value === 1 ? "" : "s"}`}</title>
              <rect x={n.x} y={n.y} width={srcW} height={n.h} rx={4} fill={s.color} opacity={hoverKey === s.label || inspect === s.label ? 1 : 0.88} />
              <text x={labelSrcX} y={n.cy - 3} textAnchor="end" fontSize={nameFs} fontWeight={700} fill="var(--text)">
                {s.label}
              </text>
              <text x={labelSrcX} y={n.cy + nameFs + 2} textAnchor="end" fontSize={countFs} fill="var(--dim)">
                {s.value} · {Math.round((s.value / total) * 100)}%
              </text>
            </g>
          );
        })}
        {stagesPresent.map((s) => {
          const n = stgNodes.get(s.label);
          if (!n) return null;
          return (
            <g
              key={`stg-${s.label}`}
              onClick={() => toggleInspect(s.label)}
              onMouseEnter={() => setHoverKey(s.label)}
              onMouseLeave={() => setHoverKey(null)}
              style={{ cursor: "pointer" }}
            >
              <title>{`${s.label}: ${s.value} job${s.value === 1 ? "" : "s"}`}</title>
              <rect x={n.x} y={n.y} width={srcW} height={n.h} rx={4} fill={s.color} opacity={hoverKey === s.label || inspect === s.label ? 1 : 0.88} />
              <text x={labelStgX} y={n.cy - 3} textAnchor="start" fontSize={nameFs} fontWeight={700} fill="var(--text)">
                {s.label}
              </text>
              <text x={labelStgX} y={n.cy + nameFs + 2} textAnchor="start" fontSize={countFs} fill="var(--dim)">
                {s.value} · {Math.round((s.value / total) * 100)}%
              </text>
            </g>
          );
        })}
      </svg>
    );
  };

  const summary = (
    <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]" role="status">
      {total} application{total === 1 ? "" : "s"}. Tap a flow or a name to see its jobs.
    </p>
  );

  const inspectPanel = inspect && inspectJobs ? (
    <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface2)] p-3">
      <p className="text-sm font-bold">
        {inspect.replace("->", " → ")} — {inspectJobs.length} job
        {inspectJobs.length === 1 ? "" : "s"}
      </p>
      <ul className="mt-2 space-y-1.5">
        {inspectJobs.map((l) => (
          <li key={l.id}>
            <button
              type="button"
              onClick={() => onOpenLead?.(l)}
              aria-label={`Open ${l.title} at ${l.company}`}
              className="text-left text-sm font-semibold text-[var(--accent)] hover:underline"
            >
              {l.title} · {l.company}
            </button>
            <span className="text-sm text-[var(--dim)]"> — {l.stage || "Applied"}</span>
          </li>
        ))}
      </ul>
    </div>
  ) : null;

  return (
    <div>
      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={() => setExpanded(true)}
          aria-label="Expand the Sankey diagram to full screen"
          className={btnSecondary}
        >
          View larger
        </button>
      </div>
      {/* Inline: full content width, much taller than the old
          thumbnail. The diagram fills the available width exactly
          (no minimum width, no sideways scroll), shifted left so
          no empty band sits on the left. */}
      <div className="mt-1 pb-1">
        <div className="w-full">{renderDiagram(false)}</div>
      </div>
      {summary}
      {inspectPanel}
      {expanded && (
        <>
          <button
            type="button"
            aria-label="Close the full-screen Sankey diagram"
            onClick={() => setExpanded(false)}
            className="fixed inset-0 z-[60] cursor-default bg-black/60"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Application funnel, full screen"
            className="fixed inset-0 z-[70] flex flex-col bg-[var(--bg)] text-[var(--text)] sm:inset-3 sm:rounded-[var(--radius)] sm:border-2 sm:border-[var(--border)] sm:shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <p className="section-headline text-xl leading-tight">Application funnel</p>
                <p className="text-sm text-[var(--dim)]">
                  {total} application{total === 1 ? "" : "s"} by source and stage. Tap a flow or a name to see its jobs.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                aria-label="Close the full-screen Sankey diagram"
                className={`${btnSecondary} shrink-0`}
              >
                Close ✕
              </button>
            </div>
            <div className="flex-1 overflow-auto p-4 pb-safe sm:p-5">
              <div className="w-full">{renderDiagram(true)}</div>
              {summary}
              {inspectPanel}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
// ---------- Hunt overview + progress (DesignTaste restyle) -----------------
// Plausible's lesson from the moodboard: ONE overview strip whose
// hierarchy speaks — four numbers, no widget sprawl. Pattrn's
// lesson: progress is visible — every bar carries its percentage
// and its "X of Y" in plain text. Every number here is computed
// from the profile's real stored leads (criteria matches only,
// never Discovery picks); nothing is estimated or padded.

function ProgressBar({
  label,
  pct,
  detail,
  onHero = false,
}: {
  label: string;
  pct: number;
  detail: string;
  onHero?: boolean;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  return (
    <div className={onHero ? "rounded-2xl bg-white/10 p-3.5 backdrop-blur-[2px]" : ""}>
      <div className="flex items-baseline justify-between gap-3">
        <p className={`text-sm font-extrabold ${onHero ? "text-white" : ""}`}>{label}</p>
        <p className={`tnum font-heading text-2xl font-black leading-none ${onHero ? "text-white" : "jt-gradient-text"}`}>
          {clamped}%
        </p>
      </div>
      <div
        className={`jt-progress mt-2 ${onHero ? "jt-progress-on-hero" : ""}`}
        role="progressbar"
        aria-label={label}
        aria-valuenow={clamped}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div style={{ width: `${clamped}%` }} />
      </div>
      <p className={`mt-1.5 text-xs leading-snug ${onHero ? "text-white/80" : "text-[var(--dim)]"}`}>{detail}</p>
    </div>
  );
}

function HuntOverview({ leads, profile }: { leads: Lead[]; profile: Profile }) {
  const total = leads.length;
  const newCount = leads.filter((l) => l.isNew).length;
  const appliedLeads = leads.filter((l) => l.applied);
  const applied = appliedLeads.length;
  const saved = leads.filter((l) => l.saved && !l.applied).length;
  const actioned = applied + saved;
  const moving = appliedLeads.filter((l) =>
    ["First Interview", "Second Interview", "Third Interview", "Offer", "Accepted"].includes(
      l.stage,
    ),
  ).length;
  const strongPay = leads.filter((l) => payTier(l, profile) === "strong").length;
  // Fit counts (per owner, 2026-12-08): the glance counts EVERY
  // listing, and says plainly how many fit the settings and how
  // many sit outside them — outside-settings listings are counted
  // and visible (Search's All view), never silently dropped.
  const fitCount = leads.filter((l) => passesProfileCriteria(l, profile)).length;
  const outsideCount = total - fitCount;
  const workedPct = total > 0 ? (actioned / total) * 100 : 0;
  const movingPct = applied > 0 ? (moving / applied) * 100 : 0;
  const strongPct = total > 0 ? (strongPay / total) * 100 : 0;
  const stats: { label: string; value: number; hint: string }[] = [
    { label: "Listings in your hunt", value: total, hint: `${fitCount} fit your settings · ${outsideCount} outside them, still shown in Search` },
    { label: "New", value: newCount, hint: "flagged since the last look" },
    { label: "Applied", value: applied, hint: applied === 1 ? "application out" : "applications out" },
    { label: "In conversation", value: moving, hint: "interview, offer, or accepted" },
  ];
  return (
    <section aria-label="Hunt overview">
      {/* Hero: the whole overview is one full-gradient panel —
          deep navy → steel blue → sky → pale aqua (calming blue
          pass, 2026-12-08) — with glass stat tiles and white
          progress bars. It is the first thing on Home. */}
      <div
        className="overflow-hidden rounded-[28px] p-5 text-white shadow-[0_18px_44px_rgba(47,99,155,0.35)] sm:p-6"
        style={{ backgroundImage: "var(--hero-gradient)" }}
      >
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[11px] font-black uppercase tracking-[0.22em] text-white/75">Your hunt</p>
            <h2 className="section-headline mt-1 text-[32px] leading-[0.95] text-white sm:text-4xl">
              At a glance
            </h2>
          </div>
          <div className="rounded-full bg-white px-4 py-2 text-center shadow-lg">
            <span className="tnum font-heading text-xl font-black leading-none text-[#1d4066]">
              {Math.round(workedPct)}%
            </span>{" "}
            <span className="text-xs font-extrabold text-[#1d4066]">of the list worked</span>
          </div>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {stats.map((s) => (
            <div
              key={s.label}
              className="rounded-2xl bg-white/10 p-3.5 ring-1 ring-white/25 backdrop-blur-[2px]"
            >
              <p className="tnum font-heading text-[42px] leading-none font-black text-white">{s.value}</p>
              <p className="mt-2 text-sm font-extrabold text-white">{s.label}</p>
              <p className="mt-0.5 text-xs leading-snug text-white/80">{s.hint}</p>
            </div>
          ))}
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <ProgressBar
            onHero
            label="Pipeline worked"
            pct={workedPct}
            detail={`${actioned} of ${total} listings applied to or saved`}
          />
          <ProgressBar
            onHero
            label="Applications moving"
            pct={movingPct}
            detail={
              applied > 0
                ? `${moving} of ${applied} applications past the first step`
                : "Nothing applied yet — this fills in as you apply"
            }
          />
          <ProgressBar
            onHero
            label="Strong pay share"
            pct={strongPct}
            detail={`${strongPay} of ${total} listings pay $${profile.strongPayHourly}/hr or more`}
          />
        </div>
      </div>
    </section>
  );
}

// ---------- Command palette (DesignTaste restyle: Raycast) ------------------
// Raycast's transferable lesson from the moodboard: keyboard-first
// triage. Ctrl/⌘+K opens this palette from anywhere; typing filters
// sections, actions, and the profile's own listings; ↑/↓ move, Enter
// opens, Esc closes. It only ever routes to things the app already
// does — no new data, no new actions.

interface PaletteItem {
  key: string;
  label: string;
  hint: string;
  run: () => void;
}

function CommandPalette({
  leads,
  onClose,
  onGoTab,
  onOpenLead,
  onReload,
  reloading,
}: {
  leads: Lead[];
  onClose: () => void;
  onGoTab: (id: TabId) => void;
  onOpenLead: (lead: Lead) => void;
  onReload: () => void;
  reloading: boolean;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const matches = (text: string) => !q || text.toLowerCase().includes(q);
    const out: PaletteItem[] = [];
    for (const t of TABS) {
      if (matches(`go to ${t.label}`)) {
        out.push({
          key: `tab-${t.id}`,
          label: t.label,
          hint: "Section",
          run: () => onGoTab(t.id),
        });
      }
    }
    if (matches("reload hunt refresh find new jobs")) {
      out.push({
        key: "action-reload",
        label: reloading ? "Hunt already running…" : "Reload — hunt for new jobs",
        hint: "Action",
        run: () => {
          if (!reloading) onReload();
        },
      });
    }
    const leadMatches = leads
      .filter((l) => matches(`${l.title} ${l.company} ${l.location}`))
      .slice(0, 6);
    for (const l of leadMatches) {
      out.push({
        key: `lead-${l.id}`,
        label: `${l.title} · ${l.company}`,
        hint: `Job · match ${displayScore(l)}`,
        run: () => onOpenLead(l),
      });
    }
    return out;
  }, [query, leads, onGoTab, onOpenLead, onReload, reloading]);
  useEffect(() => {
    setActive(0);
  }, [query]);
  const choose = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, Math.max(0, items.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(items[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };
  return (
    <>
      <button
        type="button"
        aria-label="Close command palette"
        onClick={onClose}
        className="fixed inset-0 z-50 cursor-default bg-black/50"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="fixed inset-x-3 top-[10vh] z-50 mx-auto w-full max-w-xl overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl sm:inset-x-0"
      >
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-4 py-3">
          <label htmlFor="palette-input" className="sr-only">
            Search sections, actions, and jobs
          </label>
          <input
            ref={inputRef}
            id="palette-input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Jump to a section, an action, or a job…"
            className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-[var(--dim)]"
          />
          <span className="kbd" aria-hidden="true">esc</span>
        </div>
        {items.length === 0 ? (
          <p className="px-4 py-5 text-sm text-[var(--dim)]" role="status">
            Nothing matches “{query}”.
          </p>
        ) : (
          <ul role="listbox" aria-label="Commands" className="max-h-[50vh] overflow-y-auto py-1.5">
            {items.map((item, i) => (
              <li key={item.key}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  onClick={() => choose(item)}
                  onMouseEnter={() => setActive(i)}
                  className={`flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm ${
                    i === active ? "bg-[var(--surface2)]" : ""
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate font-semibold">{item.label}</span>
                  <span className="shrink-0 text-xs text-[var(--dim)]">{item.hint}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-3 border-t border-[var(--border)] px-4 py-2 text-xs text-[var(--dim)]">
          <span className="flex items-center gap-1"><span className="kbd" aria-hidden="true">↑↓</span> move</span>
          <span className="flex items-center gap-1"><span className="kbd" aria-hidden="true">↵</span> open</span>
          <span className="flex items-center gap-1"><span className="kbd" aria-hidden="true">esc</span> close</span>
        </div>
      </div>
    </>
  );
}

// ---------- Search bar (Indeed-style: What / Where / Find jobs) -------------

interface SearchBarProps {
  q: string;
  qLoc: string;
  onQ: (v: string) => void;
  onQLoc: (v: string) => void;
  onSubmit: () => void;
  idPrefix: string;
}

function SearchBar({ q, qLoc, onQ, onQLoc, onSubmit, idPrefix }: SearchBarProps) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <form
      onSubmit={submit}
      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3"
      aria-label="Job search"
    >
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="flex-1">
          <label className="sr-only" htmlFor={`${idPrefix}-what`}>
            Job title, keywords, or company
          </label>
          <input
            id={`${idPrefix}-what`}
            type="search"
            value={q}
            onChange={(e) => onQ(e.target.value)}
            placeholder="Job title, keywords, or company"
            className="w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2.5"
          />
        </div>
        <div className="flex-1">
          <label className="sr-only" htmlFor={`${idPrefix}-where`}>
            Location
          </label>
          <input
            id={`${idPrefix}-where`}
            type="search"
            value={qLoc}
            onChange={(e) => onQLoc(e.target.value)}
            placeholder="City, state, or ZIP"
            className="w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2.5"
          />
        </div>
        <button type="submit" className={`${btnPrimary} px-6 py-2.5 text-base`}>
          Find jobs
        </button>
      </div>
    </form>
  );
}

// ---------- Requirements (under every listing) ------------------------------
// Every listing carries the requirements its posting states, as a
// list: on the card itself (compact) and in the full detail. The
// server fills the list from the posting (via the crawl) or from the
// stored posting notes; when neither stated any requirements, the
// block says so plainly instead of inventing a list.
// The list can run long, so it sits behind a spoiler (per user,
// 2026-11-19): collapsed to a single "Requirements" line until the
// reader taps to open it. The count rides on the summary line so the
// size of the list is visible without opening it.

function RequirementsList({ lead, compact = false }: { lead: Lead; compact?: boolean }) {
  const countLabel =
    lead.requirements.length > 0 ? ` (${lead.requirements.length})` : "";
  if (compact) {
    return (
      <details className="mt-3">
        <summary
          aria-label={`Requirements for ${lead.title}`}
          className="cursor-pointer py-1 text-sm font-semibold text-[var(--accent)]"
        >
          ▶ Requirements{countLabel}
        </summary>
        {lead.requirements.length > 0 ? (
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-relaxed text-[var(--dim)]">
            {lead.requirements.map((r, i) => (
              <li key={`${i}-${r.slice(0, 32)}`}>{r}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            No requirements were captured for this listing — open the posting to see what it asks
            for.
          </p>
        )}
      </details>
    );
  }
  return (
    <details className={`${outlineCls} mt-4`}>
      <summary
        aria-label={`Requirements for ${lead.title}`}
        className={`${sectionTitleSmCls} cursor-pointer py-1`}
      >
        ▾ Requirements{countLabel}
      </summary>
      {lead.requirements.length > 0 ? (
        <>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 leading-relaxed text-[var(--dim)]">
            {lead.requirements.map((r, i) => (
              <li key={`${i}-${r.slice(0, 32)}`}>{r}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-[var(--dim)]">
            Captured from the posting and its notes — check the posting for the full list.
          </p>
        </>
      ) : (
        <p className="mt-1 leading-relaxed text-[var(--dim)]">
          No requirements were captured for this listing — open the posting to see what it asks for.
        </p>
      )}
    </details>
  );
}

// A job detail opened inline under its card: when it mounts, scroll
// it into view so the tap's result is unmistakable. A detail that
// opens below the fold with nothing visibly changing reads as "the
// tap did nothing" — part of why opening jobs felt broken.
function InlineDetail({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);
  return (
    <div ref={ref} className="mt-3 scroll-mt-24">
      {children}
    </div>
  );
}

// ---------- Hide-with-feedback sheet (2026-12-08) ---------------------------
// Tapping Hide on any card or in the detail view opens this sheet
// BEFORE anything is hidden: quick reason chips (the exact labels
// the server stores verbatim), an optional note in the user's own
// words, a "Hide listing" submit, and a Skip that hides with no
// feedback at all — hiding never requires feedback. Cancel leaves
// the listing exactly where it was.
const HIDE_REASON_CHIPS = [
  "Pay too low",
  "Too far",
  "Manual labor or physical",
  "Wrong kind of work",
  "Not qualified",
  "Company not a fit",
  "Already saw it",
  "Other",
] as const;

function HideFeedbackSheet({
  lead,
  reasons,
  note,
  busy,
  error,
  onToggleReason,
  onNote,
  onSubmit,
  onSkip,
  onCancel,
}: {
  lead: Lead;
  reasons: string[];
  note: string;
  busy: boolean;
  error: string | null;
  onToggleReason: (reason: string) => void;
  onNote: (value: string) => void;
  onSubmit: () => void;
  onSkip: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={`Hide ${lead.title} — tell the assistant why`}>
      <button
        type="button"
        aria-label="Cancel hiding this listing"
        onClick={onCancel}
        className="absolute inset-0 cursor-default bg-black/50"
      />
      <div className="relative max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 pb-safe text-[var(--text)] shadow-2xl sm:rounded-[var(--radius)]">
        <h2 className="font-heading text-xl font-extrabold leading-snug">Hide this listing?</h2>
        <p className="mt-1 text-sm font-semibold text-[var(--dim)]">
          {lead.title} · {lead.company} · {lead.location}
        </p>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          It leaves Search, Home, Top picks, and Discovery right away — it is not deleted,
          and if you applied to it, it stays in My Jobs. You can unhide it any time from
          More → Hidden listings.
        </p>
        <p className="mt-4 text-sm font-bold" id="hide-reasons-label">
          Why are you not interested? <span className="font-semibold text-[var(--dim)]">(optional — tap any that fit)</span>
        </p>
        <div className="mt-2 flex flex-wrap gap-2" role="group" aria-labelledby="hide-reasons-label">
          {HIDE_REASON_CHIPS.map((r) => {
            const on = reasons.includes(r);
            return (
              <button
                key={r}
                type="button"
                aria-pressed={on}
                aria-label={`Reason: ${r}`}
                onClick={() => onToggleReason(r)}
                className={
                  on
                    ? "jt-btn-gradient rounded-full px-4 py-2 text-sm font-extrabold text-white"
                    : "rounded-full border-2 border-[var(--border)] px-4 py-2 text-sm font-bold hover:border-[var(--accent-strong)]"
                }
              >
                {r}
              </button>
            );
          })}
        </div>
        <label className="mt-4 block text-sm font-bold" htmlFor="hide-feedback-note">
          Anything else? (optional)
        </label>
        <textarea
          {...FIELDS.hideLeadWithFeedback.note}
          id="hide-feedback-note"
          value={note}
          onChange={(e) => onNote(e.target.value)}
          rows={3}
          className="mt-1.5 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] p-3 leading-relaxed"
          placeholder="In your own words — The assistant reads this before future hunts…"
        />
        {error && (
          <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">{error}</p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onSubmit}
            aria-label={`Hide listing: ${lead.title}`}
            className={`${btnPrimary} px-5 py-2.5`}
          >
            {busy ? "Hiding…" : "Hide listing"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onSkip}
            aria-label={`Skip feedback and hide listing: ${lead.title}`}
            className={btnSecondary}
          >
            Skip feedback and hide
          </button>
          <button type="button" disabled={busy} onClick={onCancel} className={btnSecondary}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- Job detail pane (everything else, revealed on open) -------------

interface LeadDetailProps {
  lead: Lead;
  profile: Profile;
  onTracker: (leadId: number, patch: Record<string, unknown>) => void;
  // Hide-with-feedback: tapping Hide opens the feedback sheet in
  // App (reason chips + optional note + Skip) instead of hiding
  // immediately. Falls back to a plain tracker hide when absent.
  onHideRequest?: (lead: Lead) => void;
  onBack?: () => void;
}

function AttentionItems({
  variant,
  acked = [],
  onAck,
}: {
  variant: "resume" | "hunt";
  acked?: string[];
  onAck?: (key: "fix" | "rule" | "stretches") => void;
}) {
  void variant;
  const items: { key: "fix" | "rule" | "stretches"; label: string; body: ReactNode }[] = [
    {
      key: "rule",
      label: "your criteria",
      body: (
        <>
          <strong className="text-[var(--text)]">Your criteria:</strong> jobs
          outside the pay, distance, and role settings you chose are flagged
          with the mismatch named — you decide whether one is worth an
          application.
        </>
      ),
    },
    {
      key: "stretches",
      label: "the stretches note",
      body: (
        <>
          <strong className="text-[var(--text)]">Stretches:</strong> a few roles sit
          outside your lane. Tap a job — its panel says if it is worth a try.
        </>
      ),
    },
  ];
  return (
    <>
      {items
        .filter((it) => !onAck || !acked.includes(it.key))
        .map((it) => (
          <li key={it.key}>
            {it.body}
            {onAck && (
              <button
                type="button"
                onClick={() => onAck(it.key)}
                aria-label={`I understand ${it.label} — dismiss it`}
                className="mt-1 block text-xs font-semibold text-[var(--accent)] hover:underline"
              >
                I understand
              </button>
            )}
          </li>
        ))}
    </>
  );
}

// Report this job: any signed-in user can flag a listing as expired,
// a broken link, or no longer posted. The report goes to the admin's
// User support dashboard (Admin panel); the admin can remove the job
// from there. One tap picks the kind, an optional note adds detail.
const REPORT_KINDS = [
  { kind: "expired", label: "Expired" },
  { kind: "broken_link", label: "Broken link" },
  { kind: "job_deleted", label: "No longer posted" },
] as const;

function ReportJob({ lead }: { lead: Lead }) {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<(typeof REPORT_KINDS)[number]["kind"] | null>(null);
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const mutation = useMutation({
    mutationFn: async () =>
      api.submitReport({ leadId: lead.id, kind: kind ?? "expired", note: note.trim() }),
    onSuccess: () => {
      setSent(true);
      queryClient.invalidateQueries({ queryKey: ["bootstrap"] });
    },
    onError: () => {},
  });
  if (sent) {
    return (
      <p className="mt-4 text-sm text-[var(--dim)]" role="status">
        Report sent to the admin. Thanks — they can remove this job from the support dashboard.
      </p>
    );
  }
  return (
    <div className="mt-4">
      <p className="text-sm font-semibold">Something wrong with this listing?</p>
      <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={`Report ${lead.title}`}>
        {REPORT_KINDS.map((k) => (
          <button
            key={k.kind}
            type="button"
            aria-pressed={kind === k.kind}
            aria-label={`Flag ${lead.title} as ${k.label.toLowerCase()}`}
            onClick={() => setKind(kind === k.kind ? null : k.kind)}
            className={
              kind === k.kind
                ? "rounded-md bg-[var(--btn)] px-3 py-2 text-sm font-bold text-[var(--btn-fg)]"
                : btnSecondary
            }
          >
            {k.label}
          </button>
        ))}
      </div>
      {kind && (
        <div className="mt-2.5">
          <label className="block text-sm font-bold" htmlFor={`report-note-${lead.id}`}>
            Anything to add? (optional)
          </label>
          <textarea
            {...FIELDS.submitReport.note}
            id={`report-note-${lead.id}`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            className="mt-1.5 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] p-3 leading-relaxed"
            placeholder="e.g. The apply link goes to a page that says this job is closed."
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate()}
              aria-label={`Send report for ${lead.title}`}
              className={btnPrimary}
            >
              {mutation.isPending ? "Sending…" : "Send report to admin"}
            </button>
            <button type="button" onClick={() => setKind(null)} className={btnSecondary}>
              Cancel
            </button>
          </div>
          {mutation.isError && (
            <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">
              The report could not be sent. Try again.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// Report a bug: the general counterpart to ReportJob, living in
// Settings → Help. Goes to the same admin User support dashboard.
function BugReportBox() {
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: async () => api.submitReport({ leadId: null, kind: "bug", note: note.trim() }),
    onSuccess: () => {
      setSent(true);
      setNote("");
    },
    onError: () => {},
  });
  return (
    <div className="mt-5">
      <h3 className={sectionTitleSmCls}>Report a bug</h3>
      {sent ? (
        <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]" role="status">
          Sent to the admin&apos;s support dashboard. Thanks for flagging it.
        </p>
      ) : (
        <>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
            Something broken — a button, a page, a link? Tell the admin here. To flag one
            specific job as expired or gone, open that job and use its report buttons instead.
          </p>
          <label className="mt-2 block text-sm font-bold" htmlFor="bug-report-note">
            What went wrong?
          </label>
          <textarea
            {...FIELDS.submitReport.note}
            id="bug-report-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            className="mt-1.5 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] p-3 leading-relaxed"
            placeholder="What you tapped, what you expected, what happened instead…"
          />
          {error && (
            <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">{error}</p>
          )}
          {mutation.isError && (
            <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">
              The report could not be sent. Try again.
            </p>
          )}
          <button
            type="button"
            disabled={mutation.isPending}
            onClick={() => {
              if (!note.trim()) {
                setError("Write a line about the bug first — what happened is what helps.");
                return;
              }
              setError(null);
              mutation.mutate();
            }}
            aria-label="Send bug report to the admin"
            className={`${btnPrimary} mt-2`}
          >
            {mutation.isPending ? "Sending…" : "Send bug report"}
          </button>
        </>
      )}
    </div>
  );
}

function LeadDetail({ lead: baseLead, profile, onTracker, onHideRequest, onBack }: LeadDetailProps) {
  const detailQuery = useQuery({
    queryKey: ["lead-detail", baseLead.id],
    queryFn: () => api.getLeadDetail({ profileId: profile.id, leadId: baseLead.id }),
  });
  const lead = detailQuery.data
    ? {
        ...baseLead,
        resumeRisk: detailQuery.data.resumeRisk,
        scoreBreakdown: detailQuery.data.scoreBreakdown,
        dataCompleteness: detailQuery.data.dataCompleteness,
        dataMissing: detailQuery.data.dataMissing,
      }
    : baseLead;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(lead.notes);
  const tier = payTier(lead, profile);
  const tierClass =
    tier === "strong"
      ? "bg-[var(--green-bg)] text-[var(--green-tx)] border border-[var(--green-bd)]"
      : tier === "meets"
        ? "bg-[var(--blue-bg)] text-[var(--blue-tx)] border border-[var(--blue-bd)]"
        : tier === "below"
          ? "bg-[var(--red-bg)] text-[var(--red-tx)] border border-[var(--red-bd)]"
          : "bg-[var(--chip)] text-[var(--dim)] border border-[var(--border)]";
  const bandClass =
    lead.band === "Strong"
      ? "bg-[var(--green-bg)] text-[var(--green-tx)] border-[var(--green-bd)]"
      : lead.band === "Good"
        ? "bg-[var(--blue-bg)] text-[var(--blue-tx)] border-[var(--blue-bd)]"
        : lead.band === "Fair"
          ? "bg-[var(--amber-bg)] text-[var(--amber-tx)] border-[var(--amber-bd)]"
          : "bg-[var(--chip)] text-[var(--dim)] border-[var(--border)]";

  return (
    <article className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="mb-3 text-sm font-semibold text-[var(--accent)] hover:underline lg:hidden"
        >
          ← Back to results
        </button>
      )}

      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-2xl leading-snug font-bold">{lead.title}</h2>
          <p className="mt-1">
            {lead.company} · {lead.location}
          </p>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            {isRemoteLead(lead)
              ? `Remote — work from home · Found ${fmtDate(lead.foundDate)}`
              : lead.distanceUnpinned
                ? `Distance not pinned — the worksite address has not been confirmed for this one · Found ${fmtDate(lead.foundDate)}`
                : `${lead.distanceMi.toFixed(1)} mi straight line · Found ${fmtDate(lead.foundDate)}`}
            {!isRemoteLead(lead) && !lead.distanceUnpinned && isMovingDistance(lead.distanceMi)
              ? ` · Moving distance — past ${MOVING_DISTANCE_MI} mi, so this one would mean relocating, not commuting`
              : ""}
          </p>
        </div>
        <div
          className={`shrink-0 rounded-md border px-3 py-1.5 text-center ${bandClass}`}
          aria-label={`Fit score ${displayScore(lead)} of 10, ${lead.band} match. ${dataCompletenessLine(lead)}`}
        >
          <span className="text-base leading-none font-bold">{displayScore(lead)}</span>{" "}
          <span className="text-xs font-semibold">{lead.band} match</span>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 border-y border-[var(--border)] py-3">
        {lead.applyUrl && postingGone(lead) ? (
          <>
            <button
              type="button"
              disabled
              className={`${btnPrimary} px-6 py-2.5 text-base opacity-50`}
              aria-label={`Apply unavailable: the posting for ${lead.title} at ${lead.company} no longer works`}
            >
              Apply now
            </button>
            <span className="text-sm text-[var(--dim)]">
              This posting&apos;s link no longer works — it is waiting on a recheck.
            </span>
          </>
        ) : lead.applyUrl ? (
          <>
            <a
              href={lead.applyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`${btnPrimary} px-6 py-2.5 text-base`}
              aria-label={`Apply to ${lead.title} at ${lead.company}`}
            >
              Apply now
            </a>
            <span className="text-xs text-[var(--dim)]">{linkTypeLabel(lead.linkType)}</span>
          </>
        ) : (
          <span className="text-sm text-[var(--dim)]">
            No direct link. Search the employer&apos;s careers page for this title.
          </span>
        )}
        <span className="ml-auto flex gap-2">
          <button
            type="button"
            aria-pressed={lead.saved}
            aria-label={lead.saved ? `Unsave: ${lead.title}` : `Save: ${lead.title}`}
            onClick={() => onTracker(lead.id, { saved: !lead.saved })}
            className={lead.saved ? "jt-btn-gradient inline-flex items-center gap-1.5 rounded-full px-4 text-sm font-extrabold" : `${btnSecondary} inline-flex items-center gap-1.5`}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill={lead.saved ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
            </svg>
            {lead.saved ? "Saved" : "Save job"}
          </button>
          <button
            type="button"
            aria-pressed={lead.hidden}
            aria-label={lead.hidden ? `Unhide: ${lead.title}` : `Hide: ${lead.title}`}
            onClick={() => {
              if (lead.hidden) onTracker(lead.id, { hidden: false });
              else if (onHideRequest) onHideRequest(lead);
              else onTracker(lead.id, { hidden: true });
            }}
            className={btnSecondary}
          >
            {lead.hidden ? "Unhide" : "Hide"}
          </button>
        </span>
      </div>

      <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <dt className="text-xs font-semibold text-[var(--dim)]">Pay</dt>
          <dd className="mt-0.5 font-semibold">{lead.payText}</dd>
          <span className={`mt-1 inline-block rounded px-2 py-0.5 text-[11px] font-bold ${tierClass}`}>
            {payBadge(tier, profile, lead.payType)}
          </span>
        </div>
        <div>
          <dt className="text-xs font-semibold text-[var(--dim)]">Category</dt>
          <dd className="mt-0.5 font-semibold">{lead.category}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-[var(--dim)]">Glassdoor rating</dt>
          {lead.rating != null ? (
            <dd className="mt-0.5 font-semibold" aria-label={`Glassdoor rating ${lead.rating} out of 5`}>
              <span className="text-[var(--accent)]">{stars(lead.rating)}</span> {lead.rating.toFixed(1)}
            </dd>
          ) : (
            <dd className="mt-0.5 font-semibold text-[var(--dim)]">Not found</dd>
          )}
        </div>
      </dl>

      {/* One status line per card (combined build): the verified and
          recheck facts combined into a single line, so the two can
          never read as contradicting badges side by side. */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <span
          className={
            lead.verified
              ? "rounded border border-[var(--green-bd)] bg-[var(--green-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--green-tx)]"
              : "rounded border border-[var(--amber-bd)] bg-[var(--amber-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--amber-tx)]"
          }
        >
          {statusLine(lead)}
        </span>
        {lead.isNew && (
          <span className="rounded bg-[var(--blue-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--blue-tx)]">
            New
          </span>
        )}
      </div>

      {/* How the fit score was worked out (scoring fix, 2026-12-14):
          the stored breakdown names the fit points earned from
          KNOWN data and the completeness half separately, so the
          number is never a mystery and missing data is visible as
          missing — not as a low score. */}
      <div className={`${outlineCls} mt-5`}>
        <h3 className={sectionTitleSmCls}>How the fit score was worked out</h3>
        <p className="mt-1 leading-relaxed text-[var(--dim)]">
          Fit score {displayScore(lead)} of 10 ({lead.band} match), worked out from what is
          known about this listing: the roles you are hunting, the work your resume covers,
          distance from home, and pay when it is listed.
        </p>
        {lead.scoreBreakdown ? (
          <p className="mt-1.5 leading-relaxed text-[var(--dim)]">{lead.scoreBreakdown}</p>
        ) : detailQuery.isLoading ? (
          <p className="mt-1.5 leading-relaxed text-[var(--dim)]">Loading the breakdown…</p>
        ) : null}
        <p
          className={`mt-1.5 leading-relaxed font-semibold ${
            lead.dataMissing.length === 0 ? "text-[var(--dim)]" : "text-[var(--amber-tx)]"
          }`}
        >
          {dataCompletenessLine(lead)}
        </p>
      </div>

      {lead.fitNote && (
        <div className={`${outlineCls} mt-5`}>
          <h3 className={sectionTitleSmCls}>Job details</h3>
          <ExpandableText text={lead.fitNote} sentences={3} className="mt-1 leading-relaxed text-[var(--dim)]" />
        </div>
      )}
      <RequirementsList lead={lead} />
      {/* Employee reviews summary is analyst material (QA fix,
          2026-12-08): kept in the database, no longer rendered. */}

      <div className={`${critCls} mt-5`}>
        <h3 className={`${sectionTitleSmCls} text-[var(--hl-tx)]`}>The call on this one</h3>
        <p className="mt-2 leading-relaxed font-semibold">{leadDecision(lead).verdict}</p>
        <p className="mt-3 text-sm font-semibold">What to emphasize</p>
        <ul className="mt-1 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-[var(--dim)]">
          {leadStrengths(lead, profile).map((s) => (
            <li key={s.slice(0, 48)}>{s}</li>
          ))}
        </ul>
        {leadDecision(lead).notes.length > 0 && (
          <>
            <p className="mt-3 text-sm font-semibold">Before you apply</p>
            <ul className="mt-1 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-[var(--dim)]">
              {leadDecision(lead).notes.map((s) => (
                <li key={s.slice(0, 48)}>{s}</li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="mt-5 rounded-lg border border-[var(--border)] bg-[var(--surface2)] p-4">
        <h3 className={sectionTitleSmCls}>Your tracker</h3>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex min-h-9 cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={lead.applied}
              onChange={(e) => onTracker(lead.id, { applied: e.target.checked })}
              className="h-5 w-5 accent-[var(--accent)]"
              aria-label={`Applied to ${lead.title}`}
            />
            <span className="text-sm font-semibold">Applied</span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <span className="text-[var(--dim)]">Source</span>
            <select
              value={lead.source}
              disabled={!lead.applied}
              onChange={(e) => onTracker(lead.id, { source: e.target.value })}
              aria-label={`Application source for ${lead.title}`}
              className="rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm disabled:opacity-45"
            >
              <option value="Direct">Direct</option>
              <option value="Recruiter">Recruiter</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <span className="text-[var(--dim)]">Stage</span>
            <select
              value={lead.stage}
              disabled={!lead.applied}
              onChange={(e) => onTracker(lead.id, { stage: e.target.value })}
              aria-label={`Application stage for ${lead.title}`}
              className="rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm disabled:opacity-45"
            >
              {lead.stage === "" && <option value="">No stage yet</option>}
              {STAGES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => {
              setDraft(lead.notes);
              setEditing((v) => !v);
            }}
            aria-expanded={editing}
            className={lead.notes ? btnPrimary : btnSecondary}
          >
            {lead.notes ? "Note saved" : "Add note"}
          </button>
        </div>
        {lead.notes && !editing && (
          <p className="mt-3 text-sm leading-relaxed whitespace-pre-wrap text-[var(--dim)]">
            {lead.notes}
          </p>
        )}
        {editing && (
          <div className="mt-3">
            <label className="block text-sm font-bold" htmlFor={`detail-note-${lead.id}`}>
              Note for {lead.title}
            </label>
            <textarea
              {...FIELDS.updateTracker.notes}
              id={`detail-note-${lead.id}`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={5}
              className="mt-2 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] p-3 leading-relaxed"
              placeholder="Who you talked to, what they said, what happens next…"
            />
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  onTracker(lead.id, { notes: draft });
                  setEditing(false);
                }}
                className={btnPrimary}
              >
                Save note
              </button>
              <button type="button" onClick={() => setEditing(false)} className={btnSecondary}>
                Close
              </button>
            </div>
          </div>
        )}
      </div>

      <ReportJob lead={lead} />

      {/* The stored recheck note is the crawl's per-lead verdict
          (analyst narration, per owner 2026-12-08): kept in the
          database, no longer rendered anywhere in the app. The
          only note this view shows is the plain before-you-apply
          caution, when one exists. */}
      {lead.resumeRisk && (
        <div className="mt-2 rounded-lg border-2 border-[var(--hl-bd)] bg-[var(--hl-bg)] p-3 leading-relaxed">
          <p>
            <strong className="text-[var(--hl-tx)]">Before you apply:</strong>{" "}
            <span className="text-[var(--dim)]">{lead.resumeRisk}</span>
          </p>
        </div>
      )}
    </article>
  );
}

// ---------- Tracker row (Search / My Jobs cards) ------------------------------

interface TrackerRowProps {
  lead: Lead;
  profile: Profile;
  onTracker: (leadId: number, patch: Record<string, unknown>) => void;
  onOpen?: (lead: Lead) => void;
  // Position in the current sorted list (combined build): ranks
  // renumber after every sort because they are rendered from the
  // sorted array's index, never stored. Accepted for call-site
  // compatibility; the test-copy card design shows no rank number.
  rank?: number;
  // "discovery" cards (launch-audit M3): a Discovery pick the user
  // has NOT applied to shows no tracker state at all — no Source /
  // Stage / note controls implying an application exists. The
  // Mark applied button stays (it is how a pick becomes an
  // application); once applied, the full tracker row appears.
  variant?: "search" | "discovery";
  // Hide-with-feedback: tapping Hide opens the feedback sheet in
  // App instead of hiding immediately (see LeadDetailProps).
  onHideRequest?: (lead: Lead) => void;
}

function TrackerRow({ lead, profile, onTracker, onOpen, variant, onHideRequest }: TrackerRowProps) {
  const showTrackerControls = variant !== "discovery" || lead.applied;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(lead.notes);
  // Test-copy card design (per user, 2026-11-20: live "exactly like"
  // the blue test copy): heading + score/stars header, pill chips,
  // small dim status lines, description, Requirements spoiler, and
  // the Open listing / Mark applied / Hide action row — with live's
  // tracker controls (Source / Stage / notes) kept underneath so
  // every existing function still works from the card.
  const tier = payTier(lead, profile);
  const cardTags: string[] = [
    ...discoveryFlavours(lead).map((f) => DISCOVERY_FLAVOUR_LABELS[f]),
    ...(tier === "strong" ? ["High Pay"] : []),
  ];
  const moving =
    !isRemoteLead(lead) && !lead.distanceUnpinned && isMovingDistance(lead.distanceMi);
  return (
    <div
      onClick={
        onOpen
          ? (e) => {
              // The whole card is the tap target, not just the title
              // text: on the user's phone a press on the title was
              // selecting the text (iOS Copy / Look Up callout)
              // instead of opening the job. Interactive children —
              // the buttons, the Source/Stage selects, the note
              // editor, and the title button itself — keep their own
              // behaviour and never trigger this.
              const t = e.target as HTMLElement;
              if (t.closest("button, a, input, select, textarea, label, summary")) return;
              onOpen(lead);
            }
          : undefined
      }
      className={`relative overflow-hidden rounded-[24px] border-2 border-[var(--border)] bg-[var(--surface)] p-5 pt-6 shadow-[0_10px_28px_rgba(29,64,102,0.26)] transition-all select-none [-webkit-touch-callout:none] ${
        onOpen ? "cursor-pointer touch-manipulation hover:border-[var(--accent-strong)] hover:shadow-[0_14px_36px_rgba(74,138,181,0.30)]" : ""
      }`}
    >
      {/* Gradient strip across the top of every card — the new
          identity rides on every listing, not just the hero. */}
      <div aria-hidden="true" className="absolute inset-x-0 top-0 h-[6px]" style={{ backgroundImage: "var(--progress-fill)" }} />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {onOpen ? (
            <button
              type="button"
              onClick={() => onOpen(lead)}
              aria-label={`View ${lead.title} at ${lead.company}`}
              className="touch-manipulation text-left font-heading text-lg leading-snug font-extrabold text-[var(--text)] hover:underline"
            >
              {lead.title}
            </button>
          ) : (
            <h3 className="font-heading text-lg leading-snug font-extrabold text-[var(--text)]">{lead.title}</h3>
          )}
          <p className="mt-0.5 text-sm font-semibold text-[var(--dim)]">
            {lead.company} · {lead.location}
          </p>
        </div>
        <div
          aria-label={`Fit score ${displayScore(lead)} of 10, ${lead.band} match. ${dataCompletenessLine(lead)}`}
          className="jt-btn-gradient flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-2xl text-white"
        >
          <span className="tnum font-heading text-xl leading-none font-black">{displayScore(lead)}</span>
          <span className="mt-0.5 text-[9px] font-black uppercase tracking-[0.14em]">match</span>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
        <span className="rounded-full bg-[var(--text)] px-2.5 py-0.5 font-extrabold text-[var(--bg)]">{lead.payText}</span>
        <span
          className="rounded-full border-2 px-2.5 py-0.5 font-bold"
          style={{
            borderColor: tier === "strong" ? "var(--teal)" : tier === "below" ? "var(--rust)" : "var(--border)",
            color: tier === "strong" ? "var(--teal)" : tier === "below" ? "var(--rust)" : "var(--dim)",
          }}
        >
          {payBadge(tier, profile, lead.payType)}
        </span>
        <span className="rounded-full border-2 border-[var(--border)] px-2.5 py-0.5 font-bold">{distanceLabel(lead)}</span>
        {moving && (
          <span className="rounded-full border-2 border-[var(--rust)] px-2.5 py-0.5 font-bold text-[var(--rust)]">
            Moving distance
          </span>
        )}
        {cardTags.map((t) => (
          <span key={t} className="rounded-full bg-[var(--surface2)] px-2.5 py-0.5 font-bold text-[var(--text)]">
            {t}
          </span>
        ))}
        {lead.isNew && (
          <span className="rounded-full bg-[#3f7ab3] px-2.5 py-0.5 font-extrabold text-white">
            New
          </span>
        )}
        {lead.applied && (
          <span className="rounded-full bg-[var(--teal)] px-2.5 py-0.5 font-extrabold text-black">Applied</span>
        )}
      </div>

      <p className="mt-2 text-xs text-[var(--dim)]">{statusLine(lead)}</p>
      <p
        className={`mt-1 text-xs font-semibold ${
          lead.dataMissing.length === 0 ? "text-[var(--dim)]" : "text-[var(--amber-tx)]"
        }`}
      >
        {dataCompletenessShort(lead)}
        {lead.dataMissing.length > 0 ? " · fit score counts only what's known" : ""}
      </p>
      {lead.fitNote && (
        <ExpandableText text={lead.fitNote} sentences={3} className="mt-2 text-sm leading-relaxed text-[var(--text)]" />
      )}

      <RequirementsList lead={lead} compact />

      <div className="mt-3 flex flex-wrap gap-2">
        {lead.applyUrl && postingGone(lead) ? (
          <button
            type="button"
            disabled
            aria-label={`Listing unavailable: the posting for ${lead.title} at ${lead.company} no longer works`}
            className="inline-flex min-h-9 items-center rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm font-semibold opacity-50"
          >
            Posting gone — rechecking
          </button>
        ) : lead.applyUrl ? (
          <a
            href={lead.applyUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open listing for ${lead.title} at ${lead.company}`}
            className="inline-flex min-h-9 items-center rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm font-semibold"
          >
            Open listing
          </a>
        ) : null}
        {/* Save (per owner, 2026-12-08: "There needs to be an
            option to save listings"): a clear bookmark button on
            every card, one tap, reversible — tapping a saved
            listing's button unsaves it. Saved listings are
            collected in Search's Saved view, stay
            visible in results, and are never removed by a
            recheck or crawl (server-side protection). */}
        <button
          type="button"
          aria-pressed={lead.saved}
          aria-label={lead.saved ? `Unsave: ${lead.title}` : `Save: ${lead.title}`}
          onClick={() => onTracker(lead.id, { saved: !lead.saved })}
          className={
            lead.saved
              ? "jt-btn-gradient inline-flex items-center gap-1.5 rounded-full px-4 text-sm font-extrabold"
              : "inline-flex items-center gap-1.5 rounded-full border-2 border-[var(--border)] px-4 text-sm font-bold hover:border-[var(--accent-strong)]"
          }
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill={lead.saved ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
          </svg>
          {lead.saved ? "Saved" : "Save"}
        </button>
        {!lead.applied ? (
          <button
            type="button"
            aria-label={`Mark applied: ${lead.title}`}
            onClick={() => onTracker(lead.id, { applied: true })}
            className="jt-btn-gradient rounded-full px-4 text-sm font-extrabold"
          >
            Mark applied
          </button>
        ) : (
          <button
            type="button"
            aria-label={`Undo applied: ${lead.title}`}
            onClick={() => onTracker(lead.id, { applied: false })}
            className="rounded-full border-2 border-[var(--border)] px-4 text-sm font-bold"
          >
            Undo applied
          </button>
        )}
        <button
          type="button"
          aria-label={`${lead.hidden ? "Unhide" : "Hide"}: ${lead.title}`}
          onClick={() => {
            if (lead.hidden) onTracker(lead.id, { hidden: false });
            else if (onHideRequest) onHideRequest(lead);
            else onTracker(lead.id, { hidden: true });
          }}
          className="rounded-full border-2 border-[var(--border)] px-4 text-sm font-semibold"
        >
          {lead.hidden ? "Unhide" : "Hide"}
        </button>
      </div>
      {showTrackerControls && (
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-[var(--dim)]">Source</span>
          <select
            value={lead.source}
            disabled={!lead.applied}
            onChange={(e) => onTracker(lead.id, { source: e.target.value })}
            aria-label={`Application source for ${lead.title}`}
            className="rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm disabled:opacity-45"
          >
            <option value="Direct">Direct</option>
            <option value="Recruiter">Recruiter</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-[var(--dim)]">Stage</span>
          <select
            value={lead.stage}
            disabled={!lead.applied}
            onChange={(e) => onTracker(lead.id, { stage: e.target.value })}
            aria-label={`Application stage for ${lead.title}`}
            className="rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm disabled:opacity-45"
          >
            {lead.stage === "" && <option value="">No stage yet</option>}
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => {
            setDraft(lead.notes);
            setEditing((v) => !v);
          }}
          aria-expanded={editing}
          className={lead.notes ? btnPrimary : btnSecondary}
        >
          {lead.notes ? "Note saved" : "Add note"}
        </button>
      </div>
      )}
      {editing && (
        <div className="mt-3 rounded-lg border border-[var(--accent)] bg-[var(--surface2)] p-3.5 select-text">
          <label className="block text-sm font-bold" htmlFor={`note-${lead.id}`}>
            Note for {lead.title}
          </label>
          <textarea
            {...FIELDS.updateTracker.notes}
            id={`note-${lead.id}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={6}
            className="mt-2 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] p-3 leading-relaxed"
            placeholder="Who you talked to, what they said, what happens next…"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                onTracker(lead.id, { notes: draft });
                setEditing(false);
              }}
              className={btnPrimary}
            >
              Save note
            </button>
            <button type="button" onClick={() => setEditing(false)} className={btnSecondary}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- Resume -------------------------------------------------------------
// Headings are matched through isResumeHeading / canonicalHeading
// (case-insensitive, alias-aware) so every resume layout renders.

function ResumeView({ text, name, isPrivate }: { text: string; name: string; isPrivate?: boolean }) {
  if (!text.trim() && isPrivate) {
    // Resume rule (2026-11-20): this profile HAS a resume, but it
    // belongs to another account and resumes are served only to
    // their owner — admin included. Say that plainly instead of
    // "no resume yet", which would be untrue and would invite a
    // paste-over in Settings.
    return (
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>This resume is private</h2>
        <p className="mt-2 leading-relaxed text-[var(--dim)]">
          {name}'s resume is saved on their own account. A resume is only ever shown to the
          account that owns it, so it stays hidden here — its owner can read it when they sign
          in.
        </p>
      </div>
    );
  }
  if (!text.trim()) {
    return (
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>No resume yet</h2>
        <p className="mt-2 leading-relaxed text-[var(--dim)]">
          {name}'s profile has no resume saved. Paste it in Settings, under "Resume", and it will
          show here.
        </p>
      </div>
    );
  }
  const lines = text.split("\n").map((l) => l.trim());
  return (
    <div className={`${boxCls} sm:p-8`}>
      {lines.map((line, i) => {
        if (!line) return <div key={i} className="h-2" />;
        if (line === "|") return null;
        if (i === 0)
          return (
            <h2 key={i} className="text-2xl font-bold tracking-wide">
              {line}
            </h2>
          );
        if (i === 1) return <p key={i} className="mt-1 font-semibold text-[var(--accent)]">{line}</p>;
        if (i === 2) return <p key={i} className="mt-1 text-sm text-[var(--dim)]">{line}</p>;
        if (isResumeHeading(line))
          return (
            <h3 key={i} className={`${sectionTitleCls} mt-6 border-b border-[var(--border)] pb-1`}>
              {line}
            </h3>
          );
        if (line.includes("|") && line.length < 90)
          return (
            <p key={i} className="mt-3 font-semibold">
              {line.replace(/\s*\|\s*/g, " · ")}
            </p>
          );
        if (!line.endsWith(".") && line.length < 70 && i > 3 && lines[i - 1] !== "" && isResumeHeading(lines[i - 1] ?? ""))
          return <p key={i} className="mt-2 leading-relaxed">{line}</p>;
        if (
          !line.endsWith(".") &&
          line.length < 70 &&
          (lines[i + 1] ?? "").includes("|") === false &&
          i > 3 &&
          !line.includes("•") &&
          /^[A-Z]/.test(line) &&
          (line.includes("Manager") || line.includes("Administrator") || line.includes("Dispatch") || line.includes("Server") || line.includes("Diploma"))
        )
          return (
            <h4 key={i} className="mt-4 text-base font-bold">
              {line}
            </h4>
          );
        return (
          <p key={i} className="mt-1.5 leading-relaxed text-[var(--dim)]">
            {line}
          </p>
        );
      })}
    </div>
  );
}

// ---------- Intro screen + progressive loading --------------------------------
// The first thing shown on open: JobTicker branding with a loading
// indicator while the homepage data loads. Once the profile and feed
// shell are ready the intro fades, and the listings themselves then
// stream in progressively (a few at a time) instead of the whole app
// waiting until every listing is ready.

function IntroScreen({ leaving, error }: { leaving: boolean; error?: string }) {
  return (
    <div
      role="status"
      aria-label={error ? "JobTicker could not load" : "Loading JobTicker"}
      aria-busy={!error}
      className={`fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg)] px-6 transition-opacity duration-300 ${
        leaving ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
    >
      <div className="w-full max-w-xs text-center">
        <p className="font-heading text-5xl font-black tracking-tight">
          <span className="jt-gradient-text">Job</span>Ticker
        </p>
        <div aria-hidden="true" className="mx-auto mt-3 h-[6px] w-24 rounded-full" style={{ backgroundImage: "var(--progress-fill)" }} />
        <p className="mt-3 text-sm font-semibold text-[var(--dim)]">
          Tap a job. Apply. Track it here.
        </p>
        {error ? (
          <p className="mt-8 text-sm leading-relaxed text-[var(--red-tx)]">{error}</p>
        ) : (
          <>
            <div
              aria-hidden="true"
              className="mx-auto mt-8 h-8 w-8 animate-spin rounded-full border-[3px] border-[var(--border)] border-t-[var(--accent)]"
            />
            <div
              aria-hidden="true"
              className="relative mt-6 h-1 overflow-hidden rounded bg-[var(--surface2)]"
            >
              <div className="ticker-bar-fill absolute inset-y-0 left-0 w-1/3 rounded bg-[var(--btn)]" />
            </div>
            <p className="mt-4 text-sm text-[var(--dim)]">Loading your profile and listings…</p>
          </>
        )}
      </div>
    </div>
  );
}

// --- Cached-reserve paging (per user, 2026-11-19) ---------------------------
// Every listing list (Search, Discovery, My Jobs) renders from the
// already-loaded cached reserve — the full lead list the bootstrap
// fetched once — but only ever puts PAGE_SIZE cards in the DOM at a
// time, so a reserve of hundreds costs the memory of a handful.
// Scrolling down the page loads the next batch from that reserve;
// nothing is re-fetched to show more. The size is the user's
// choice: 15, 30, or 50 at a time, remembered on this device.
const PAGE_SIZE_OPTIONS = [15, 30, 50] as const;
const PAGE_SIZE_KEY = "jt-page-size-v1";
function storedPageSize(): number {
  try {
    const v = Number(window.localStorage.getItem(PAGE_SIZE_KEY));
    return (PAGE_SIZE_OPTIONS as readonly number[]).includes(v) ? v : 30;
  } catch {
    return 30;
  }
}
function PageSizeControl({
  value,
  onChange,
  id,
}: {
  value: number;
  onChange: (n: number) => void;
  id: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <label className="text-sm whitespace-nowrap text-[var(--dim)]" htmlFor={id}>
        Show at a time
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label="Listings shown at a time — 15, 30, or 50 from the cached reserve"
        className="rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-2 py-1.5 text-sm font-semibold text-[var(--text)]"
      >
        {PAGE_SIZE_OPTIONS.map((n) => (
          <option key={n} value={n}>
            {n} at a time
          </option>
        ))}
      </select>
    </div>
  );
}

function ListingSkeleton({ label }: { label: string }) {
  return (
    <div
      aria-hidden="true"
      className="animate-pulse rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="h-5 w-2/3 rounded bg-[var(--surface2)]" />
      <div className="mt-2 h-4 w-1/3 rounded bg-[var(--surface2)]" />
      <div className="mt-2 h-4 w-1/2 rounded bg-[var(--surface2)]" />
      <span className="sr-only">{label}</span>
    </div>
  );
}

function TabIcon({ id }: { id: TabId }) {
  const common = {
    width: 22,
    height: 22,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (id) {
    case "home":
      return (<svg {...common}><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.8V21h14V9.8" /><path d="M9.5 21v-6h5v6" /></svg>);
    case "search":
      return (<svg {...common}><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>);
    case "list":
      return (<svg {...common}><path d="M6 2.5h12V21l-3-2.2L12 21l-3-2.2L6 21Z" /><path d="M9.5 7h5M9.5 11h5" /></svg>);
    case "sankey":
      return (<svg {...common}><path d="M4 19V5" /><path d="M4 7c4 0 4 4 8 4 3 0 4-1.5 8-1.5" /><path d="M4 17c4 0 4-3 8-3 3 0 4 1.5 8 1.5" /><path d="M20 5v14" /></svg>);
    case "resume":
      return (<svg {...common}><path d="M6 2.5h8L19 7v14.5H6Z" /><path d="M14 2.5V7h5" /><path d="M9 12h6M9 16h6" /></svg>);
    case "claude":
      return (<svg {...common}><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z" /><path d="M18.5 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9Z" /></svg>);
    case "settings":
      return (<svg {...common}><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.2 5.2l1.8 1.8M17 17l1.8 1.8M18.8 5.2 17 7M7 17l-1.8 1.8" /></svg>);
    default:
      return (<svg {...common}><circle cx="12" cy="12" r="9.2" /><path d="M12 11v5.5" /><circle cx="12" cy="7.8" r="0.6" fill="currentColor" /></svg>);
  }
}

function ChatIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.5 0-3-.4-4.2-1.1L3 20l1.1-5.3A8.5 8.5 0 1 1 21 11.5Z" />
      <path d="M8.5 10.5h7M8.5 13.5h4" />
    </svg>
  );
}

function BellIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9Z" />
      <path d="M10 20a2.2 2.2 0 0 0 4 0" />
    </svg>
  );
}

// ---------- Assistant chat ------------------------------------------------------
// The in-app AI assistant: it answers questions about the active
// profile's own job hunt (best matches, which listings are verified,
// what to apply to first, criteria, applications, the resume) from
// the data the server already holds for that profile — askAssistant
// builds each answer from the profile's stored rows and saves the
// exchange, so the conversation is here on every device and survives
// a cache clear. The panel is a sheet floating above the bottom
// dock, centered over it at every width; it never navigates away
// from the current tab.

type ChatMessage = ApiResponse<typeof api, "getChatHistory">["messages"][number];

const CHAT_STARTERS = [
  "What are my best matches right now?",
  "Which of my listings are verified, and which aren't?",
  "What should I apply to first?",
  "How is my hunt going — is a crawl running?",
];

function AssistantChat({
  profileId,
  profileName,
  deviceOnly,
  onClose,
}: {
  profileId: number;
  profileName: string;
  deviceOnly: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const history = useQuery({
    queryKey: ["chat-history", profileId],
    queryFn: () => api.getChatHistory({ profileId }),
  });
  const messages: ChatMessage[] = history.data?.messages ?? [];

  const askMutation = useMutation({
    mutationFn: async (text: string) => api.askAssistant({ profileId, message: text }),
    onSuccess: (data) => {
      queryClient.setQueryData(["chat-history", profileId], data);
      setSendError(null);
    },
    onError: (e) => {
      setSendError(
        e instanceof Error ? e.message : "The assistant could not answer just now. Try again.",
      );
    },
  });

  const clearMutation = useMutation({
    mutationFn: async () => api.clearChatHistory({ profileId }),
    onSuccess: () => {
      queryClient.setQueryData(["chat-history", profileId], { messages: [] });
      setSendError(null);
    },
    onError: (e) => {
      setSendError(
        e instanceof Error ? e.message : "The chat could not be cleared. Try again.",
      );
    },
  });

  // Keep the newest message in view as the conversation grows and
  // while an answer is on its way.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, askMutation.isPending, history.isSuccess]);

  const send = (raw: string) => {
    const text = raw.trim();
    if (!text) {
      setDraftError("Type a question first.");
      return;
    }
    if (askMutation.isPending) return;
    setDraftError(null);
    setDraft("");
    askMutation.mutate(text);
  };

  return (
    <>
      <button
        type="button"
        aria-label="Close assistant chat"
        onClick={onClose}
        className="fixed inset-0 z-40 cursor-default bg-black/30"
      />
      <div
        role="dialog"
        aria-label={`Assistant chat for ${profileName}`}
        className="fixed inset-x-3 bottom-[7.5rem] z-50 flex max-h-[min(600px,72vh)] flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-xl sm:inset-x-auto sm:left-1/2 sm:w-[400px] sm:-translate-x-1/2"
      >
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-4 py-3">
          <h2 className={`${sectionTitleSmCls} flex-1`}>Ask the assistant</h2>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => clearMutation.mutate()}
              disabled={clearMutation.isPending || askMutation.isPending}
              aria-label="Clear this chat"
              className="rounded-md px-2 py-1 text-xs font-semibold text-[var(--dim)] hover:text-[var(--text)] disabled:opacity-50"
            >
              Clear chat
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="Close assistant chat" className={btnSecondary}>
            Close
          </button>
        </div>

        <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {deviceOnly && (
            <p className="rounded-md bg-[var(--blue-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--blue-tx)]">
              Device-only storage is on, so the assistant can't see your resume or notes — it can still talk about your listings, criteria, and applications.
            </p>
          )}
          {history.isPending ? (
            <p className="text-sm text-[var(--dim)]">Loading your conversation…</p>
          ) : history.isError ? (
            <p className="text-sm text-[var(--red-tx)]">
              {history.error instanceof Error && history.error.message
                ? history.error.message
                : "Your saved conversation could not be loaded. You can still ask a question below."}
            </p>
          ) : messages.length === 0 ? (
            <div>
              <p className="text-sm leading-relaxed">
                Ask about this profile's job hunt — best matches, which listings are verified, what to apply to first, or how a listing fits the resume. Answers come from the listings and criteria saved here.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {CHAT_STARTERS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => send(s)}
                    aria-label={`Ask: ${s}`}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface2)] px-3 py-1.5 text-xs font-semibold"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="flex justify-end">
                  <p className="max-w-[85%] rounded-lg rounded-br-sm bg-[var(--btn)] px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap text-[var(--on-accent)]">
                    {m.text}
                  </p>
                </div>
              ) : (
                <div key={m.id} className="flex justify-start">
                  <p className="max-w-[85%] rounded-lg rounded-bl-sm bg-[var(--surface2)] px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap">
                    {m.text}
                  </p>
                </div>
              ),
            )
          )}
          {askMutation.isPending && (
            <div className="flex justify-start" aria-live="polite">
              <p className="rounded-lg rounded-bl-sm bg-[var(--surface2)] px-3 py-2 text-sm text-[var(--dim)]">
                Thinking…
              </p>
            </div>
          )}
        </div>

        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            send(draft);
          }}
          className="border-t border-[var(--border)] p-3"
        >
          <label className="sr-only" htmlFor="assistant-chat-input">
            Message the assistant
          </label>
          <div className="flex items-end gap-2">
            <textarea
              id="assistant-chat-input"
              {...FIELDS.askAssistant.message}
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send(draft);
                }
              }}
              placeholder="Ask about your listings, criteria, resume…"
              className={`${inputCls} resize-none`}
            />
            <button type="submit" disabled={askMutation.isPending} aria-label="Send message" className={btnPrimary}>
              Send
            </button>
          </div>
          {draftError && (
            <p role="alert" className="mt-2 text-sm text-[var(--red-tx)]">
              {draftError}
            </p>
          )}
          {sendError && (
            <p role="alert" className="mt-2 text-sm text-[var(--red-tx)]">
              {sendError}
            </p>
          )}
        </form>
      </div>
    </>
  );
}

// ---------- Device-only vault + encrypted sync ----------------------------------
// The most sensitive words a person types here — their resume and
// their private notes on each job — can live ONLY on their own
// device, in this browser's local storage, never on the server. That
// is the device-only mode in Settings → Privacy & security. Sync
// between devices is opt-in and end-to-end encrypted: the vault is
// encrypted in the browser with a key derived from a passphrase the
// server never sees (PBKDF2 → AES-GCM), and the server stores only
// the ciphertext. There is no analytics, no ad tracker, and no
// third-party script anywhere in this app.

interface VaultData {
  resumeText: string;
  notes: Record<string, string>;
}

function vaultKey(profileId: number): string {
  return `jt-vault-v1:${profileId}`;
}
function privacyKey(profileId: number): string {
  return `jt-privacy-v1:${profileId}`;
}
function loadVault(profileId: number): VaultData | null {
  try {
    const raw = window.localStorage.getItem(vaultKey(profileId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as VaultData;
    return {
      resumeText: typeof parsed.resumeText === "string" ? parsed.resumeText : "",
      notes: parsed.notes && typeof parsed.notes === "object" ? parsed.notes : {},
    };
  } catch {
    return null;
  }
}
function storeVault(profileId: number, vault: VaultData): void {
  try {
    window.localStorage.setItem(vaultKey(profileId), JSON.stringify(vault));
  } catch {
    // Storage full or blocked: the in-memory copy still works this session.
  }
}
function loadDeviceOnly(profileId: number): boolean {
  try {
    const raw = window.localStorage.getItem(privacyKey(profileId));
    return raw ? (JSON.parse(raw) as { deviceOnly?: boolean }).deviceOnly === true : false;
  } catch {
    return false;
  }
}
function storeDeviceOnly(profileId: number, on: boolean): void {
  try {
    window.localStorage.setItem(privacyKey(profileId), JSON.stringify({ deviceOnly: on }));
  } catch {
    // ignore
  }
}

function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function deriveVaultKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt.buffer as ArrayBuffer, iterations: 150_000, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

// Encrypts the vault on this device. The result is a small JSON
// envelope (salt + iv + ciphertext, all base64) — the only thing the
// server ever stores for sync.
async function encryptVault(passphrase: string, vault: VaultData): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveVaultKey(passphrase, salt);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv.buffer as ArrayBuffer },
    key,
    new TextEncoder().encode(JSON.stringify(vault)),
  );
  return JSON.stringify({
    v: 1,
    salt: bytesToB64(salt),
    iv: bytesToB64(iv),
    ct: bytesToB64(new Uint8Array(ct)),
  });
}

async function decryptVault(passphrase: string, payload: string): Promise<VaultData> {
  const env = JSON.parse(payload) as { salt: string; iv: string; ct: string };
  const key = await deriveVaultKey(passphrase, b64ToBytes(env.salt));
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(env.iv).buffer as ArrayBuffer },
    key,
    b64ToBytes(env.ct).buffer as ArrayBuffer,
  );
  const parsed = JSON.parse(new TextDecoder().decode(pt)) as VaultData;
  return {
    resumeText: typeof parsed.resumeText === "string" ? parsed.resumeText : "",
    notes: parsed.notes && typeof parsed.notes === "object" ? parsed.notes : {},
  };
}

// ---------- Privacy policy -------------------------------------------------------
// The same policy text shows in About and on the sign-in screen. It
// only states what the app actually does with data, and it names
// every party that stores or processes any of it.

function PrivacyPolicy() {
  return (
    <div className="space-y-2.5 leading-relaxed text-[var(--dim)]">
      <p>
        <strong className="text-[var(--text)]">Short version:</strong> the admin (the owner)
        does not track you. No ads, no analytics, nothing sold. Your resume and notes
        are stored on the app server so the app works across your devices — turn on
        device-only storage in Settings → Privacy &amp; security if you want them kept
        only on your device instead.
      </p>
      <ul className="list-disc space-y-1.5 pl-5">
        <li>
          <strong className="text-[var(--text)]">the admin sees:</strong> only account basics —
          usernames, the email from the join request, when an account joined, how many
          jobs it holds, and its status. Joining takes a request and email verification.
          When admin approval is on, he reads the reason and approves each request by
          hand; while approval is off for testing, a verified request is admitted
          automatically. As admin he can deactivate, ban, or delete an account. Your
          password is stored hashed, never in plain text.
        </li>
        <li>
          <strong className="text-[var(--text)]">The app server (Muse platform) stores:</strong>{" "}
          your account, criteria, leads, tracker, resume, and notes — served only to
          you, signed in, unless you turn on device-only storage for resume and notes.
        </li>
        <li>
          <strong className="text-[var(--text)]">The assistant chat:</strong>{" "}
          your chat messages are saved with your profile, like your other data, and
          each answer is written from your own listings, criteria, and resume. Clear
          the chat anytime from its panel; deleting the profile deletes it too.
        </li>
        <li>
          <strong className="text-[var(--text)]">Your device can hold:</strong> your
          resume and notes, device-only, cleared from the server. Turn it on in Settings →
          Privacy &amp; security.
        </li>
        <li>
          <strong className="text-[var(--text)]">Sync (off unless you turn it on):</strong>{" "}
          encrypted on your device. The server stores only scrambled data it cannot read.
        </li>
        <li>
          <strong className="text-[var(--text)]">Employers / boards:</strong> only when
          you tap Apply and leave the app. Their policies then apply.
        </li>
        <li>
          <strong className="text-[var(--text)]">Gmail:</strong> only to send a
          password-reset code, if you ask for one.
        </li>
      </ul>
      <p>
        Delete everything anytime in Settings → Delete account. Forgot your password?
        The sign-in screen emails a one-time code to the address on your account.
        Signed in, Settings has the same reset — the first one needs no code, later
        ones email you one. One exception: if the admin account itself has no email
        on file, its recovery code goes to the Gmail inbox connected to Muse — the
        owner's own inbox — so the owner can never be locked out of his own app.
      </p>
    </div>
  );
}

// Email-change delivery, watched live — the same polling shape as
// the reset hook above, against the pending change's own token.
function useEmailChangeDeliveryStatus(token: string | null): ResetDeliveryStatus {
  const [status, setStatus] = useState<ResetDeliveryStatus>("idle");
  useEffect(() => {
    if (!token) {
      setStatus("idle");
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    setStatus("pending");
    const tick = async () => {
      tries += 1;
      let done = false;
      try {
        const res = await api.checkEmailChangeDelivery({ token });
        if (!cancelled && res.status !== "pending") {
          setStatus(res.status);
          done = true;
        }
      } catch {
        // A failed status check says nothing about the email itself;
        // keep polling until the try budget runs out.
      }
      if (cancelled || done) return;
      if (tries >= 30) {
        setStatus("timeout");
        return;
      }
      timer = setTimeout(() => void tick(), 4000);
    };
    timer = setTimeout(() => void tick(), 1500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [token]);
  return status;
}

// ---------- Sign-in ---------------------------------------------------------------
// Verification-code email delivery, watched live: a code request
// returns a delivery token, and this hook polls that one code's
// delivery status (pending → sent / failed) so the screen can say
// whether the email actually went out instead of guessing. Polling
// stops on a final state, or after about two minutes ("timeout" —
// the email may still arrive; the copy says so).
type ResetDeliveryStatus = "idle" | "pending" | "sent" | "failed" | "unknown" | "timeout";

function useResetDeliveryStatus(token: string | null): ResetDeliveryStatus {
  const [status, setStatus] = useState<ResetDeliveryStatus>("idle");
  useEffect(() => {
    if (!token) {
      setStatus("idle");
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    setStatus("pending");
    const tick = async () => {
      tries += 1;
      let done = false;
      try {
        const res = await api.checkResetCodeDelivery({ token });
        if (!cancelled && res.status !== "pending") {
          setStatus(res.status);
          done = true;
        }
      } catch {
        // A failed status check says nothing about the email itself;
        // keep polling until the try budget runs out.
      }
      if (cancelled || done) return;
      if (tries >= 30) {
        setStatus("timeout");
        return;
      }
      timer = setTimeout(() => void tick(), 4000);
    };
    timer = setTimeout(() => void tick(), 1500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [token]);
  return status;
}

// Sign-up email verification delivery, watched live — the same
// polling shape as the reset hook above, against the join request's
// own delivery token.
function useJoinDeliveryStatus(token: string | null): ResetDeliveryStatus {
  const [status, setStatus] = useState<ResetDeliveryStatus>("idle");
  useEffect(() => {
    if (!token) {
      setStatus("idle");
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    setStatus("pending");
    const tick = async () => {
      tries += 1;
      let done = false;
      try {
        const res = await api.checkJoinEmailDelivery({ token });
        if (!cancelled && res.status !== "pending") {
          setStatus(res.status);
          done = true;
        }
      } catch {
        // A failed status check says nothing about the email itself.
      }
      if (cancelled || done) return;
      if (tries >= 30) {
        setStatus("timeout");
        return;
      }
      timer = setTimeout(() => void tick(), 4000);
    };
    timer = setTimeout(() => void tick(), 1500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [token]);
  return status;
}

// A standard secured sign-in screen:
// - Sign in: username + password (checked against a salted hash on the
//   server), a show/hide password toggle, a Caps Lock warning, and one
//   generic error that never says which half was wrong. Sessions live
//   server-side, so an account stays signed in on its device until it
//   signs out.
// - Forgot password: recovery right here, no sign-in needed — a
//   one-time 6-digit code EMAILED to the address on the account (from
//   the app's connected Gmail; hashed, single-use, 10-minute life on
//   the server) plus a new password. The code step answers the same
//   whether or not the email has an account, so it never leaks who is
//   registered.
// - Admin account recovery: the by-email flow can never reach an
//   account that has no email on file — and the admin account was
//   created before it had one, which locked the owner out of his own
//   app (a new account is no answer: it would need the locked-out
//   admin's approval). So the Forgot section also carries an admin
//   recovery: a one-time code emailed to the admin account's own
//   email when it has one, or to the Gmail account owner's own inbox
//   (the address of the Gmail account connected to Muse) when it
//   does not — with live delivery status, then a new password, and an
//   optional email to save onto the admin account so the regular flow
//   works for it from then on.
// - Request access: the form takes a username, a password with
//   confirmation, a REQUIRED email, and a short reason. Submitting
//   emails a 6-digit verification code to that address; entering it
//   proves the email is theirs, and only then does the request reach
//   the admin (bell + admin panel) for approval. Nothing is created
//   until the admin approves; on the new account's first sign-in the
//   introduction wizard opens. The verified email lands on the
//   account and is used only for password-reset codes.
// - The very first account (needsFirstAccount) is still created
//   directly — it becomes the admin — and collects an email too, so
//   the admin has a reset address from day one.

type SignInMode = "signin" | "request" | "forgot";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function PasswordInput({
  id,
  value,
  onChange,
  autoComplete,
  onCapsLock,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  onCapsLock?: (on: boolean) => void;
}) {
  const [show, setShow] = useState(false);
  const caps = (e: KeyboardEvent<HTMLInputElement>) =>
    onCapsLock?.(e.getModifierState("CapsLock"));
  return (
    <div className="relative mt-1">
      <input
        id={id}
        type={show ? "text" : "password"}
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={caps}
        onKeyUp={caps}
        className="w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 pr-16 text-sm"
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? "Hide password" : "Show password"}
        aria-pressed={show}
        className="absolute top-1/2 right-1 -translate-y-1/2 rounded px-2 py-1 text-xs font-semibold text-[var(--accent)]"
      >
        {show ? "Hide" : "Show"}
      </button>
    </div>
  );
}

function SignInScreen({
  needsFirstAccount,
  requireAdminApproval = true,
  onSignedIn,
}: {
  needsFirstAccount: boolean;
  requireAdminApproval?: boolean;
  onSignedIn: () => void;
}) {
  const [mode, setMode] = useState<SignInMode>(needsFirstAccount ? "request" : "signin");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [reason, setReason] = useState("");
  // Sign-up email verification: after the request form is accepted,
  // the flow moves to "verify" (enter the emailed code) and then
  // "done" (verified — now waiting on the admin). The delivery token
  // tracks the code email the way the reset flows track theirs.
  const [joinStep, setJoinStep] = useState<"form" | "verify" | "done">("form");
  const [joinDeliveryToken, setJoinDeliveryToken] = useState<string | null>(null);
  const joinDelivery = useJoinDeliveryStatus(joinDeliveryToken);
  const [joinCode, setJoinCode] = useState("");
  // Forgot-password state. The delivery token (launch-audit H5)
  // lets this signed-out flow watch its code email's delivery the
  // same way the signed-in and admin-recovery flows do — it used
  // to be a black box that claimed a code was on its way no matter
  // what happened to the send.
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotDeliveryToken, setForgotDeliveryToken] = useState<string | null>(null);
  const forgotDelivery = useResetDeliveryStatus(forgotDeliveryToken);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newConfirm, setNewConfirm] = useState("");
  // Admin-recovery state (its own code step and email field, so the
  // two recovery flows never share a half-filled form).
  const [adminCodeSent, setAdminCodeSent] = useState(false);
  const [adminDeliveryToken, setAdminDeliveryToken] = useState<string | null>(null);
  const adminDelivery = useResetDeliveryStatus(adminDeliveryToken);
  const [adminCode, setAdminCode] = useState("");
  const [adminNewPassword, setAdminNewPassword] = useState("");
  const [adminNewConfirm, setAdminNewConfirm] = useState("");
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [capsOn, setCapsOn] = useState(false);
  // Stay logged in (2026-11-19): unchecked by default — the app
  // lands on this screen on every fresh visit unless the user
  // checks it, in which case the session persists across visits.
  // (Face ID / WebAuthn unlock for a stayed session is deferred:
  // it needs a credential-registration flow this build does not
  // have, and the checkbox ships on its own.)
  const [stayLoggedIn, setStayLoggedInState] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const goMode = (m: SignInMode) => {
    setMode(m);
    setError(null);
    setNotice(null);
    setCapsOn(false);
  };

  const submitSignIn = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    // The Stay logged in choice decides where the returned token
    // is filed (see api.ts): localStorage when checked (survives
    // visits), sessionStorage when not (ends with the tab/app).
    setStayLoggedIn(stayLoggedIn);
    try {
      const res = await api.signIn({ username: username.trim(), password });
      if (res.ok) {
        // Adopt the session token straight from the result
        // (sign-in repair, 2026-11-19): the app only leaves this
        // screen when the follow-up bootstrap presents this token
        // and is told who is signed in, so the token must be in
        // hand before the refetch starts — never left solely to
        // the fetch wrapper's response re-read or to web storage,
        // either of which a host webview can silently defeat and
        // strand the user on this screen with no error.
        adoptSessionToken(res.sessionToken);
        onSignedIn();
      } else setError(res.error ?? "Something went wrong. Try again.");
    } catch {
      setError("Could not reach the app. Try again.");
    }
    setBusy(false);
  };

  const submitRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (username.trim().length < 3) {
      setError("Username needs at least 3 characters.");
      return;
    }
    if (!EMAIL_PATTERN.test(email.trim())) {
      setError("Enter your email address. The admin verifies it, and reset codes go there.");
      return;
    }
    if (password.length < 6) {
      setError("Password needs at least 6 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("The two passwords do not match. Type the same password in both boxes.");
      return;
    }
    if (!needsFirstAccount && reason.trim().length < 10) {
      setError(
        requireAdminApproval
          ? "Say a little more about why you want to join (at least a sentence or two). The admin reads this before approving anyone."
          : "Say a little more about why you want to join (at least a sentence or two).",
      );
      return;
    }
    setBusy(true);
    try {
      if (needsFirstAccount) {
        // The first account signs in immediately, so the same Stay
        // logged in choice applies to its token.
        setStayLoggedIn(stayLoggedIn);
        const res = await api.createFirstAccount({
          username: username.trim(),
          password,
          confirmPassword,
          email: email.trim(),
        });
        if (res.ok) {
          // Same result-side token adoption as sign-in (see
          // submitSignIn): the first account signs in immediately,
          // so its token must be in hand before the refetch.
          adoptSessionToken(res.sessionToken);
          onSignedIn();
        } else setError(res.error ?? "Something went wrong. Try again.");
      } else {
        const res = await api.requestAccess({
          username: username.trim(),
          password,
          confirmPassword,
          email: email.trim(),
          reason: reason.trim(),
        });
        if (res.ok) {
          setJoinDeliveryToken(res.deliveryToken);
          setJoinStep("verify");
        } else {
          setError(res.error ?? "Something went wrong. Try again.");
        }
      }
    } catch {
      setError("Could not reach the app. Try again.");
    }
    setBusy(false);
  };

  const submitVerifyJoin = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (joinCode.trim().length !== 6) {
      setError("Enter the 6-digit code from the email.");
      return;
    }
    setBusy(true);
    try {
      const res = await api.verifyJoinEmail({ username: username.trim(), code: joinCode.trim() });
      if (res.ok) {
        setJoinStep("done");
        setJoinDeliveryToken(null);
      } else {
        setError(res.error ?? "Something went wrong. Try again.");
      }
    } catch {
      setError("Could not reach the app. Try again.");
    }
    setBusy(false);
  };

  const resendJoinCode = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.resendJoinVerification({ username: username.trim() });
      if (res.ok) {
        setJoinDeliveryToken(res.deliveryToken);
        setJoinCode("");
        setNotice("A new code is on its way to your email. The old one no longer works.");
      } else {
        setError(res.error ?? "Something went wrong. Try again.");
      }
    } catch {
      setError("Could not reach the app. Try again.");
    }
    setBusy(false);
  };

  const submitForgotEmail = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!EMAIL_PATTERN.test(forgotEmail.trim())) {
      setError("Enter the email address on your account.");
      return;
    }
    setBusy(true);
    try {
      const res = await api.requestPasswordResetByEmail({ email: forgotEmail.trim() });
      setForgotDeliveryToken(res.deliveryToken);
      setCodeSent(true);
      setNotice(
        "If that email matches an account, a 6-digit code is being emailed to it now. Check spam if you don't see it in a few minutes — it expires in 10 minutes and works once.",
      );
    } catch {
      setError("Could not reach the app. Try again.");
    }
    setBusy(false);
  };

  const submitForgotReset = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (newPassword.length < 6) {
      setError("The new password needs at least 6 characters.");
      return;
    }
    if (newPassword !== newConfirm) {
      setError("The two passwords do not match. Type the same password in both boxes.");
      return;
    }
    setBusy(true);
    try {
      const res = await api.resetPasswordWithCode({
        email: forgotEmail.trim(),
        code: code.trim(),
        newPassword,
        confirmPassword: newConfirm,
      });
      if (res.ok) {
        setPassword("");
        setCode("");
        setNewPassword("");
        setNewConfirm("");
        setCodeSent(false);
        setForgotDeliveryToken(null);
        goMode("signin");
        setNotice("Password changed. Sign in with your new password.");
      } else {
        setError(res.error ?? "Something went wrong. Try again.");
      }
    } catch {
      setError("Could not reach the app. Try again.");
    }
    setBusy(false);
  };

  const submitAdminRecoveryRequest = async () => {
    if (busy) return;
    setError(null);
    setNotice(null);
    setAdminDeliveryToken(null);
    setBusy(true);
    try {
      const res = await api.requestAdminRecoveryCode({});
      if (res.ok) {
        setAdminCodeSent(true);
        setAdminDeliveryToken(res.deliveryToken);
      } else {
        setError(res.error ?? "Something went wrong. Try again.");
      }
    } catch {
      setError("Could not reach the app. Try again.");
    }
    setBusy(false);
  };

  const submitAdminRecoveryReset = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (adminNewPassword.length < 6) {
      setError("The new password needs at least 6 characters.");
      return;
    }
    if (adminNewPassword !== adminNewConfirm) {
      setError("The two passwords do not match. Type the same password in both boxes.");
      return;
    }
    if (recoveryEmail.trim() !== "" && !EMAIL_PATTERN.test(recoveryEmail.trim())) {
      setError("That does not look like an email address. Check it, or clear the box to skip it.");
      return;
    }
    setBusy(true);
    try {
      const res = await api.recoverAdminPassword({
        code: adminCode.trim(),
        newPassword: adminNewPassword,
        confirmPassword: adminNewConfirm,
        email: recoveryEmail.trim() || undefined,
      });
      if (res.ok) {
        setAdminCode("");
        setAdminNewPassword("");
        setAdminNewConfirm("");
        setRecoveryEmail("");
        setAdminCodeSent(false);
        setAdminDeliveryToken(null);
        goMode("signin");
        setNotice("Admin password changed. Sign in with your new password.");
      } else {
        setError(res.error ?? "Something went wrong. Try again.");
      }
    } catch {
      setError("Could not reach the app. Try again.");
    }
    setBusy(false);
  };

  const capsWarning = capsOn ? (
    <p className="mt-1 text-xs font-semibold text-[var(--amber-tx)]" role="status">
      Caps Lock is on.
    </p>
  ) : null;
  const errorBox = error ? (
    <p role="alert" className="rounded-md border border-[var(--red-bd)] bg-[var(--red-bg)] px-3 py-2 text-sm text-[var(--red-tx)]">
      {error}
    </p>
  ) : null;
  const noticeBox = notice ? (
    <p role="status" className="rounded-md border border-[var(--green-bd)] bg-[var(--green-bg)] px-3 py-2 text-sm text-[var(--green-tx)]">
      {notice}
    </p>
  ) : null;
  // Forgot-password delivery status (launch-audit H5): "sent" and
  // "failed" are real news about a matched account's email;
  // "unknown" and "timeout" stay neutral — the token for an
  // unmatched email is a decoy, so those states must read the same
  // whether or not the address has an account.
  const forgotDeliveryBox =
    codeSent && forgotDelivery === "pending" ? (
      <p role="status" className="text-sm text-[var(--dim)]">
        Emailing your 6-digit code…
      </p>
    ) : codeSent && forgotDelivery === "sent" ? (
      <p role="status" className="rounded-md border border-[var(--green-bd)] bg-[var(--green-bg)] px-3 py-2 text-sm text-[var(--green-tx)]">
        Code emailed. Check spam too — it expires in 10 minutes and works once.
      </p>
    ) : codeSent && forgotDelivery === "failed" ? (
      <p role="alert" className="rounded-md border border-[var(--red-bd)] bg-[var(--red-bg)] px-3 py-2 text-sm text-[var(--red-tx)]">
        That code email could not be sent, so the code was cancelled. Send a new
        code below.
      </p>
    ) : codeSent && (forgotDelivery === "unknown" || forgotDelivery === "timeout") ? (
      <p role="status" className="text-sm text-[var(--dim)]">
        Still waiting on delivery confirmation. If nothing arrives in a few
        minutes, the address may not match an account — or send a new code below.
      </p>
    ) : null;
  const adminDeliveryBox =
    adminCodeSent && adminDelivery === "pending" ? (
      <p role="status" className="text-sm text-[var(--dim)]">
        Emailing your 6-digit recovery code…
      </p>
    ) : adminCodeSent && adminDelivery === "sent" ? (
      <p role="status" className="rounded-md border border-[var(--green-bd)] bg-[var(--green-bg)] px-3 py-2 text-sm text-[var(--green-tx)]">
        Recovery code emailed. Check the inbox for the admin account's email — or the
        Gmail inbox connected to this app — spam folder too. It expires in 10 minutes
        and works once.
      </p>
    ) : adminCodeSent && adminDelivery === "failed" ? (
      <p role="alert" className="rounded-md border border-[var(--red-bd)] bg-[var(--red-bg)] px-3 py-2 text-sm text-[var(--red-tx)]">
        That recovery email could not be sent, so the code was cancelled. Send a new
        code below.
      </p>
    ) : adminCodeSent && adminDelivery === "unknown" ? (
      <p role="alert" className="rounded-md border border-[var(--red-bd)] bg-[var(--red-bg)] px-3 py-2 text-sm text-[var(--red-tx)]">
        That code is no longer active. Send a new code below.
      </p>
    ) : adminCodeSent && adminDelivery === "timeout" ? (
      <p role="status" className="text-sm text-[var(--dim)]">
        The email is taking a while to confirm. If nothing arrives in a few minutes,
        send a new code below.
      </p>
    ) : null;

  return (
    <div className="flex min-h-screen items-start justify-center bg-[var(--bg)] px-4 pt-14 pb-10 text-[var(--text)] sm:items-center sm:pt-0">
      <div className="w-full max-w-sm overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] sm:max-w-md">
        {/* Test copy v2 design (ported 2026-11-20, earlier palette):
            no blue band on the sign-in card — a plain heading in the
            card body, in the app's own text color. */}
        <div className="px-5 pt-5 text-center">
          <p className="section-headline text-2xl tracking-tight">JobTicker</p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Sign in to see your jobs.
          </p>
        </div>
        <div className="px-5 py-5">
          {mode !== "forgot" && (
            <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg bg-[var(--surface2)] p-1" role="group" aria-label="Sign in or request access">
              <button
                type="button"
                aria-pressed={mode === "signin"}
                onClick={() => goMode("signin")}
                className={`rounded-md px-3 py-2 text-sm font-semibold ${mode === "signin" ? "bg-[var(--btn)] text-[var(--btn-fg)]" : "text-[var(--dim)]"}`}
              >
                Sign in
              </button>
              <button
                type="button"
                aria-pressed={mode === "request"}
                onClick={() => goMode("request")}
                className={`rounded-md px-3 py-2 text-sm font-semibold ${mode === "request" ? "bg-[var(--btn)] text-[var(--btn-fg)]" : "text-[var(--dim)]"}`}
              >
                Request access
              </button>
            </div>
          )}

          {mode === "signin" && (
            <>
              <form onSubmit={submitSignIn} className="space-y-3">
                <div>
                  <label htmlFor="signin-username" className="text-sm font-semibold">Username</label>
                  <input
                    {...FIELDS.signIn.username}
                    id="signin-username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="signin-password" className="text-sm font-semibold">Password</label>
                  <PasswordInput
                    id="signin-password"
                    value={password}
                    onChange={setPassword}
                    autoComplete="current-password"
                    onCapsLock={setCapsOn}
                  />
                  {capsWarning}
                </div>
                {errorBox}
                {noticeBox}
                <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-sm">
                  <input
                    type="checkbox"
                    checked={stayLoggedIn}
                    onChange={(e) => setStayLoggedInState(e.target.checked)}
                    className="h-5 w-5 accent-[var(--accent)]"
                  />
                  <span>
                    Stay logged in
                    <span className="block text-xs font-normal text-[var(--dim)]">
                      {stayLoggedIn
                        ? "You stay signed in on this device until you sign out."
                        : "Off: signing in lasts only until this tab or app is closed."}
                    </span>
                  </span>
                </label>
                <button type="submit" disabled={busy} className={`${btnPrimary} w-full`}>
                  {busy ? "Working…" : "Sign in to my jobs"}
                </button>
              </form>
              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => goMode("forgot")}
                  className="shrink-0 text-sm font-semibold text-[var(--accent)]"
                >
                  Forgot password?
                </button>
              </div>
            </>
          )}

          {mode === "request" &&
            (joinStep === "done" && !needsFirstAccount ? (
              <div className="space-y-3">
                <p role="status" className="rounded-md border border-[var(--green-bd)] bg-[var(--green-bg)] px-3 py-2.5 text-sm leading-relaxed text-[var(--green-tx)]">
                  {requireAdminApproval ? (
                    <>
                      <span className="font-bold">Email verified.</span> Your request is now
                      with the admin, who approves new accounts. When yours is approved,
                      sign in with the username and password you just chose — a short
                      step-by-step introduction sets up your profile on that first
                      sign-in. Nothing is created until the admin approves.
                    </>
                  ) : (
                    <>
                      <span className="font-bold">Email verified — your account is ready.</span>{" "}
                      Admin approval is off for testing, so your account was created
                      automatically. Sign in with the username and password you just
                      chose — a short step-by-step introduction sets up your profile
                      on that first sign-in.
                    </>
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setJoinStep("form");
                    setJoinCode("");
                    goMode("signin");
                  }}
                  className={`${btnSecondary} w-full`}
                >
                  Back to sign in
                </button>
              </div>
            ) : joinStep === "verify" && !needsFirstAccount ? (
              <form onSubmit={submitVerifyJoin} className="space-y-3">
                <p className="text-sm leading-relaxed">
                  <span className="font-bold">Check your email.</span>{" "}
                  <span className="text-[var(--dim)]">
                    A 6-digit verification code is being sent to {email.trim()} — the
                    status line below shows when it has actually gone out. Enter it
                    here to prove the address is yours —{" "}
                    {requireAdminApproval
                      ? "your request only reaches the admin after this step."
                      : "your account is created automatically after this step while admin approval is off for testing."}
                  </span>
                </p>
                {joinDelivery === "pending" && (
                  <p role="status" className="text-sm text-[var(--dim)]">
                    Emailing your code…
                  </p>
                )}
                {joinDelivery === "sent" && (
                  <p role="status" className="rounded-md border border-[var(--green-bd)] bg-[var(--green-bg)] px-3 py-2 text-sm text-[var(--green-tx)]">
                    Code emailed to {email.trim()} — check spam too. It expires in 15
                    minutes and works once.
                  </p>
                )}
                {joinDelivery === "failed" && (
                  <p role="alert" className="rounded-md border border-[var(--red-bd)] bg-[var(--red-bg)] px-3 py-2 text-sm text-[var(--red-tx)]">
                    That code email could not be sent, so the code was cancelled. Send a
                    new code below.
                  </p>
                )}
                {joinDelivery === "timeout" && (
                  <p role="status" className="text-sm text-[var(--dim)]">
                    The email is taking a while to confirm. If nothing arrives in a few
                    minutes, send a new code below.
                  </p>
                )}
                {noticeBox}
                <div>
                  <label htmlFor="join-verify-code" className="text-sm font-semibold">6-digit code from the email</label>
                  <input
                    {...FIELDS.verifyJoinEmail.code}
                    id="join-verify-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value)}
                    className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
                  />
                </div>
                {errorBox}
                <button type="submit" disabled={busy} className={`${btnPrimary} w-full`}>
                  {busy ? "Working…" : "Verify my email"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void resendJoinCode()}
                  className="w-full text-sm font-semibold text-[var(--accent)]"
                >
                  Send a new code
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setJoinStep("form");
                    setJoinDeliveryToken(null);
                    setError(null);
                    setNotice(null);
                  }}
                  className="w-full text-sm font-semibold text-[var(--accent)]"
                >
                  Start over with different details
                </button>
              </form>
            ) : (
              <form onSubmit={submitRequest} className="space-y-3">
                <div>
                  <label htmlFor="request-username" className="text-sm font-semibold">Username</label>
                  <input
                    {...FIELDS.requestAccess.username}
                    id="request-username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
                  />
                  <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                    {needsFirstAccount
                      ? "3-24 characters: letters and numbers only. This first account becomes the admin."
                      : "3-24 characters: letters and numbers only — no spaces or special characters."}
                  </p>
                </div>
                <div>
                  <label htmlFor="request-email" className="text-sm font-semibold">Email</label>
                  <input
                    {...FIELDS.requestAccess.email}
                    id="request-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
                  />
                  <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                    Required. A 6-digit verification code is emailed here —{" "}
                    {requireAdminApproval
                      ? "your request reaches the admin only after you enter it."
                      : "your account is created only after you enter it."}{" "}
                    Password-reset codes go here too. Nothing else is ever sent to it.
                  </p>
                </div>
                <div>
                  <label htmlFor="request-password" className="text-sm font-semibold">Password</label>
                  <PasswordInput
                    id="request-password"
                    value={password}
                    onChange={setPassword}
                    autoComplete="new-password"
                    onCapsLock={setCapsOn}
                  />
                  {capsWarning}
                  <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                    At least 6 characters. Stored only as a salted hash — nobody can read
                    it, not even the admin.
                  </p>
                </div>
                <div>
                  <label htmlFor="request-confirm-password" className="text-sm font-semibold">Confirm password</label>
                  <PasswordInput
                    id="request-confirm-password"
                    value={confirmPassword}
                    onChange={setConfirmPassword}
                    autoComplete="new-password"
                  />
                </div>
                {!needsFirstAccount && (
                  <div>
                    <label htmlFor="request-reason" className="text-sm font-semibold">Why do you want to join?</label>
                    <textarea
                      {...FIELDS.requestAccess.reason}
                      id="request-reason"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      rows={3}
                      className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
                    />
                    <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                      {requireAdminApproval
                        ? "A sentence or two. The admin reads this before approving anyone."
                        : "A sentence or two. Admin approval is off for testing, so this is kept for the record — your account is created once your email is verified."}
                    </p>
                  </div>
                )}
                {errorBox}
                {needsFirstAccount && (
                  <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-sm">
                    <input
                      type="checkbox"
                      checked={stayLoggedIn}
                      onChange={(e) => setStayLoggedInState(e.target.checked)}
                      className="h-5 w-5 accent-[var(--accent)]"
                    />
                    <span>
                      Stay logged in
                      <span className="block text-xs font-normal text-[var(--dim)]">
                        {stayLoggedIn
                          ? "You stay signed in on this device until you sign out."
                          : "Off: signing in lasts only until this tab or app is closed."}
                      </span>
                    </span>
                  </label>
                )}
                <button type="submit" disabled={busy} className={`${btnPrimary} w-full`}>
                  {busy
                    ? "Working…"
                    : needsFirstAccount
                      ? "Create the admin account and sign in"
                      : "Send my request"}
                </button>
                {!needsFirstAccount && (
                  <p className="text-xs leading-relaxed text-[var(--dim)]">
                    {requireAdminApproval
                      ? "Next step: enter the verification code we email you. After that the admin reviews your request — no account exists until they approve it."
                      : "Next step: enter the verification code we email you. After that your account is created automatically — admin approval is off for testing."}
                  </p>
                )}
              </form>
            ))}

          {mode === "forgot" && (
            <div className="space-y-3">
              <h2 className="text-base font-bold">Forgot your password?</h2>
              {!codeSent ? (
                <form onSubmit={submitForgotEmail} className="space-y-3">
                  <p className="text-sm leading-relaxed text-[var(--dim)]">
                    Enter the email address on your account. If it matches one, a
                    6-digit reset code is emailed to that address from the app's
                    connected Gmail.
                  </p>
                  <div>
                    <label htmlFor="forgot-email" className="text-sm font-semibold">Email</label>
                    <input
                      id="forgot-email"
                      type="email"
                      autoComplete="email"
                      value={forgotEmail}
                      onChange={(e) => setForgotEmail(e.target.value)}
                      className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
                    />
                  </div>
                  {errorBox}
                  <button type="submit" disabled={busy} className={`${btnPrimary} w-full`}>
                    {busy ? "Working…" : "Email me a reset code"}
                  </button>
                </form>
              ) : (
                <form onSubmit={submitForgotReset} className="space-y-3">
                  {noticeBox}
                  {forgotDeliveryBox}
                  <p className="text-sm leading-relaxed text-[var(--dim)]">
                    Code sent to {forgotEmail.trim()} — check spam too. Nothing
                    arrived after a few minutes? Send a new code below.
                  </p>
                  <div>
                    <label htmlFor="forgot-code" className="text-sm font-semibold">6-digit code from the email</label>
                    <input
                      id="forgot-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="forgot-new-password" className="text-sm font-semibold">New password</label>
                    <PasswordInput
                      id="forgot-new-password"
                      value={newPassword}
                      onChange={setNewPassword}
                      autoComplete="new-password"
                      onCapsLock={setCapsOn}
                    />
                    {capsWarning}
                  </div>
                  <div>
                    <label htmlFor="forgot-confirm-password" className="text-sm font-semibold">Confirm new password</label>
                    <PasswordInput
                      id="forgot-confirm-password"
                      value={newConfirm}
                      onChange={setNewConfirm}
                      autoComplete="new-password"
                    />
                  </div>
                  {errorBox}
                  <button type="submit" disabled={busy} className={`${btnPrimary} w-full`}>
                    {busy ? "Working…" : "Set my new password"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setCodeSent(false);
                      setForgotDeliveryToken(null);
                      setNotice(null);
                      setError(null);
                    }}
                    className="w-full text-sm font-semibold text-[var(--accent)]"
                  >
                    Send a new code instead
                  </button>
                </form>
              )}
              <div className="border-t border-[var(--border)] pt-3">
                <h3 className="text-sm font-bold">Admin account recovery</h3>
                <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                  If you're the admin, a recovery code is emailed to the address
                  on the admin account — or, when it has none, to the Gmail inbox
                  connected to this app, which is your own inbox. You do not need
                  a new account: this puts you back into the one you already have.
                </p>
                {!adminCodeSent ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={submitAdminRecoveryRequest}
                    className={`${btnSecondary} mt-3 w-full`}
                  >
                    {busy ? "Working…" : "Email a recovery code for the admin account"}
                  </button>
                ) : (
                  <form onSubmit={submitAdminRecoveryReset} className="mt-3 space-y-3">
                    {noticeBox}
                    {adminDeliveryBox}
                    <div>
                      <label htmlFor="admin-recovery-code" className="text-sm font-semibold">6-digit code from the email</label>
                      <input
                        {...FIELDS.recoverAdminPassword.code}
                        id="admin-recovery-code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        value={adminCode}
                        onChange={(e) => setAdminCode(e.target.value)}
                        className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="admin-recovery-new-password" className="text-sm font-semibold">New password</label>
                      <PasswordInput
                        id="admin-recovery-new-password"
                        value={adminNewPassword}
                        onChange={setAdminNewPassword}
                        autoComplete="new-password"
                        onCapsLock={setCapsOn}
                      />
                      {capsWarning}
                    </div>
                    <div>
                      <label htmlFor="admin-recovery-confirm-password" className="text-sm font-semibold">Confirm new password</label>
                      <PasswordInput
                        id="admin-recovery-confirm-password"
                        value={adminNewConfirm}
                        onChange={setAdminNewConfirm}
                        autoComplete="new-password"
                      />
                    </div>
                    <div>
                      <label htmlFor="admin-recovery-email" className="text-sm font-semibold">Email for next time (optional)</label>
                      <input
                        {...FIELDS.recoverAdminPassword.email}
                        id="admin-recovery-email"
                        type="email"
                        autoComplete="email"
                        value={recoveryEmail}
                        onChange={(e) => setRecoveryEmail(e.target.value)}
                        className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
                      />
                      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                        Saved on the admin account, so Forgot password can email
                        you a code directly from then on. Used for nothing else.
                      </p>
                    </div>
                    <button type="submit" disabled={busy} className={`${btnPrimary} w-full`}>
                      {busy ? "Working…" : "Set the admin password"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setAdminCodeSent(false);
                        setAdminDeliveryToken(null);
                        setNotice(null);
                        setError(null);
                      }}
                      className="w-full text-sm font-semibold text-[var(--accent)]"
                    >
                      Send a new code instead
                    </button>
                  </form>
                )}
              </div>
              <button
                type="button"
                onClick={() => goMode("signin")}
                className="text-sm font-semibold text-[var(--accent)]"
              >
                Back to sign in
              </button>
              <p className="text-xs leading-relaxed text-[var(--dim)]">
                No email on your account? Then a code has nowhere to go — ask the admin
                for help. If you are the admin, use the recovery section above.
              </p>
            </div>
          )}

          <div className="mt-4 rounded-md border border-[var(--green-bd)] bg-[var(--green-bg)] px-3 py-2.5 text-sm leading-relaxed text-[var(--green-tx)]">
            <p className="font-bold">Not tracked. Not stored by the owner.</p>
            <p className="mt-1">
              No ads, no analytics. The owner sees only account basics
              (username, email, joined date, job count) — never your password,
              resume, or notes. Full policy below.
            </p>
          </div>
          <details className="mt-4 border-t border-[var(--border)] pt-3">
            <summary className="cursor-pointer text-sm font-bold">Privacy policy</summary>
            <div className="mt-2 text-sm">
              <PrivacyPolicy />
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}

// ---------- Location lookup + pay scale + exclusions ---------------------------
// Shared by the introduction wizard and Settings: wherever a home
// location or pay scale is set, the same controls appear.
// - AddressLookup: type a street address (or city, state ZIP) and the
//   app finds the coordinates in the background (geocodeAddress →
//   OpenStreetMap Nominatim, US only); those coordinates are what
//   distances and listings are computed from. The label / latitude /
//   longitude fields stay editable as a fallback.
// - Pay scale: an Hourly | Salary toggle. Salary amounts are annual;
//   scoring always works hourly, converting at 2080 hours a year.
const SALARY_HOURS_PER_YEAR = 2080;
type PayType = "hourly" | "salary";
function toPayDisplay(hourly: number, type: PayType): number {
  return type === "salary" ? Math.round(hourly * SALARY_HOURS_PER_YEAR) : hourly;
}
function toPayHourly(display: number, type: PayType): number {
  return type === "salary"
    ? Math.round((display / SALARY_HOURS_PER_YEAR) * 100) / 100
    : display;
}

function AddressLookup({
  idPrefix,
  onFound,
}: {
  idPrefix: string;
  onFound: (r: { label: string; lat: number; lon: number }) => void;
}) {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const lookup = async () => {
    if (busy) return;
    if (address.trim().length < 3) {
      setErr("Type your address first — street, city, state, ZIP.");
      return;
    }
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.geocodeAddress({ address: address.trim() });
      if (res.ok && res.lat != null && res.lon != null && res.label) {
        onFound({ label: res.label, lat: res.lat, lon: res.lon });
        setMsg(`Found: ${res.label}. The coordinates were filled in below and are used in the background for your distances and listings.`);
      } else {
        setErr(res.error ?? "No match found for that address.");
      }
    } catch {
      setErr("The address lookup could not be reached. Try again, or pick a city preset.");
    }
    setBusy(false);
  };
  return (
    <div>
      <label className={labelCls} htmlFor={`${idPrefix}-address`}>Your address</label>
      <div className="flex gap-2">
        <input
          {...FIELDS.geocodeAddress.address}
          id={`${idPrefix}-address`}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="Street address, City, ST ZIP"
          autoComplete="street-address"
          className={inputCls}
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => void lookup()}
          aria-label="Find the coordinates for this address"
          className={`${btnSecondary} shrink-0`}
        >
          {busy ? "Finding…" : "Find coordinates"}
        </button>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
        Enter your address and the app locates the coordinates it uses in the
        background to work out distances and present your listings.
      </p>
      {msg && (
        <p className="mt-1 text-xs leading-relaxed text-[var(--green-tx)]" role="status">{msg}</p>
      )}
      {err && (
        <p className="mt-1 text-xs leading-relaxed text-[var(--red-tx)]" role="alert">{err}</p>
      )}
    </div>
  );
}

function PayTypeToggle({
  idPrefix,
  value,
  onChange,
}: {
  idPrefix: string;
  value: PayType;
  onChange: (t: PayType) => void;
}) {
  return (
    <div>
      <span className={labelCls} id={`${idPrefix}-paytype-label`}>Pay scale</span>
      <div
        role="group"
        aria-labelledby={`${idPrefix}-paytype-label`}
        className="grid grid-cols-2 gap-1 rounded-lg bg-[var(--surface2)] p-1"
      >
        {(["hourly", "salary"] as PayType[]).map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={value === t}
            onClick={() => onChange(t)}
            className={`rounded-md px-3 py-1.5 text-sm font-semibold ${value === t ? "bg-[var(--btn)] text-[var(--btn-fg)]" : "text-[var(--dim)]"}`}
          >
            {t === "hourly" ? "Hourly" : "Salary"}
          </button>
        ))}
      </div>
    </div>
  );
}

// The extra exclusions, beyond private-sector / manual-labor /
// government: job-type, pay-shape, and schedule rules a hunter can
// switch on. Keys match the profile fields exactly.
const EXTRA_EXCLUSIONS = [
  { key: "excludeContract", label: "No contract or temporary work" },
  { key: "excludePartTime", label: "Full-time only (no part-time)" },
  { key: "excludeCommission", label: "No commission-only pay" },
  { key: "excludeWeekends", label: "No weekend shifts" },
  { key: "excludeNights", label: "No night or overnight shifts" },
  { key: "excludeOnCall", label: "No on-call duties" },
  { key: "excludeDegree", label: "No degree-required jobs" },
] as const;
type ExclusionKey = (typeof EXTRA_EXCLUSIONS)[number]["key"];
type ExclusionValues = Record<ExclusionKey, boolean>;

function ExclusionChecks({
  values,
  onChange,
}: {
  values: ExclusionValues;
  onChange: (key: ExclusionKey, checked: boolean) => void;
}) {
  const checkCls = "flex min-h-9 cursor-pointer items-center gap-2.5 text-sm font-medium";
  return (
    <div className="space-y-1">
      <p className="text-sm font-semibold">More exclusions</p>
      {EXTRA_EXCLUSIONS.map((x) => (
        <label key={x.key} className={checkCls}>
          <input
            type="checkbox"
            checked={values[x.key]}
            onChange={(e) => onChange(x.key, e.target.checked)}
            className="h-5 w-5 accent-[var(--accent)]"
          />
          {x.label}
        </label>
      ))}
    </div>
  );
}

// Role suggestions across EVERY area of employment (2026-11-18):
// the criteria are not limited to any one person's fields. Tapping
// a chip adds that role to the roles list (tapping again removes
// it); typing your own is always an option — the list is a starting
// point, not a limit. The crawl hunts for whatever roles the
// profile names, in whatever industry.
const ROLE_SUGGESTION_GROUPS: { area: string; roles: string[] }[] = [
  { area: "Healthcare", roles: ["registered nurse", "nursing assistant", "medical assistant", "phlebotomist", "pharmacy technician", "dental hygienist", "physical therapist", "home health aide"] },
  { area: "Tech & IT", roles: ["software developer", "IT support specialist", "help desk technician", "data analyst", "QA tester", "systems administrator", "web developer"] },
  { area: "Trades & construction", roles: ["electrician", "plumber", "HVAC technician", "carpenter", "welder", "construction laborer", "maintenance technician"] },
  { area: "Education", roles: ["teacher", "teaching assistant", "tutor", "school counselor", "daycare worker", "librarian"] },
  { area: "Hospitality & food", roles: ["line cook", "server", "bartender", "barista", "hotel front desk", "housekeeper", "restaurant manager"] },
  { area: "Retail & sales", roles: ["retail associate", "cashier", "store manager", "sales representative", "merchandiser"] },
  { area: "Office & admin", roles: ["administrative assistant", "receptionist", "data entry clerk", "office manager", "customer service representative", "bookkeeper"] },
  { area: "Logistics & driving", roles: ["warehouse associate", "forklift operator", "delivery driver", "truck driver", "dispatcher", "shipping and receiving clerk", "inventory control"] },
  { area: "Finance & business", roles: ["accountant", "bank teller", "loan processor", "payroll clerk", "financial analyst"] },
  { area: "Creative & media", roles: ["graphic designer", "photographer", "video editor", "social media coordinator", "writer"] },
  { area: "Safety & public service", roles: ["security guard", "firefighter", "EMT", "911 dispatcher", "corrections officer"] },
  { area: "Care & services", roles: ["caregiver", "hairstylist", "massage therapist", "veterinary technician", "pet groomer"] },
  { area: "Science & engineering", roles: ["lab technician", "civil engineer", "mechanical engineer", "quality inspector", "surveyor"] },
  { area: "Outdoors & agriculture", roles: ["landscaper", "groundskeeper", "farm worker", "park ranger", "animal caretaker"] },
];

function RoleSuggestions({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  const current = value
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);
  const has = (role: string) => current.some((r) => r.toLowerCase() === role.toLowerCase());
  const toggle = (role: string) => {
    if (has(role)) {
      onChange(current.filter((r) => r.toLowerCase() !== role.toLowerCase()).join(", "));
    } else {
      onChange([...current, role].join(", "));
    }
  };
  return (
    <div className="mt-2 space-y-2">
      <p className="text-xs leading-relaxed text-[var(--dim)]">
        Any kind of work counts — tap to add roles, or type your own above. The hunt
        follows whatever this profile names.
      </p>
      {ROLE_SUGGESTION_GROUPS.map((g) => (
        <div key={g.area}>
          <p className="text-xs font-semibold text-[var(--dim)]">{g.area}</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {g.roles.map((role) => (
              <button
                key={role}
                type="button"
                aria-pressed={has(role)}
                aria-label={`${has(role) ? "Remove role" : "Add role"} ${role}`}
                onClick={() => toggle(role)}
                className={
                  has(role)
                    ? "rounded-full border border-[var(--btn)] bg-[var(--btn)] px-2.5 py-1 text-xs font-bold text-[var(--btn-fg)]"
                    : "rounded-full border border-[var(--border)] bg-[var(--chip)] px-2.5 py-1 text-xs font-medium"
                }
              >
                {role}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------- Introduction (onboarding) -------------------------------------------
// Step-by-step setup shown to a newly approved account on its first
// sign-ins: welcome, home, what you're looking for, resume, then the
// first hunt. Each step saves through the same actions Settings uses.
// The X closes it at any step WITHOUT marking onboarding done
// (launch-audit H6): only finishing — reaching the last step and
// choosing there — sets onboarded=true, so a user who closes the
// wizard by accident gets it again on their next sign-in instead of
// losing guided setup forever. The current step and every input are
// kept as a draft on this device and restored when the wizard
// reopens, so a refresh mid-wizard no longer loses progress.
// Settings → Help can reopen it ("See the introduction again"). It
// only ever edits the profile it is opened for.

const INTRO_STEP_TITLES = ["Welcome", "Your home", "Your hunt", "Your background", "First hunt"];

// The wizard draft: step + unsaved inputs, per profile, on this
// device only. It exists so closing or refreshing mid-wizard is
// recoverable; finishing the wizard clears it.
interface WizardDraft {
  step: number;
  homeLabel: string;
  homeLat: string;
  homeLon: string;
  roles: string;
  payType: PayType;
  payFloor: string;
  strongPay: string;
  maxDist: string;
  privateOnly: boolean;
  noManualLabor: boolean;
  noGovernment: boolean;
  exclusions: ExclusionValues;
  resume: string;
}
const wizardDraftKey = (profileId: number) => `jt-wizard-draft-v1:${profileId}`;
function loadWizardDraft(profileId: number): WizardDraft | null {
  try {
    const raw = window.localStorage.getItem(wizardDraftKey(profileId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WizardDraft>;
    if (typeof parsed.step !== "number" || !parsed.exclusions) return null;
    return parsed as WizardDraft;
  } catch {
    return null;
  }
}
function storeWizardDraft(profileId: number, draft: WizardDraft): void {
  try {
    window.localStorage.setItem(wizardDraftKey(profileId), JSON.stringify(draft));
  } catch {
    // Storage unavailable: the wizard still works, it just cannot
    // restore after a refresh.
  }
}
function clearWizardDraft(profileId: number): void {
  try {
    window.localStorage.removeItem(wizardDraftKey(profileId));
  } catch {
    // Nothing to clear.
  }
}

function OnboardingWizard({
  profile,
  onClose,
}: {
  profile: Profile;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  // Restore the draft (if any) once, at mount: the step and inputs
  // the user left behind, in preference to the profile's saved
  // values, which only hold the steps they already saved.
  const [draft0] = useState<WizardDraft | null>(() => loadWizardDraft(profile.id));
  const [step, setStep] = useState(draft0?.step ?? 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [homeLabel, setHomeLabel] = useState(
    draft0?.homeLabel ??
      (profile.homeLabel === "Set your location in Settings" ? "" : profile.homeLabel),
  );
  const [homeLat, setHomeLat] = useState(
    draft0?.homeLat ?? (profile.homeLat === 0 ? "" : String(profile.homeLat)),
  );
  const [homeLon, setHomeLon] = useState(
    draft0?.homeLon ?? (profile.homeLon === 0 ? "" : String(profile.homeLon)),
  );
  const [roles, setRoles] = useState(draft0?.roles ?? profile.roles);
  // Pay scale: the amounts on screen are in the chosen unit (per hour
  // or per year); they convert to hourly when saved.
  const [payType, setPayType] = useState<PayType>(
    draft0?.payType ?? (profile.payType === "salary" ? "salary" : "hourly"),
  );
  const [payFloor, setPayFloor] = useState(
    draft0?.payFloor ??
      String(toPayDisplay(profile.payFloorHourly, profile.payType === "salary" ? "salary" : "hourly")),
  );
  const [strongPay, setStrongPay] = useState(
    draft0?.strongPay ??
      String(toPayDisplay(profile.strongPayHourly, profile.payType === "salary" ? "salary" : "hourly")),
  );
  const [maxDist, setMaxDist] = useState(draft0?.maxDist ?? String(profile.maxDistanceMi));
  const [privateOnly, setPrivateOnly] = useState(draft0?.privateOnly ?? profile.privateOnly);
  const [noManualLabor, setNoManualLabor] = useState(draft0?.noManualLabor ?? profile.noManualLabor);
  const [noGovernment, setNoGovernment] = useState(draft0?.noGovernment ?? profile.noGovernment);
  const [exclusions, setExclusions] = useState<ExclusionValues>(
    draft0?.exclusions ?? {
      excludeContract: profile.excludeContract,
      excludePartTime: profile.excludePartTime,
      excludeCommission: profile.excludeCommission,
      excludeWeekends: profile.excludeWeekends,
      excludeNights: profile.excludeNights,
      excludeOnCall: profile.excludeOnCall,
      excludeDegree: profile.excludeDegree,
    },
  );
  const [resume, setResume] = useState(draft0?.resume ?? profile.resumeText);

  // Keep the draft current as the user moves and types, so a
  // refresh, a close, or a navigation away restores exactly here.
  useEffect(() => {
    storeWizardDraft(profile.id, {
      step,
      homeLabel,
      homeLat,
      homeLon,
      roles,
      payType,
      payFloor,
      strongPay,
      maxDist,
      privateOnly,
      noManualLabor,
      noGovernment,
      exclusions,
      resume,
    });
  }, [
    profile.id,
    step,
    homeLabel,
    homeLat,
    homeLon,
    roles,
    payType,
    payFloor,
    strongPay,
    maxDist,
    privateOnly,
    noManualLabor,
    noGovernment,
    exclusions,
    resume,
  ]);

  const switchPayType = (t: PayType) => {
    if (t === payType) return;
    const floor = Number(payFloor);
    const strong = Number(strongPay);
    if (Number.isFinite(floor)) setPayFloor(String(toPayDisplay(toPayHourly(floor, payType), t)));
    if (Number.isFinite(strong)) setStrongPay(String(toPayDisplay(toPayHourly(strong, payType), t)));
    setPayType(t);
  };

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] });


  const markOnboarded = async () => {
    try {
      await api.updateSettings({ profileId: profile.id, onboarded: true });
      invalidate();
    } catch {
      // Finishing must never trap anyone in the intro; the flag is
      // retried by the auto-show rule only while the profile is
      // still un-set-up, and Settings can reopen it anytime.
    }
  };

  // ✕ dismisses for now WITHOUT marking onboarding done
  // (launch-audit H6): the draft above keeps the step and inputs,
  // and because onboarded stays false the wizard offers itself
  // again on the next sign-in while the profile is still un-set-up.
  const close = () => {
    onClose();
  };

  const saveAndNext = async (save: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await save();
      invalidate();
      setStep((s) => Math.min(s + 1, INTRO_STEP_TITLES.length - 1));
    } catch (err) {
      // The server's own reason shows (launch-audit M10/M22): a
      // blank-coordinate or conflict refusal names the problem
      // instead of a generic "could not be saved".
      setError(
        err instanceof Error && err.message && !["label", "coords", "roles", "numbers"].includes(err.message)
          ? err.message
          : "That could not be saved. Check the fields above and try again.",
      );
    }
    setBusy(false);
  };

  // Optimistic concurrency (launch-audit M18): every wizard save
  // carries the profile version it loaded; each successful save
  // advances the ref to the version the server returned, so the
  // steps chain — and a save from a stale wizard is refused rather
  // than overwriting newer values.
  const versionRef = useRef(profile.version);

  const saveHome = async () => {
    // Blank coordinate boxes are NOT (0, 0) (launch-audit M22):
    // Number("") is 0, which used to sail through the range check
    // and store a home in the ocean, marking the profile set up
    // while it could never get leads.
    if (!homeLabel.trim()) throw new Error("label");
    if (homeLat.trim() === "" || homeLon.trim() === "") throw new Error("coords");
    const lat = Number(homeLat);
    const lon = Number(homeLon);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      throw new Error("coords");
    }
    if (lat === 0 && lon === 0) throw new Error("coords");
    const res = await api.updateProfile({
      profileId: profile.id,
      homeLabel: homeLabel.trim(),
      homeLat: lat,
      homeLon: lon,
      expectedVersion: versionRef.current,
    });
    versionRef.current = res.version;
  };

  const saveHunt = async () => {
    const floor = Number(payFloor);
    const strong = Number(strongPay);
    const dist = Number(maxDist);
    if (!roles.trim()) throw new Error("roles");
    if (!Number.isFinite(floor) || floor < 0 || !Number.isFinite(strong) || strong < 0 || !Number.isFinite(dist) || dist < 1 || dist > 200) {
      throw new Error("numbers");
    }
    if (toPayHourly(strong, payType) < toPayHourly(floor, payType)) {
      throw new Error("Strong pay cannot be lower than the pay floor.");
    }
    const res = await api.updateProfile({
      profileId: profile.id,
      roles: roles.trim(),
      payFloorHourly: toPayHourly(floor, payType),
      strongPayHourly: toPayHourly(strong, payType),
      payType,
      maxDistanceMi: dist,
      privateOnly,
      noManualLabor,
      noGovernment,
      ...exclusions,
      expectedVersion: versionRef.current,
    });
    versionRef.current = res.version;
  };

  const saveResume = async () => {
    // The resume step is optional, and the button says so ("Continue
    // without a resume" when the box is empty) — the save itself
    // always runs, writing whatever is in the box, empty included.
    const res = await api.updateProfile({
      profileId: profile.id,
      resumeText: resume,
      expectedVersion: versionRef.current,
    });
    versionRef.current = res.version;
  };

  const finish = async (startHunt: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    // Finishing is the ONLY path that marks onboarding done, and
    // it clears the draft — there is nothing left to resume.
    clearWizardDraft(profile.id);
    await markOnboarded();
    if (startHunt) {
      try {
        await api.refreshLeads({ profileId: profile.id });
        invalidate();
      } catch {
        // A hunt that cannot start now (one already running, or no
        // home saved) is fine — Home's Reload starts one anytime.
      }
    }
    setBusy(false);
    onClose();
  };

  const checkCls = "flex min-h-9 cursor-pointer items-center gap-2.5 text-sm font-medium";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 px-4 py-8 sm:items-center sm:py-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Introduction: set up your profile step by step"
        className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
          <div>
            <h2 className="text-lg font-bold">Getting started</h2>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              Step {step + 1} of {INTRO_STEP_TITLES.length} — {INTRO_STEP_TITLES[step]}
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Close the introduction — you can pick it up again on your next sign-in"
            className="rounded-md border border-[var(--border)] px-2.5 py-1 text-base font-bold leading-none"
          >
            ✕
          </button>
        </div>

        <div className="px-5 py-4">
          {step === 0 && (
            <div className="space-y-3 text-sm leading-relaxed">
              <p className="font-semibold">Welcome to JobTicker, {profile.name}.</p>
              <ul className="list-disc space-y-1.5 pl-5 text-[var(--dim)]">
                <li><strong className="text-[var(--text)]">Search</strong> is the direct list: jobs that match what you are qualified for, in your industries, at your criteria.</li>
                <li><strong className="text-[var(--text)]">Discovery</strong> sits under Home: picks in line with your background that pay well and/or train you up, plus fun, opportunistic finds.</li>
                <li><strong className="text-[var(--text)]">My Jobs</strong> holds only the jobs you tick Applied. The app never applies for you.</li>
              </ul>
              <p className="text-[var(--dim)]">
                Four short steps set up your hunt. Close this with the ✕ any time —
                it keeps your place and offers itself again on your next sign-in,
                and Settings → Help can reopen it too.
              </p>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-3">
              <p className="text-sm leading-relaxed text-[var(--dim)]">
                Where do you hunt from? Distances and the search area come from here.
                Type your address and the app finds the coordinates, or pick a city.
              </p>
              <AddressLookup
                idPrefix="intro"
                onFound={(r) => {
                  setHomeLabel(r.label);
                  setHomeLat(String(r.lat));
                  setHomeLon(String(r.lon));
                }}
              />
              <div>
                <label className={labelCls} htmlFor="intro-preset">Or pick a city</label>
                <select
                  id="intro-preset"
                  value={US_HOME_PRESETS.find((p) => p.label === homeLabel)?.label ?? ""}
                  onChange={(e) => {
                    const p = US_HOME_PRESETS.find((x) => x.label === e.target.value);
                    if (p) {
                      setHomeLabel(p.label);
                      setHomeLat(String(p.lat));
                      setHomeLon(String(p.lon));
                    }
                  }}
                  className={inputCls}
                >
                  <option value="">Choose…</option>
                  {US_HOME_PRESETS.map((p) => (
                    <option key={p.label} value={p.label}>{p.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls} htmlFor="intro-home-label">Home label</label>
                <input
                  {...FIELDS.updateProfile.homeLabel}
                  id="intro-home-label"
                  value={homeLabel}
                  onChange={(e) => setHomeLabel(e.target.value)}
                  placeholder="City, ST ZIP"
                  className={inputCls}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls} htmlFor="intro-home-lat">Latitude</label>
                  <input
                    {...FIELDS.updateProfile.homeLat}
                    id="intro-home-lat"
                    value={homeLat}
                    onChange={(e) => setHomeLat(e.target.value)}
                    inputMode="decimal"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="intro-home-lon">Longitude</label>
                  <input
                    {...FIELDS.updateProfile.homeLon}
                    id="intro-home-lon"
                    value={homeLon}
                    onChange={(e) => setHomeLon(e.target.value)}
                    inputMode="decimal"
                    className={inputCls}
                  />
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              <p className="text-sm leading-relaxed text-[var(--dim)]">
                What are you qualified for? Search sticks to this. You can change any of
                it later in Settings.
              </p>
              <div>
                <label className={labelCls} htmlFor="intro-roles">Roles you want (comma-separated)</label>
                <input
                  {...FIELDS.updateProfile.roles}
                  id="intro-roles"
                  value={roles}
                  onChange={(e) => setRoles(e.target.value)}
                  placeholder="Any roles, any field — e.g. registered nurse, electrician, teacher, developer"
                  className={inputCls}
                />
                <RoleSuggestions value={roles} onChange={setRoles} />
              </div>
              <PayTypeToggle idPrefix="intro" value={payType} onChange={switchPayType} />
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className={labelCls} htmlFor="intro-floor">
                    {payType === "salary" ? "Pay floor $/yr" : "Pay floor $/hr"}
                  </label>
                  <input
                    {...FIELDS.updateProfile.payFloorHourly}
                    id="intro-floor"
                    value={payFloor}
                    onChange={(e) => setPayFloor(e.target.value)}
                    inputMode="decimal"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="intro-strong">
                    {payType === "salary" ? "Strong pay $/yr" : "Strong pay $/hr"}
                  </label>
                  <input
                    {...FIELDS.updateProfile.strongPayHourly}
                    id="intro-strong"
                    value={strongPay}
                    onChange={(e) => setStrongPay(e.target.value)}
                    inputMode="decimal"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="intro-dist">Max miles</label>
                  <input
                    {...FIELDS.updateProfile.maxDistanceMi}
                    id="intro-dist"
                    value={maxDist}
                    onChange={(e) => setMaxDist(e.target.value)}
                    inputMode="numeric"
                    className={inputCls}
                  />
                </div>
              </div>
              {payType === "salary" && (
                <p className="text-xs leading-relaxed text-[var(--dim)]">
                  Salary is per year. JobTicker compares hourly and salary postings
                  against it either way.
                </p>
              )}
              <div className="space-y-1">
                <label className={checkCls}>
                  <input type="checkbox" checked={privateOnly} onChange={(e) => setPrivateOnly(e.target.checked)} />
                  Private-sector employers only
                </label>
                <label className={checkCls}>
                  <input type="checkbox" checked={noManualLabor} onChange={(e) => setNoManualLabor(e.target.checked)} />
                  No manual labor
                </label>
                <label className={checkCls}>
                  <input type="checkbox" checked={noGovernment} onChange={(e) => setNoGovernment(e.target.checked)} />
                  No government jobs
                </label>
              </div>
              <ExclusionChecks
                values={exclusions}
                onChange={(key, checked) => setExclusions((x) => ({ ...x, [key]: checked }))}
              />
            </div>
          )}

          {step === 3 && (
            <div className="space-y-3">
              <p className="text-sm leading-relaxed text-[var(--dim)]">
                Paste your resume. It powers your match scores and the Skills on your
                Home page. Optional — you can add it later in Settings, and you can
                switch it to device-only storage there too.
              </p>
              <div>
                <label className={labelCls} htmlFor="intro-resume">Your resume</label>
                <textarea
                  {...FIELDS.updateProfile.resumeText}
                  id="intro-resume"
                  value={resume}
                  onChange={(e) => setResume(e.target.value)}
                  rows={8}
                  placeholder="Paste your resume text here…"
                  className={inputCls}
                />
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-3 text-sm leading-relaxed">
              <p className="font-semibold">You are set up.</p>
              <ul className="list-disc space-y-1.5 pl-5 text-[var(--dim)]">
                <li>Home: {homeLabel || profile.homeLabel}</li>
                <li>Looking for: {roles || profile.roles}</li>
                <li>
                  ${payFloor}{payType === "salary" ? "/yr" : "/hr"} floor · ${strongPay}
                  {payType === "salary" ? "/yr" : "/hr"} strong · within {maxDist} mi
                </li>
              </ul>
              <p className="text-[var(--dim)]">
                Start the first hunt now and JobTicker goes looking for live postings
                near you. It takes a few minutes; results land in Search and Home.
              </p>
            </div>
          )}

          {error && (
            <p className="mt-3 text-sm text-[var(--red-tx)]" role="alert">
              {step === 1
                ? "Pick a city from the list, or fill in the label with a valid latitude and longitude."
                : step === 2
                  ? "Check the roles and numbers: roles need at least one entry, pay is 0 or more, and max miles is at least 1."
                  : error}
            </p>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-2">
            {step > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setStep((s) => Math.max(0, s - 1));
                }}
                className={btnSecondary}
              >
                Back
              </button>
            )}
            {step === 0 && (
              <button type="button" onClick={() => setStep(1)} className={btnPrimary}>
                Get started
              </button>
            )}
            {step === 1 && (
              <button type="button" disabled={busy} onClick={() => void saveAndNext(saveHome)} className={btnPrimary}>
                {busy ? "Saving…" : "Save and continue"}
              </button>
            )}
            {step === 2 && (
              <button type="button" disabled={busy} onClick={() => void saveAndNext(saveHunt)} className={btnPrimary}>
                {busy ? "Saving…" : "Save and continue"}
              </button>
            )}
            {step === 3 && (
              <>
                <button type="button" disabled={busy} onClick={() => void saveAndNext(saveResume)} className={btnPrimary}>
                  {busy ? "Saving…" : resume.trim() ? "Save and continue" : "Continue without a resume"}
                </button>
              </>
            )}
            {step === 4 && (
              <>
                <button type="button" disabled={busy} onClick={() => void finish(true)} className={btnPrimary}>
                  {busy ? "Starting…" : "Start my first job hunt"}
                </button>
                <button type="button" disabled={busy} onClick={() => void finish(false)} className={btnSecondary}>
                  I&apos;ll look around first
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<TabId>("home");
  // Edit mode (per owner, 2026-12-08): OFF by default and, while
  // off, the app behaves exactly as it always has — the editing
  // layer is not even mounted. Turning it on (Settings → Edit
  // mode, or the dock's More panel) mounts <EditLayer>, which adds
  // the editing sidebar on top of this same app: same screens,
  // same data, same navigation, with select-first dragging,
  // resizing, restyling, pins, and notes stored as overrides.
  const [editMode, setEditMode] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [dockExpanded, setDockExpanded] = useState(false);
  // Collapsed state (Reddit behavior, per owner): scrolling the
  // page collapses the pill to a single round Home button at the
  // bottom-left. It does NOT come back on its own — only tapping
  // that Home button restores the full Home / Search / More pill.
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const dockLastScrollYRef = useRef(0);
  // Scroll position at the moment the user tapped the collapsed
  // Home button to restore the dock: small scroll jitter right
  // after that tap must not instantly re-collapse it, so the
  // scroll handler ignores movement until the page has moved a
  // meaningful distance from the restore point.
  const dockRestoredAtYRef = useRef<number | null>(null);
  useEffect(() => {
    dockLastScrollYRef.current = window.scrollY;
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(() => {
        ticking = false;
        const y = window.scrollY;
        const dy = y - dockLastScrollYRef.current;
        dockLastScrollYRef.current = y;
        if (dockRestoredAtYRef.current !== null) {
          if (Math.abs(y - dockRestoredAtYRef.current) < 28) return;
          dockRestoredAtYRef.current = null;
        }
        // Any real scroll of the page (down or up) once away from
        // the very top collapses the dock and closes the More
        // panel with it. Scrolling back up never restores it —
        // restoring is the collapsed Home button's job alone.
        if (y > 48 && Math.abs(dy) > 6) {
          setDockCollapsed(true);
          setDockExpanded(false);
        }
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  // Command palette (Raycast-style keyboard triage): Ctrl/⌘+K
  // toggles it from anywhere in the app.
  const [paletteOpen, setPaletteOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Work history: which role is tapped open to show its duties.

  const [introPhase, setIntroPhase] = useState<"showing" | "leaving" | "done">("showing");
  const mountedAtRef = useRef(Date.now());

  const bootstrap = useQuery({
    queryKey: ["bootstrap"],
    queryFn: () => api.getBootstrap({}),
    // No polling here (launch-audit H11): the bootstrap ships the
    // full lead list, and re-downloading it every 15 s for the
    // length of a hunt — plus on every small mutation — was the
    // app's biggest bandwidth cost. The lightweight hunt-status
    // query below polls run statuses + counts instead and pulls
    // the bootstrap exactly once when a hunt finishes.
  });
  const data = bootstrap.data;
  const profile = data?.profiles.find((p) => p.id === data.activeProfileId) ?? data?.profiles[0];
  const settings = data?.settings;
  const huntInFlight = Boolean(data?.crawlRuns.some((r) => r.status === "running"));

  // Hunt watch (launch-audit H11): while any crawl run for the
  // active profile is running, poll getHuntStatus (run statuses +
  // counts only, a few hundred bytes) every 15 s. When a run that
  // was running finishes — or the lead count moves — invalidate
  // the bootstrap once so the new listings land on their own.
  const activeProfileIdForPoll = data?.activeProfileId ?? 0;
  const huntStatus = useQuery({
    queryKey: ["hunt-status", activeProfileIdForPoll],
    queryFn: () => api.getHuntStatus({ profileId: activeProfileIdForPoll }),
    enabled: Boolean(data && profile && data.signedInProfileId != null),
    refetchInterval: (query) => {
      const d = query.state.data;
      const runs = d?.runs ?? data?.crawlRuns ?? [];
      return runs.some((r) => r.status === "running") ? 15000 : false;
    },
  });
  const huntWatchRef = useRef<{ runningIds: Set<number>; leadCount: number } | null>(null);
  useEffect(() => {
    const d = huntStatus.data;
    if (!d) return;
    const runningIds = new Set(d.runs.filter((r) => r.status === "running").map((r) => r.id));
    const prev = huntWatchRef.current;
    huntWatchRef.current = { runningIds, leadCount: d.leadCount };
    if (!prev) return;
    const aRunFinished = [...prev.runningIds].some((id) => !runningIds.has(id));
    if (aRunFinished || d.leadCount !== prev.leadCount) {
      queryClient.invalidateQueries({ queryKey: ["bootstrap"] });
    }
  }, [huntStatus.data, queryClient]);

  // Color scheme: "system" is the default and follows the device.
  // Setting data-theme="system" is enough to follow live — theme.css
  // resolves it through prefers-color-scheme, which updates without a
  // reload when the device flips. Light/Dark pin the scheme explicitly.
  // Before settings load, no data-theme is set and theme.css follows
  // the system for that state too, so the intro opens in the device
  // scheme. A legacy/unknown value is treated as "system".
  useEffect(() => {
    const t = settings?.theme;
    document.documentElement.dataset.theme =
      t === "light" || t === "dark" || t === "system" ? t : "system";
  }, [settings?.theme]);
  // Keep following the system while in System mode: re-assert on device
  // scheme changes so nothing stale (e.g. a previous explicit theme on
  // the element) survives a flip.
  useEffect(() => {
    if ((settings?.theme ?? "system") !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      document.documentElement.dataset.theme = "system";
    };
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [settings?.theme]);

  // Introduction wizard: auto-opens once for a signed-in account whose
  // own profile is still un-set-up (no home set) and which has not
  // finished or closed the intro; Settings → Help can force it open
  // again. Latched open once shown so mid-wizard saves (which set the
  // home and flip the auto condition off) never unmount it.
  const [introOpen, setIntroOpen] = useState(false);
  const [introForced, setIntroForced] = useState(false);
  const [introDismissed, setIntroDismissed] = useState(false);
  useEffect(() => {
    if (
      !introOpen &&
      !introDismissed &&
      data &&
      profile &&
      settings &&
      data.signedInProfileId != null &&
      data.signedInProfileId === profile.id &&
      !settings.onboarded &&
      !profile.isOwner &&
      profile.homeLat === 0 &&
      profile.homeLon === 0
    ) {
      setIntroOpen(true);
    }
  }, [data, profile, settings, introOpen, introDismissed]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] });

  type BootstrapData = NonNullable<typeof data>;
  const trackerMutation = useMutation({
    mutationFn: async (input: { leadId: number; patch: Record<string, unknown> }) =>
      api.updateTracker({ leadId: input.leadId, ...input.patch } as never),
    // Optimistic (launch-audit H11): a tracker tick updates the
    // cached bootstrap in place instead of invalidating it and
    // re-downloading every lead. The optimistic patch mirrors the
    // server's stage/applied coupling exactly (a stage implies
    // Applied; unticking Applied clears the stage; Applied with no
    // stage reads "Applied"). A failure rolls the cache back and
    // resyncs from the server.
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: ["bootstrap"] });
      const previous = queryClient.getQueryData<BootstrapData>(["bootstrap"]);
      if (previous) {
        const patch = input.patch;
        const leads = previous.leads.map((l) => {
          if (l.id !== input.leadId) return l;
          const next = { ...l };
          if (typeof patch.notes === "string") next.notes = patch.notes;
          if (typeof patch.source === "string") next.source = patch.source as typeof next.source;
          if (typeof patch.saved === "boolean") next.saved = patch.saved;
          if (typeof patch.hidden === "boolean") next.hidden = patch.hidden;
          let applied = l.applied;
          let stage: string | null = l.stage === "" ? null : l.stage;
          if (patch.stage !== undefined) {
            stage = typeof patch.stage === "string" ? patch.stage : null;
          }
          if (typeof patch.applied === "boolean") applied = patch.applied;
          if (patch.applied === false) stage = null;
          else if (stage != null) applied = true;
          else if (applied) stage = "Applied";
          next.applied = applied;
          next.stage = stage ?? "";
          return next;
        });
        queryClient.setQueryData<BootstrapData>(["bootstrap"], { ...previous, leads });
      }
      return { previous };
    },
    onError: (_err, _input, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["bootstrap"], context.previous);
      }
      // Failed-save warning (combined build): the rollback alone
      // read as "the tap did nothing" — say plainly that the save
      // failed and nothing was stored.
      setSaveWarning(
        "That change could not be saved — it was not stored. Check your connection and try again.",
      );
      invalidate();
    },
  });
  const onTracker = (leadId: number, patch: Record<string, unknown>) => {
    // Auto-suggest similar jobs (combined build): ticking Applied
    // surfaces up to 3 similar listings from the pool — same
    // category or a shared title word, not already applied.
    if (patch.applied === true) {
      const src = (data?.leads ?? []).find((l) => l.id === leadId);
      if (src) {
        const titleWords = new Set(normTokens(src.title));
        const similar = (data?.leads ?? [])
          .filter((l) => l.id !== leadId && !l.applied && !l.hidden && !l.archived)
          .map((l) => {
            let s = 0;
            if (l.category === src.category) s += 2;
            for (const w of normTokens(l.title)) if (titleWords.has(w)) s += 1;
            if (isRemoteLead(l) === isRemoteLead(src)) s += 0.5;
            return { l, s };
          })
          .filter((x) => x.s >= 2)
          .sort((a, b) => b.s - a.s || displayScore(b.l) - displayScore(a.l))
          .slice(0, 3)
          .map((x) => x.l);
        if (similar.length > 0) setSimilarFor({ title: src.title, leads: similar });
      }
    }
    // Device-only mode: written notes go to this device's vault and
    // are never sent to the server. Other tracker fields (applied,
    // stage, source, saved, hidden) still save to the account.
    if (deviceOnly && typeof patch.notes === "string") {
      const base: VaultData = vault ?? { resumeText: profile?.resumeText ?? "", notes: {} };
      saveVault({ ...base, notes: { ...base.notes, [String(leadId)]: patch.notes } });
      const { notes: _notes, ...rest } = patch;
      if (Object.keys(rest).length === 0) return;
      trackerMutation.mutate({ leadId, patch: rest });
      return;
    }
    trackerMutation.mutate({ leadId, patch });
  };

  // Hide-with-feedback (2026-12-08): the sheet's state lives here
  // so every card and the detail view open the SAME sheet. Hide
  // buttons call requestHide; the sheet's submit / skip both go
  // through hideMutation (skip = empty reasons and note — the
  // server still records the snapshot, so the hidden listing is
  // recognised if a crawl brings it back). On success the cached
  // bootstrap is invalidated: the lead's hidden flag and the new
  // hiddenFeedback row both arrive with the refetch, and the lead
  // drops out of Search / Home / Top picks / Discovery because
  // every one of those lists already filters hidden leads out.
  const [hideTarget, setHideTarget] = useState<Lead | null>(null);
  const [hideReasons, setHideReasons] = useState<string[]>([]);
  const [hideNote, setHideNote] = useState("");
  const [hideError, setHideError] = useState<string | null>(null);
  const requestHide = (lead: Lead) => {
    setHideTarget(lead);
    setHideReasons([]);
    setHideNote("");
    setHideError(null);
  };
  const hideMutation = useMutation({
    mutationFn: async (input: { leadId: number; reasons: string[]; note: string }) =>
      api.hideLeadWithFeedback({
        leadId: input.leadId,
        reasons: input.reasons as never,
        note: input.note,
      }),
    onSuccess: () => {
      setHideTarget(null);
      setMobileDetail(false);
      invalidate();
    },
    onError: (err) =>
      setHideError(
        err instanceof Error
          ? err.message
          : "That listing could not be hidden — it was not hidden. Try again.",
      ),
  });

  const settingsMutation = useMutation({
    mutationFn: async (patch: Record<string, unknown>) => {
      if (!profile) throw new Error("no profile");
      return api.updateSettings({ profileId: profile.id, ...patch } as never);
    },
    onSuccess: invalidate,
    onError: () =>
      setSaveWarning(
        "Those settings could not be saved — they were not stored. Check your connection and try again.",
      ),
  });

  const ackMutation = useMutation({
    mutationFn: async (key: "fix" | "rule" | "stretches") => {
      if (!profile) throw new Error("no profile");
      return api.ackAttention({ profileId: profile.id, key });
    },
    onSuccess: invalidate,
  });

  const profileMutation = useMutation({
    mutationFn: async (input: { profileId: number; patch: Record<string, unknown> }) =>
      api.updateProfile({ profileId: input.profileId, ...input.patch } as never),
    onSuccess: invalidate,
    onError: () =>
      setSaveWarning(
        "That profile change could not be saved — it was not stored. Check your connection and try again.",
      ),
  });

  // Profile switching used to fail silently (launch-audit M15):
  // setActiveProfile refuses a switch to another account's profile,
  // and the mutation had no error surface, so the tap just did
  // nothing. The error now shows next to the header switcher.
  const [switchError, setSwitchError] = useState<string | null>(null);
  const switchMutation = useMutation({
    mutationFn: async (profileId: number) => api.setActiveProfile({ profileId }),
    onSuccess: () => {
      setSwitchError(null);
      invalidate();
    },
    onError: (err) => {
      setSwitchError(
        err instanceof Error
          ? err.message
          : "That profile could not be opened. You can only switch between your own profiles.",
      );
    },
  });

  const refreshMutation = useMutation({
    mutationFn: async () => {
      if (!profile) throw new Error("no profile");
      return api.refreshLeads({ profileId: profile.id });
    },
    onSuccess: invalidate,
  });

  const [comprehensiveError, setComprehensiveError] = useState<string | null>(null);
  const comprehensiveMutation = useMutation({
    mutationFn: async () => {
      if (!profile) throw new Error("no profile");
      return api.runComprehensiveCrawl({ profileId: profile.id });
    },
    onSuccess: () => {
      setComprehensiveError(null);
      invalidate();
    },
    onError: (err) =>
      setComprehensiveError(
        err instanceof Error ? err.message : "The comprehensive crawl could not be started.",
      ),
  });

  // First-hunt guarantee: a signed-in profile that is set up (home
  // saved) but has never had a crawl run and still has no listings
  // gets its first hunt started on its own. Until now the first hunt
  // only ever started from the introduction wizard's final step —
  // and the wizard never opens once a home is set — so a profile set
  // up any other way (criteria saved in Settings, or set up for the
  // person) sat at "0 of 0 jobs" forever unless someone thought to
  // tap Reload. The server records the run the moment it starts, so
  // once a run exists this never fires again for that profile; the
  // ref only stops a double-start inside one page session.
  //
  // Launch-audit fix (C1): a FAILED run no longer counts as "the
  // first hunt happened". The old guard fired only when there were
  // zero runs at all, so one failed start (or one stranded run,
  // closed as failed by the server cleanup) permanently disarmed
  // the guarantee and the profile sat at 0 of 0 with no recovery.
  // Now the hunt (re)starts whenever the profile has no listings
  // and no run that is running or has ever finished — a done run,
  // even an empty one, still counts as a completed first hunt and
  // never refires. The admin may start it for any profile they are
  // viewing (their extra hunt profiles are not their sign-in
  // profile); anyone else only for their own.
  const autoHuntTriedRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!data || !profile) return;
    if (!data.isAdmin && data.signedInProfileId !== profile.id) return;
    if (profile.homeLat === 0 && profile.homeLon === 0) return;
    if (data.leads.length > 0) return;
    if (data.crawlRuns.some((r) => r.status === "running" || r.status === "done")) return;
    if (autoHuntTriedRef.current.has(profile.id)) return;
    autoHuntTriedRef.current.add(profile.id);
    refreshMutation.mutate();
    // refreshMutation is stable enough for this one-shot latch; the
    // guard fields above are the real dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, profile]);

  // On-open automation, once per profile per page session:
  // (1) cheap link check (crawl-methods upgrade, 2026-12-08) —
  // bare conditional HTTP checks on posting links that flag
  // probably-closed listings for a priority recheck inside the
  // next crawl and remove nothing; (2) auto-refresh — when the
  // profile has listings but its newest finished hunt is over an
  // hour old (or it has none), check for new leads. There is NO
  // separate recheck on open anymore (per owner, 2026-12-08:
  // rechecking "should just automatically happen with every
  // crawl"): the stale-listing recheck and the archived-listing
  // restore check are built-in phases of every crawl run, and
  // the only on-demand recheck is the quiet master button in
  // Settings → Crawl rules. The scheduled hunts still run on
  // their own; this only covers the moment the app is opened.
  const openAutomationRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!data || !profile || data.signedInUsername == null) return;
    if (openAutomationRef.current.has(profile.id)) return;
    openAutomationRef.current.add(profile.id);
    const pid = profile.id;
    const snapshot = data;
    void (async () => {
      try {
        const flags = await api.checkClosureFlags({ profileId: pid });
        if (flags.flagged > 0) invalidate();
      } catch {
        // The link check is housekeeping; a failure never blocks the app.
      }
      if (snapshot.leads.length > 0) {
        const newest = snapshot.crawlRuns
          .filter((r) => r.status === "done" || r.status === "running")
          .map((r) => new Date(r.startedAt).getTime())
          .filter((t) => Number.isFinite(t));
        const lastRun = newest.length > 0 ? Math.max(...newest) : 0;
        if (Date.now() - lastRun > 60 * 60 * 1000) {
          refreshMutation.mutate();
        }
      }
    })();
    // One-shot per profile per session; the ref is the guard.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, profile]);

  // Mark-as-seen (launch-audit M6): opening the Search list marks
  // the profile's new leads as seen on the server, so the bell
  // badge counts only what arrived since the user last looked —
  // not every lead ever flagged new.
  const markSeenMutation = useMutation({
    mutationFn: async (profileId: number) => api.markLeadsSeen({ profileId }),
    onSuccess: invalidate,
  });
  const seenMarkRef = useRef<string>("");

  const dismissMutation = useMutation({    mutationFn: async (keys: string[]) => {
      if (!profile) throw new Error("no profile");
      // The server takes at most 300 keys per call, so send in
      // batches — Clear all has to work no matter how many
      // notifications are open.
      for (let i = 0; i < keys.length; i += 250) {
        await api.dismissNotifications({
          profileId: profile.id,
          keys: keys.slice(i, i + 250),
        });
      }
      return { ok: true as const };
    },
    onSuccess: invalidate,
  });

  // --- Device-only vault (resume + tracker notes on this device only) ---
  const profileIdForVault = profile?.id ?? 0;
  const [deviceOnly, setDeviceOnlyState] = useState(false);
  const [vault, setVault] = useState<VaultData | null>(null);
  useEffect(() => {
    if (!profileIdForVault) return;
    setDeviceOnlyState(loadDeviceOnly(profileIdForVault));
    setVault(loadVault(profileIdForVault));
  }, [profileIdForVault]);
  const saveVault = (next: VaultData) => {
    setVault(next);
    if (profileIdForVault) storeVault(profileIdForVault, next);
  };
  const clearVault = () => {
    setVault(null);
    if (profileIdForVault) {
      try {
        window.localStorage.removeItem(vaultKey(profileIdForVault));
      } catch {
        // Storage unavailable: the in-memory copy is already cleared.
      }
    }
  };
  const setDeviceOnly = (on: boolean) => {
    setDeviceOnlyState(on);
    if (profileIdForVault) storeDeviceOnly(profileIdForVault, on);
  };
  // The profile the UI reads: in device-only mode the resume comes
  // from this device, never from the server copy (which is cleared).
  const effProfile = useMemo<Profile | undefined>(
    () =>
      profile && deviceOnly && vault
        ? { ...profile, resumeText: vault.resumeText }
        : profile,
    [profile, deviceOnly, vault],
  );
  // Turn device-only on (launch-audit M17): copy the server's
  // current resume and notes into this device's vault, purge them
  // from the server, and flip the flag ONLY after the purge has
  // confirmed — the old order set the flag first with no error
  // handling, so a failed purge left the UI claiming "only on this
  // device" while the server copy still existed. A purge failure
  // throws to the caller (PrivacyControls shows it) and the flag
  // stays off.
  const enableDeviceOnly = async () => {
    if (!profile || !data) return;
    const current: VaultData = vault ?? { resumeText: "", notes: {} };
    const the admin: VaultData = {
      resumeText: current.resumeText || profile.resumeText,
      notes: { ...current.notes },
    };
    for (const l of data.leads) {
      if (l.notes && the admin.notes[String(l.id)] === undefined) {
        the admin.notes[String(l.id)] = l.notes;
      }
    }
    saveVault(the admin);
    await api.purgeSensitiveFromServer({ profileId: profile.id });
    setDeviceOnly(true);
    invalidate();
  };
  // Turn it back off (launch-audit M17): ONE server action writes
  // the resume and every note back and clears the device-only flag
  // together, so a failure cannot strand a half-restored copy; only
  // after it confirms is the local vault cleared and the flag
  // flipped here.
  const disableDeviceOnly = async () => {
    if (!profile) return;
    const current: VaultData = vault ?? { resumeText: "", notes: {} };
    await api.restoreSensitiveToServer({
      profileId: profile.id,
      resumeText: current.resumeText,
      notes: Object.entries(current.notes).map(([leadId, notes]) => ({
        leadId: Number(leadId),
        notes,
      })),
    });
    clearVault();
    setDeviceOnly(false);
    invalidate();
  };

  // Search/filter state. The inputs (qInput / qLocInput) update on
  // every keystroke; the query the filter actually runs on (q /
  // qLoc) follows ~150 ms after typing stops (combined build:
  // debounced input, index built once — see buildSearchIndex).
  const [q, setQ] = useState("");
  const [qLoc, setQLoc] = useState("");
  const [qInput, setQInput] = useState("");
  const [qLocInput, setQLocInput] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setQ(qInput), 150);
    return () => window.clearTimeout(t);
  }, [qInput]);
  useEffect(() => {
    const t = window.setTimeout(() => setQLoc(qLocInput), 150);
    return () => window.clearTimeout(t);
  }, [qLocInput]);
  const [fRemote, setFRemote] = useState(false);
  useEffect(() => {
    setFRemote(false);
  }, [profile?.id]);
  // Search views (per owner, 2026-12-08, revised later the same
  // day: "Just because the jobs don't fit doesn't mean I'm not
  // interested in them" — the criteria are preferences, not a gate
  // on interest):
  //   "all"        — the DEFAULT list: every listing in the
  //                  reserve, matching ones first, then the rest;
  //                  each outside-settings card carries a plain
  //                  note of why it sits outside the settings.
  //                  No listing is hidden from this view merely
  //                  for missing a criterion.
  //   "matching"   — optional filter: listings that fit the
  //                  profile's hunt settings AND are verified
  //                  (saved/applied always stay visible).
  //   "outside"    — optional filter: listings outside the
  //                  profile's saved hunt settings.
  //   "unverified" — optional filter: listings that fit the
  //                  settings but are unverified / job-board-only.
  //   "saved"      — optional filter: the user's saved listings.
  // The switcher stays as optional filters with counts on the
  // tabs. Filtering rules and protections are unchanged — this is
  // presentation only.
  const [searchView, setSearchView] = useState<"all" | "matching" | "outside" | "unverified" | "saved">("all");
  // Failed-save warning (combined build): any save that fails
  // surfaces here instead of silently pretending it worked.
  const [saveWarning, setSaveWarning] = useState<string | null>(null);
  // Auto-suggest similar jobs (combined build): set when a job is
  // marked Applied, cleared on dismiss or the next apply.
  const [similarFor, setSimilarFor] = useState<{ title: string; leads: Lead[] } | null>(null);
  const [fCat, setFCat] = useState("");
  const [fDist, setFDist] = useState("");
  const [fPay, setFPay] = useState("");
  const [fPayType, setFPayType] = useState("");
  const [fMinPay, setFMinPay] = useState("");
  const [fBand, setFBand] = useState("");
  const [fRev, setFRev] = useState("");
  const [fVer, setFVer] = useState("");
  const [sort, setSort] = useState("match");
  // My Jobs has its own sort, separate from Search Jobs.
  // Default is Date found — newest first, because newer listings
  // generate better results and the user asked for it to be prominent.
  const [listSort, setListSort] = useState("posted-newest");
  // Search filters stay tucked behind one tap — hurried users see the
  // search bar and the jobs first, not nine dropdowns.
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Search form collapse (per user follow-up, 2026-11-19: "The
  // search and filters now cover the listings. They both need to
  // collapse."): the What/Where form starts COLLAPSED, exactly like
  // the filters — the controls bar on Search is just the two toggle
  // buttons, the Remote pill, the page-size picker, and one status
  // line, so the listings below are never covered. Opening either
  // panel is one tap on its toggle; scrolling down the page
  // collapses both again automatically.
  const [searchOpen, setSearchOpen] = useState(false);
  const [discoverySort, setDiscoverySort] = useState("match");
  // Cached-reserve page size (see PageSizeControl): how many
  // listings any list puts on screen at once — 15, 30, or 50,
  // chosen by the user and remembered on this device. Every list
  // below pages from the reserve in batches of this size, loaded
  // only by scrolling.
  const [pageSize, setPageSizeState] = useState<number>(() => storedPageSize());
  const setPageSize = (n: number) => {
    setPageSizeState(n);
    try {
      window.localStorage.setItem(PAGE_SIZE_KEY, String(n));
    } catch {
      // Storage unavailable: the choice lasts for this visit only.
    }
  };
  // One-scroll layout (per user, 2026-11-19: "One scroll only, the
  // page scrolls"): listings are the LAST thing on their page in a
  // framed panel that grows with its content — it never scrolls
  // inside itself. The search / filter controls above the listings
  // are NOT sticky either: they scroll away with the page as you
  // go down and come back when you scroll back up, so nothing
  // ever sits fixed over the listings. There is exactly one
  // scroller on the page, so a finger anywhere grabs the page.
  const headerRef = useRef<HTMLElement | null>(null);
  const lastScrollYRef = useRef(0);
  useEffect(() => {
    lastScrollYRef.current = window.scrollY;
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(() => {
        ticking = false;
        const y = window.scrollY;
        const dy = y - lastScrollYRef.current;
        lastScrollYRef.current = y;
        // Browsing listings collapses any open search / filter
        // panel: once the user is scrolling jobs down the page,
        // the panels get out of the way on their own. Scrolling
        // back up to the top brings the controls back into view
        // with the page — nothing stays fixed over the listings.
        if (y > 24 && dy > 0) {
          setSearchOpen(false);
          setFiltersOpen(false);
        }
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [tab]);
  // Anchor for the Search detail block used by jumps (notification
  // taps) whose job is not among the visible results.
  const searchDetailRef = useRef<HTMLDivElement | null>(null);

  // Which job is open in the detail pane (staged reveal).
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);

  const leads = useMemo(() => {
    const base = data?.leads ?? [];
    if (!deviceOnly || !vault) return base;
    // Device-only mode: each lead's written note comes from this
    // device's vault; the server copy was cleared and stays empty.
    return base.map((l) =>
      vault.notes[String(l.id)] !== undefined ? { ...l, notes: vault.notes[String(l.id)] ?? "" } : l,
    );
  }, [data, deviceOnly, vault]);
  const visible = useMemo(() => leads.filter((l) => !l.hidden && !l.archived), [leads]);
  // Archived leads stay out of every list here: they come back
  // only when a recheck — the automatic phase inside every crawl,
  // or the master recheck in Settings — confirms the posting is
  // still valid (per owner, 2026-12-08). No panel lists them.
  // Main leads follow the profile's criteria. Discovery-flagged leads are
  // exploration-only and are kept out of Search Jobs, suggestions, and
  // the headline counts so they never masquerade as matches.
  const mainVisible = useMemo(() => visible.filter((l) => !l.isDiscovery), [visible]);

  const stats = useMemo(() => {
    if (!profile) return null;
    return {
      total: mainVisible.length,
      verified: mainVisible.filter((l) => l.verified).length,
      confirmed: mainVisible.filter((l) => l.recheckStatus === "confirmed").length,
      check: mainVisible.filter((l) => l.recheckStatus !== "confirmed").length,
      strongPay: mainVisible.filter((l) => payTier(l, profile) === "strong").length,
      within10: mainVisible.filter((l) => l.distanceMi <= 10).length,
      applied: mainVisible.filter((l) => l.applied).length,
      interviews: mainVisible.filter((l) =>
        ["First Interview", "Second Interview", "Third Interview"].includes(l.stage) && l.applied,
      ).length,
      offers: mainVisible.filter((l) => ["Offer", "Accepted"].includes(l.stage) && l.applied).length,
      saved: mainVisible.filter((l) => l.saved).length,
    };
  }, [mainVisible, profile]);

  // Search index (combined build): built ONCE per lead list and
  // reused for every keystroke — never rebuilt inside the filter.
  const searchIndex = useMemo(() => buildSearchIndex(mainVisible), [mainVisible]);

  const filtered = useMemo(() => {
    if (!profile || !settings) return [];
    let arr = mainVisible;
    if (settings.maxDistance != null)
      arr = arr.filter((l) => isRemoteLead(l) || l.distanceMi <= (settings.maxDistance ?? Infinity));
    if (settings.hideApplied) arr = arr.filter((l) => !l.applied);
    if (q.trim()) {
      arr = arr.filter((l) => searchMatches(q, searchIndex.get(l.id)));
    }
    if (qLoc.trim()) {
      arr = arr.filter((l) => locationMatches(qLoc, searchIndex.get(l.id)));
    }
    if (fRemote) arr = arr.filter((l) => isRemoteLead(l));
    if (fCat) arr = arr.filter((l) => l.category === fCat);
    if (fDist) arr = arr.filter((l) => l.distanceMi <= Number(fDist));
    if (fPay) arr = arr.filter((l) => payTier(l, profile) === fPay);
    if (fPayType) arr = arr.filter((l) => l.payType === fPayType);
    if (fMinPay) arr = arr.filter((l) => (l.hourlyLow ?? -1) >= Number(fMinPay));
    if (fBand) arr = arr.filter((l) => l.band === fBand);
    if (fRev === "has") arr = arr.filter((l) => l.rating != null);
    else if (fRev) arr = arr.filter((l) => (l.rating ?? -1) >= Number(fRev));
    if (fVer === "true") arr = arr.filter((l) => l.verified);
    if (fVer === "false") arr = arr.filter((l) => !l.verified);
    return sortLeads(arr, sort);
  }, [mainVisible, settings, profile, q, qLoc, fRemote, searchIndex, fCat, fDist, fPay, fPayType, fMinPay, fBand, fRev, fVer, sort]);

  // Profile-settings filter (per user, 2026-11-19: "These settings
  // didn't apply to the search filter"): the manual filters above
  // are only half of Search — the active profile's saved hunt
  // settings (role levels / below-same-above, pay floor, distance,
  // and every exclusion) apply to the whole cached reserve too, so
  // a settings change reshapes the list the user already has, not
  // just the next hunt. Listings the user applied to or saved are
  // exempt: they always stay visible, exactly as a criteria change
  // on the server never demotes them either.
  //
  // Search views (per owner, 2026-12-08): these groups partition
  // the filtered reserve for the OPTIONAL filter views behind the
  // view switcher — "outside" (outside the hunt settings) and
  // "unverified" (fits the settings but unverified /
  // job-board-only) — each with its count quietly on its tab. A
  // listing that is both outside AND unverified sits in "outside"
  // only. The DEFAULT view is "all" (see allFiltered below): it
  // keeps nothing out for fit, it only orders matching first.
  // The manual filters (including the Verified filter) apply
  // first, inside `filtered`, and the partition runs on what
  // they leave.
  const outsideHidden = useMemo(() => {
    if (!profile) return [] as Lead[];
    const out: Lead[] = [];
    for (const l of filtered) {
      if (l.applied || l.saved) continue;
      if (profileCriteriaViolations(l, profile).length > 0) out.push(l);
    }
    return out;
  }, [filtered, profile]);
  const criteriaFiltered = useMemo(() => {
    if (outsideHidden.length === 0) return filtered;
    const hiddenIds = new Set(outsideHidden.map((l) => l.id));
    return filtered.filter((l) => !hiddenIds.has(l.id));
  }, [filtered, outsideHidden]);
  const unverifiedHidden = useMemo(
    () => criteriaFiltered.filter((l) => !l.verified && !l.applied && !l.saved),
    [criteriaFiltered],
  );
  const matchingFiltered = useMemo(
    () => criteriaFiltered.filter((l) => l.verified || l.applied || l.saved),
    [criteriaFiltered],
  );
  // Saved view (per owner, 2026-12-08: "There needs to be an
  // option to save listings"): every listing the user saved with
  // a card's Save button, collected in one place. It reads from
  // the same manual-filter pipeline, so search/filters still
  // narrow it, and a saved listing ALSO stays in Matching —
  // saved jobs always stay visible, and a recheck or crawl never
  // removes one (the protection lives server-side in
  // applyCrawlPayload; this view changes no filtering behavior).
  const savedFiltered = useMemo(() => filtered.filter((l) => l.saved), [filtered]);
  // The All view (default, per owner 2026-12-08): the whole
  // filtered reserve with NOTHING kept out for fit — matching
  // listings first (in the current sort order), then unverified
  // ones that fit, then outside-settings ones. A stable partition
  // of `filtered`, so the chosen sort still orders each group.
  const allFiltered = useMemo(() => {
    const matchingIds = new Set(matchingFiltered.map((l) => l.id));
    const unverifiedIds = new Set(unverifiedHidden.map((l) => l.id));
    const group = (l: Lead) => (matchingIds.has(l.id) ? 0 : unverifiedIds.has(l.id) ? 1 : 2);
    return filtered
      .map((l, i) => ({ l, i }))
      .sort((a, b) => group(a.l) - group(b.l) || a.i - b.i)
      .map((x) => x.l);
  }, [filtered, matchingFiltered, unverifiedHidden]);
  const displayFiltered = useMemo(() => {
    if (searchView === "outside") return outsideHidden;
    if (searchView === "unverified") return unverifiedHidden;
    if (searchView === "saved") return savedFiltered;
    if (searchView === "matching") return matchingFiltered;
    return allFiltered;
  }, [searchView, outsideHidden, unverifiedHidden, savedFiltered, matchingFiltered, allFiltered]);

  const selected = useMemo(
    // A hidden APPLIED lead opened from My Jobs must still resolve
    // (hide-with-feedback rule: hidden tracked leads stay in My
    // Jobs), so the lookup runs over every lead, not just the
    // visible (unhidden) ones.
    () => leads.find((l) => l.id === selectedId) ?? displayFiltered[0] ?? null,
    [leads, displayFiltered, selectedId],
  );

  const categories = useMemo(
    () => [...new Set(mainVisible.map((l) => l.category))].sort(),
    [mainVisible],
  );

  const allNewLeads = useMemo(() => mainVisible.filter((l) => l.isNew), [mainVisible]);
  // Alerts are only new listings that actually match the ACTIVE
  // profile's own criteria: inside its distance limit, pay at/above
  // its floor or not listed (so it can be checked), and not hidden.
  // Stretch new leads are counted separately in the feed so they do
  // not masquerade as matches. The same rule for every profile.
  const newLeads = useMemo(() => {
    if (!profile) return allNewLeads;
    // The same profile-settings check Search applies (see
    // profileCriteriaViolations): a new listing outside the saved
    // hunt settings — level, floor, distance, or an exclusion —
    // is not counted as a criteria match here either.
    return sortLeads(
      allNewLeads.filter((l) => passesProfileCriteria(l, profile)),
      "match",
    );
  }, [allNewLeads, profile]);
  // Opening Search marks the new leads seen (launch-audit M6):
  // once per batch of new leads (keyed by profile + newest lead
  // id), so the badge and the New chips mean "arrived since you
  // last looked at the list".
  useEffect(() => {
    if (tab !== "search" || !profile || newLeads.length === 0) return;
    const key = `${profile.id}:${Math.max(...newLeads.map((l) => l.id))}`;
    if (seenMarkRef.current === key) return;
    seenMarkRef.current = key;
    markSeenMutation.mutate(profile.id);
    // markSeenMutation is stable; the guard fields are the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, profile, newLeads]);

  // Discovery feed: ONLY flagged Discovery picks — never Search
  // results. Search holds the criteria matches (isDiscovery=false);
  // Discovery holds what the crawl found for exploration regardless
  // of role, pay, or distance (isDiscovery=true). Mixing the two —
  // the old pool padded Discovery with ordinary Search leftovers —
  // made Discovery show jobs that were already in Search, which is
  // exactly the inaccuracy the owner called out. One content rule
  // still applies: no technically advanced / specialist picks (see
  // isTooTechnicalForDiscovery). Order follows the flavour chips
  // (test copy design): All = best match first; High pay, Closest,
  // and Newest reorder the whole pool; Fun / Gig filter below.
  const discoveryPool = useMemo(() => {
    if (!profile) return [] as Lead[];
    const pool = visible.filter((l) => l.isDiscovery && !isTooTechnicalForDiscovery(l));
    if (discoverySort === "nearest") {
      return pool.sort(
        (a, b) => a.distanceMi - b.distanceMi || b.matchScore - a.matchScore || b.id - a.id,
      );
    }
    if (discoverySort === "highpay") {
      return pool.sort(
        (a, b) => (b.hourlyLow ?? 0) - (a.hourlyLow ?? 0) || b.matchScore - a.matchScore || b.id - a.id,
      );
    }
    return sortDiscovery(pool, discoverySort, profile);
  }, [visible, profile, discoverySort]);
  // Top picks (test copy design): the best criteria matches for
  // this profile, shown on Home directly above the Discovery feed —
  // Search leads only (never Discovery picks), best match first,
  // top 3, exactly as the test copy shows them.
  const topPicks = useMemo(() => {
    if (!profile) return [] as Lead[];
    return visible
      .filter((l) => !l.isDiscovery && passesProfileCriteria(l, profile))
      .sort(
        (a, b) =>
          b.matchScore - a.matchScore ||
          (b.hourlyLow ?? 0) - (a.hourlyLow ?? 0) ||
          a.distanceMi - b.distanceMi,
      )
      .slice(0, 3);
  }, [visible, profile]);
  // A flavour chip (Fun / Gig) is a filter as well as an order:
  // only picks that actually carry that flavour tag are shown, so
  // an unrelated job is never presented under a flavour heading.
  // All / High pay / Closest / Newest keep the whole pool.
  const discoveryFlavourSort: DiscoveryFlavour | null =
    discoverySort === "fun" || discoverySort === "gig"
      ? (discoverySort as DiscoveryFlavour)
      : null;
  const discoveryLeads = useMemo(() => {
    if (!discoveryFlavourSort) return discoveryPool;
    return discoveryPool.filter((l) => discoveryFlavours(l).includes(discoveryFlavourSort));
  }, [discoveryPool, discoveryFlavourSort]);

  // Intro timing: hold the intro until the homepage data is ready and
  // it has been up for a brief minimum, then fade it out. The homepage
  // renders underneath during the fade.
  const dataReady = Boolean(!bootstrap.isPending && data && profile && settings && stats);
  useEffect(() => {
    if (!dataReady || introPhase !== "showing") return;
    const wait = Math.max(0, 750 - (Date.now() - mountedAtRef.current));
    const t = window.setTimeout(() => setIntroPhase("leaving"), wait);
    return () => window.clearTimeout(t);
  }, [dataReady, introPhase]);
  useEffect(() => {
    if (introPhase !== "leaving") return;
    const t = window.setTimeout(() => setIntroPhase("done"), 320);
    return () => window.clearTimeout(t);
  }, [introPhase]);

  // Cached-reserve paging for Search and My Jobs: both lists read
  // straight from the reserve the bootstrap already loaded (never
  // copied, never re-fetched to show more) and render only
  // pageSize cards at a time. More appear ONLY by scrolling the
  // page down, when the bottom sentinel scrolls into view. There
  // is no Show more button: page scrolling is the loader.
  const [searchWindow, setSearchWindow] = useState<number>(() => storedPageSize());
  useEffect(() => {
    setSearchWindow(pageSize);
  }, [profile?.id, q, qLoc, fCat, fDist, fPay, fPayType, fMinPay, fBand, fRev, fVer, sort, fRemote, searchView, pageSize]);
  const windowedFiltered = displayFiltered.slice(0, searchWindow);
  const searchHasMore = searchWindow < displayFiltered.length;
  const searchSentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (tab !== "search" || !searchHasMore) return;
    const el = searchSentinelRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSearchWindow((w) => Math.min(w + pageSize, displayFiltered.length));
        }
      },
      { root: null, rootMargin: "480px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [tab, searchHasMore, searchWindow, displayFiltered.length, pageSize]);
  // My Jobs gets the same reserve paging, loaded by page scroll.
  // Hide-with-feedback rule (2026-12-08): My Jobs is the tracker —
  // a hidden lead that is applied STAYS here, so the applied list
  // is built from every non-archived lead, hidden ones included,
  // unlike Search / Home / Top picks / Discovery, which all read
  // `visible` (hidden leads excluded).
  const appliedLeadsAll = useMemo(
    () => leads.filter((l) => l.applied && !l.archived),
    [leads],
  );
  const appliedTotal = appliedLeadsAll.length;
  const [listWindow, setListWindow] = useState<number>(() => storedPageSize());
  useEffect(() => {
    setListWindow(pageSize);
  }, [profile?.id, pageSize, listSort]);
  const listHasMore = listWindow < appliedTotal;
  const listSentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (tab !== "list" || !listHasMore) return;
    const el = listSentinelRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setListWindow((w) => Math.min(w + pageSize, appliedTotal));
        }
      },
      { root: null, rootMargin: "480px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [tab, listHasMore, listWindow, appliedTotal, pageSize]);

  // When a jump (a notification tap) opens a job in Search, its
  // detail block sits at the top of the results — scroll it into
  // view so the tap visibly lands somewhere. In-list taps open
  // inline under their own card and never mount that block, so
  // this stays a no-op for them.
  useEffect(() => {
    if (mobileDetail && tab === "search") {
      searchDetailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [mobileDetail, selectedId, tab]);

  if (!data || !profile || !settings || !stats) {
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <IntroScreen
          leaving={false}
          error={
            bootstrap.isError
              ? `Could not load your job hunt: ${String(bootstrap.error)}. Close and reopen the app to try again.`
              : undefined
          }
        />
      </div>
    );
  }

  // Sign-in gate: signed out, the app shows only the sign-in screen.
  // The bootstrap behind it serves just the blank default template,
  // so no profile data is exposed here either.
  if (data.signedInUsername == null) {
    return (
      <div>
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        {introPhase !== "done" && <IntroScreen leaving={introPhase === "leaving"} />}
        <SignInScreen
          needsFirstAccount={data.needsFirstAccount}
          requireAdminApproval={data.requireAdminApproval}
          onSignedIn={() => queryClient.invalidateQueries({ queryKey: ["bootstrap"] })}
        />
      </div>
    );
  }

  // Opening a listing: the detail renders inline, directly under
  // the tapped card, in whichever list the card sits in (Search
  // results, the Home Discovery feed, My Jobs). It is never gated
  // on the lead belonging to some other list — that guard, plus
  // rendering the detail at the top of the list out of sight, is
  // what made taps look dead.
  const openLead = (lead: Lead) => {
    // Tapping the already-open job's card again closes its detail,
    // so a tap always visibly does something.
    if (mobileDetail && selectedId === lead.id) {
      setMobileDetail(false);
      return;
    }
    setSelectedId(lead.id);
    setMobileDetail(true);
  };
  // Notification taps jump to Search, where the detail block at the
  // top of the results shows the opened job and scrolls into view.
  // A jump always opens — it never toggles shut.
  const openLeadFromHome = (lead: Lead) => {
    // A jump lands on the All view (per owner, 2026-12-08): every
    // listing lives there, matching first, so the list shows the
    // job whatever its fit — outside-settings and unverified jobs
    // included, never routed away to a side view.
    setSearchView("all");
    setSelectedId(lead.id);
    setMobileDetail(true);
    setTab("search");
  };
  // Discovery lives on Home, underneath everything: its picks open
  // inline right there on Home (selected resolves from all visible
  // leads).
  const openLeadFromDiscovery = (lead: Lead) => openLead(lead);

  const goTab = (id: TabId) => {
    setTab(id);
    setNotifOpen(false);
  };

  // Collapsed-dock tap (per owner): tapping the lone Home button
  // restores the full Home / Search / More pill, and — when the
  // user is not already on Home — also takes them Home. The
  // restore point is remembered so the scroll handler does not
  // instantly re-collapse the dock from leftover scroll momentum.
  const restoreDock = () => {
    dockRestoredAtYRef.current = window.scrollY;
    dockLastScrollYRef.current = window.scrollY;
    setDockCollapsed(false);
    if (tab !== "home") goTab("home");
  };

  // Notifications are news, not a to-do list: anything the user has
  // closed out (dismissed keys saved on their account) never shows
  // again, and the badge counts only what is still open.
  const dismissedNotifs = settings.dismissedNotifications;
  const visibleNotifLeads = newLeads.filter((l) => !dismissedNotifs.includes(`lead:${l.id}`));
  const visibleNotifJoins = data.joinRequests.filter(
    (r) => r.status === "pending" && !dismissedNotifs.includes(`join:${r.id}`),
  );
  const visibleNotifRuns = data.crawlRuns.filter((r) => !dismissedNotifs.includes(`run:${r.id}`));
  // The badge counts only listings found within the last 7 days
  // (launch-audit M6): a lead flagged new weeks ago and never
  // updated by a later crawl is not "new" anymore, even before the
  // mark-as-seen above clears the flag. The panel still lists every
  // undismissed item; only the count ages out.
  const freshNotifLeads = visibleNotifLeads.filter((l) => {
    const t = new Date(`${l.foundDate}T00:00:00`).getTime();
    return Number.isFinite(t) && Date.now() - t <= 7 * 24 * 60 * 60 * 1000;
  });
  const notifCount = freshNotifLeads.length + (data.isAdmin ? visibleNotifJoins.length : 0);
  const dismissNotifs = (keys: string[]) => {
    if (keys.length > 0) dismissMutation.mutate(keys);
  };
  const hasNotifs =
    visibleNotifLeads.length > 0 || visibleNotifJoins.length > 0 || visibleNotifRuns.length > 0;
  // Clear all means ALL: every open lead, join request, and listing
  // check in the panel — not just the ones currently rendered.
  const clearAllNotifs = () =>
    dismissNotifs([
      ...visibleNotifLeads.map((l) => `lead:${l.id}`),
      ...(data.isAdmin ? visibleNotifJoins.map((r) => `join:${r.id}`) : []),
      ...visibleNotifRuns.map((r) => `run:${r.id}`),
    ]);

  // Navigation: there is no sidebar — every section is reached
  // from the bottom dock at the end of this component, at every
  // width. The admin panel is reached from Settings ("Open admin
  // panel") and from the notifications panel's join-request rows
  // and "+N more" indicator.

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {introPhase !== "done" && <IntroScreen leaving={introPhase === "leaving"} />}

      <header ref={headerRef} className="border-b-[3px] text-[var(--text)]" style={{ borderImage: "linear-gradient(90deg,#2f639b,#4a8ab5,#7fb8d4,#8fc9bd) 1", backgroundImage: "var(--hero-gradient-soft)", backgroundColor: "var(--surface)" }}>
        <div className="relative mx-auto w-full max-w-3xl px-4 pb-3 pt-3.5">
          <div className="flex items-center gap-2">
            <label htmlFor="profile-switch" className="sr-only">
              Active profile
            </label>
            <select
              id="profile-switch"
              value={profile.id}
              onChange={(e) => switchMutation.mutate(Number(e.target.value))}
              aria-label="Active profile"
              className="min-w-0 flex-1 truncate rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-bold text-[var(--text)] shadow-sm"
            >
              {data.profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.homeLabel}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command palette (Control K)"
              className="flex h-10 shrink-0 items-center gap-1.5 rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-3 text-sm font-bold text-[var(--dim)] transition-colors hover:border-[var(--accent-strong)] hover:text-[var(--text)]"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
              <span className="hidden sm:inline">Jump to…</span>
              <span className="kbd" aria-hidden="true">⌘K</span>
            </button>
            <button
              type="button"
              onClick={() => setNotifOpen((v) => !v)}
              aria-expanded={notifOpen}
              aria-haspopup="dialog"
              aria-label={notifCount > 0 ? `Notifications, ${notifCount} new` : "Notifications"}
              className="jt-btn-gradient relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white"
            >
              <BellIcon />
              {notifCount > 0 && (
                <span aria-hidden="true" className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--rust)] px-1 text-xs font-bold text-white">
                  {notifCount > 9 ? "9+" : notifCount}
                </span>
              )}
            </button>
          </div>
          {switchError && (
            <p role="alert" className="mt-1 text-xs font-semibold text-[var(--red-tx)]">
              {switchError}
            </p>
          )}
          {notifOpen && (
            <>
              <button
                type="button"
                aria-label="Close notifications"
                onClick={() => setNotifOpen(false)}
                className="fixed inset-0 z-40 cursor-default"
              />
              <div role="dialog" aria-label="Notifications" className="absolute top-full right-3 left-3 z-50 mt-1 max-h-[72vh] overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-lg sm:left-auto sm:w-[380px]">
                {/* Sticky header: title, Close, and a big full-width
                    Clear all that stays in reach while the list
                    scrolls. Clear all closes EVERY notification in
                    the panel for good; new ones still arrive. */}
                <div className="sticky top-0 z-10 bg-[var(--surface)]">
                  <div className="flex items-center gap-2 border-b border-[var(--border)] px-4 py-3">
                    <h2 className={`${sectionTitleSmCls} flex-1`}>Notifications</h2>
                    {notifCount > 0 && <span className="rounded bg-[var(--blue-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--blue-tx)]">{notifCount} new</span>}
                    <button type="button" onClick={() => setNotifOpen(false)} aria-label="Close notifications" className={btnSecondary}>Close</button>
                  </div>
                  {hasNotifs ? (
                    <div className="border-b border-[var(--border)] px-4 py-3">
                      <button
                        type="button"
                        onClick={clearAllNotifs}
                        disabled={dismissMutation.isPending}
                        aria-label="Clear all notifications"
                        className="w-full rounded-md bg-[var(--btn)] px-4 py-3 text-base font-bold text-[var(--btn-fg)] hover:bg-[var(--btn-hover)] disabled:opacity-50"
                      >
                        {dismissMutation.isPending ? "Clearing…" : "Clear all notifications"}
                      </button>
                      <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
                        News, not a to-do list. Clear all closes everything below for good — new listings still arrive.
                      </p>
                    </div>
                  ) : (
                    <p className="border-b border-[var(--border)] px-4 py-2 text-xs leading-relaxed text-[var(--dim)]">
                      News, not a to-do list. Tap × to close one — closed stays gone.
                    </p>
                  )}
                </div>
                <div className="px-4 py-3">
                  {data.isAdmin && visibleNotifJoins.length > 0 && (
                    <div className="mb-3">
                      <h3 className={sectionTitleSmCls}>Join requests — needs your approval</h3>
                      <ul className="mt-2 divide-y divide-[var(--border)]">
                        {visibleNotifJoins.slice(0, 5).map((r) => (
                          <li key={r.id} className="relative">
                            <button type="button" onClick={() => { setNotifOpen(false); goTab("admin"); }} className="w-full rounded-md px-2 py-2.5 pr-9 text-left hover:bg-[var(--surface2)]" aria-label={`Review join request from ${r.username} in the admin panel`}>
                              <span className="flex items-center gap-2"><span className="font-semibold">{r.username}</span><span className="rounded bg-[var(--amber-bg)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--amber-tx)]">Wants to join</span></span>
                              <span className="mt-1 line-clamp-2 block text-sm leading-relaxed text-[var(--dim)]">{r.reason}</span>
                              <span className="mt-0.5 block text-xs text-[var(--dim)]">Tap to read the full reason and approve or deny in the admin panel.</span>
                            </button>
                            <button type="button" onClick={() => dismissNotifs([`join:${r.id}`])} aria-label={`Dismiss join request notification from ${r.username}`} className="absolute top-1.5 right-1 flex h-7 w-7 items-center justify-center rounded-full text-base leading-none text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">×</button>
                          </li>
                        ))}
                      </ul>
                      {/* L10 (ported from the test copy, 2026-11-20):
                          the panel caps the join list at 5 rows; the
                          rest sit behind this indicator, which links
                          to the admin panel where every request waits. */}
                      {visibleNotifJoins.length > 5 && (
                        <button
                          type="button"
                          onClick={() => { setNotifOpen(false); goTab("admin"); }}
                          aria-label={`${visibleNotifJoins.length - 5} more pending join requests, review in the admin panel`}
                          className="mt-2 w-full rounded-md border border-[var(--accent)] px-3 py-2 text-sm font-bold text-[var(--accent)] hover:bg-[var(--surface2)]"
                        >
                          +{visibleNotifJoins.length - 5} more pending join requests — review in Admin
                        </button>
                      )}
                    </div>
                  )}
                  <h3 className={sectionTitleSmCls}>Criteria matches — new listings</h3>
                  {visibleNotifLeads.length === 0 && visibleNotifRuns.length === 0 && visibleNotifJoins.length === 0 ? (
                    <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">All caught up.</p>
                  ) : null}
                  {visibleNotifLeads.length > 0 && (
                    <ul className="mt-2 divide-y divide-[var(--border)]">
                      {visibleNotifLeads.slice(0, 8).map((lead) => (
                        <li key={lead.id} className="relative">
                          <button type="button" onClick={() => { setNotifOpen(false); openLeadFromHome(lead); }} className="w-full rounded-md px-2 py-2.5 pr-9 text-left hover:bg-[var(--surface2)]" aria-label={`Open new listing ${lead.title} at ${lead.company}`}>
                            <span className="flex items-center gap-2"><span className="font-semibold">{lead.title}</span><span className="rounded bg-[var(--blue-bg)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--blue-tx)]">New</span></span>
                            <span className="mt-0.5 block text-sm text-[var(--dim)]">{lead.company} · {lead.location} · {lead.payText} · Found {fmtDate(lead.foundDate)}</span>
                            <span className="mt-1 line-clamp-2 block text-sm leading-relaxed text-[var(--dim)]">
                              {lead.fitNote
                                ? lead.fitNote.length > 140
                                  ? `${lead.fitNote.slice(0, 140).trimEnd()}…`
                                  : lead.fitNote
                                : `${lead.band} match · score ${displayScore(lead)} · ${isRemoteLead(lead) ? "Remote" : lead.distanceUnpinned ? "distance not pinned" : `${lead.distanceMi.toFixed(1)} mi from home`}`}
                            </span>
                          </button>
                          <button type="button" onClick={() => dismissNotifs([`lead:${lead.id}`])} aria-label={`Dismiss notification: ${lead.title} at ${lead.company}`} className="absolute top-1.5 right-1 flex h-7 w-7 items-center justify-center rounded-full text-base leading-none text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">×</button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {visibleNotifRuns.length > 0 && (
                    <div className="mt-3 border-t border-[var(--border)] pt-3">
                      <h3 className={sectionTitleSmCls}>Alerts</h3>
                      <ul className="mt-1.5 space-y-1">
                        {visibleNotifRuns.slice(0, 3).map((run) => (
                          <li key={run.id} className="relative">
                            <button
                              type="button"
                              onClick={() => { setNotifOpen(false); goTab("home"); }}
                              className="w-full rounded-md px-2 py-1.5 pr-9 text-left hover:bg-[var(--surface2)]"
                              aria-label={`Open the alerts from the listing check at ${fmtDateTime(run.startedAt)} on Home`}
                            >
                              <span className="text-sm font-semibold">Listing check · {fmtDateTime(run.startedAt)}</span>
                              <span className="mt-0.5 line-clamp-2 block text-sm leading-relaxed text-[var(--dim)]">
                                {run.status === "done"
                                  ? `${run.newCount} new, ${run.removedCount} removed. ${cleanRunOutcome(run)}`
                                  : run.status === "running"
                                    ? cleanRunOutcome(run)
                                    : `${run.status} — ${cleanRunOutcome(run)}`}
                              </span>
                            </button>
                            <button type="button" onClick={() => dismissNotifs([`run:${run.id}`])} aria-label={`Dismiss listing check notification from ${fmtDateTime(run.startedAt)}`} className="absolute top-1 right-1 flex h-7 w-7 items-center justify-center rounded-full text-base leading-none text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">×</button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <button type="button" onClick={() => { setNotifOpen(false); goTab("search"); }} className="mt-3 font-semibold text-[var(--accent)] hover:underline">View all in Search</button>
                </div>
              </div>
            </>
          )}
        </div>
      </header>

      {/* One centered column at every width: no sidebar, the page
          is the only scroller, and the bottom dock below is the
          navigation. Main keeps its bottom padding so the floating
          dock never covers the end of the content. */}
      <div className="mx-auto w-full max-w-3xl">
        <main className="min-w-0 px-4 pt-3 pb-36">
        {/* Job-hunt attention spoiler — a clickable spoiler above the
            quick search, shown only while there are job-hunt items
            the user has not yet marked "I understand". Each passage ends
            with a small "I understand" link that dismisses it for
            good; when both are understood, the whole bar goes away.
            Highlight-outlined: these are critical details for his
            benefit. The resume-side items live in the Resume tab. */}
        {!(settings.ackedAttention.includes("rule") && settings.ackedAttention.includes("stretches")) && (
          <details className={`${critCls} mb-3`}>
            <summary
              aria-label="Job hunt items that need your attention"
              className="cursor-pointer py-0.5 text-sm font-bold text-[var(--hl-tx)]"
            >
              ▾ Needs your attention — job hunt
            </summary>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-[var(--dim)]">
              <AttentionItems
                variant="hunt"
                acked={settings.ackedAttention}
                onAck={(key) => ackMutation.mutate(key)}
              />
            </ul>
          </details>
        )}
        {/* One search only: the Search tab's bar. There is no second
            quick-search box anymore — it duplicated the Search page. */}
        {saveWarning && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-3 rounded-lg border border-[var(--red-bd)] bg-[var(--red-bg)] px-4 py-3"
          >
            <p className="min-w-0 flex-1 text-sm leading-relaxed font-semibold text-[var(--red-tx)]">
              {saveWarning}
            </p>
            <button
              type="button"
              onClick={() => setSaveWarning(null)}
              aria-label="Dismiss the save warning"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-base leading-none text-[var(--red-tx)] hover:bg-[var(--surface2)]"
            >
              ×
            </button>
          </div>
        )}
        {similarFor && (
          <div
            role="status"
            className="mb-4 rounded-lg border border-[var(--blue-bd)] bg-[var(--blue-bg)] px-4 py-3"
          >
            <div className="flex items-start gap-3">
              <p className="min-w-0 flex-1 text-sm font-bold text-[var(--blue-tx)]">
                Similar jobs to {similarFor.title} — worth a look while you apply:
              </p>
              <button
                type="button"
                onClick={() => setSimilarFor(null)}
                aria-label="Dismiss similar job suggestions"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-base leading-none text-[var(--blue-tx)] hover:bg-[var(--surface2)]"
              >
                ×
              </button>
            </div>
            <ul className="mt-1.5 space-y-1">
              {similarFor.leads.map((l) => (
                <li key={l.id}>
                  <button
                    type="button"
                    onClick={() => openLeadFromHome(l)}
                    aria-label={`Open similar job ${l.title} at ${l.company}`}
                    className="text-left text-sm font-semibold text-[var(--accent)] hover:underline"
                  >
                    {l.title} · {l.company}
                  </button>
                  <span className="text-sm text-[var(--dim)]">
                    {" "}
                    — {distanceLabel(l)} · {l.payText} · match {displayScore(l)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {tab === "home" && (
          <section aria-label="Home" className="flex flex-col gap-8">
            {/* Home layout: the glance first, then the slim
                Comprehensive crawl master control directly after it
                (per owner, 2026-12-08), then Top picks, then
                Discovery, on one scrolling page. The profile card,
                stat chips, Summary boxes, and Tips that used to fill
                this page are gone: the summary, skills, and work
                history live in the Resume tab, and the hunt settings
                live in Settings. */}
            <HuntOverview leads={mainVisible} profile={profile} />

            {/* Comprehensive crawl — a master feature (per owner,
                2026-12-08): it sits DIRECTLY after the glance, not
                buried down in Discovery, and it is slimmed to the
                essentials — the title, the run button, and a simple
                running indicator while it works. No descriptive
                paragraph, no run-history list: finished results
                simply appear in the user's list. Nothing about how
                the crawl itself works changes. */}
            <section
              aria-label="Comprehensive crawl"
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="min-w-0 flex-1 text-base font-bold">Comprehensive crawl</h3>
                {huntInFlight && (
                  <span role="status" className="flex items-center gap-2 text-sm font-semibold text-[var(--dim)]">
                    <span aria-hidden="true" className="h-2.5 w-2.5 animate-pulse rounded-full bg-[var(--accent-strong)]" />
                    Running…
                  </span>
                )}
                <button
                  type="button"
                  disabled={comprehensiveMutation.isPending || huntInFlight}
                  onClick={() => comprehensiveMutation.mutate()}
                  aria-label="Run a comprehensive crawl for this profile"
                  className={`${btnPrimary} shrink-0 px-5 py-2.5`}
                >
                  {comprehensiveMutation.isPending
                    ? "Starting…"
                    : huntInFlight
                      ? "A hunt is already running"
                      : "Run comprehensive crawl"}
                </button>
              </div>
              {comprehensiveError && (
                <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">{comprehensiveError}</p>
              )}
              {comprehensiveMutation.data && !comprehensiveMutation.data.started && !comprehensiveMutation.data.alreadyRunning && (
                <p className="mt-2 text-sm text-[var(--red-tx)]" role="status">
                  The comprehensive crawl could not be started. No leads were changed.
                </p>
              )}
            </section>

            <section aria-label="Top picks">
              <p className="text-[11px] font-black uppercase tracking-[0.22em] text-[var(--pink)]">Best matches first</p>
              <h2 className="section-headline mt-1 text-[28px] leading-[1.05]">Top picks for {profile.name}</h2>
              <div aria-hidden="true" className="mt-2 h-[5px] w-16 rounded-full" style={{ backgroundImage: "var(--progress-fill)" }} />
              <p className="mt-2 text-sm font-medium text-[var(--dim)]">
                Best-scoring leads that fit this profile's saved settings. Jobs outside
                your settings are not rejected — they are all in Search under All, each
                with a note saying why it sits outside.
              </p>
              {topPicks.length === 0 ? (
                <div className="mt-3 rounded-[var(--radius)] border border-dashed border-[var(--border)] p-4 text-sm text-[var(--dim)]">
                  No leads fit this profile yet. When the hunt finds some, the best three will show here.
                </div>
              ) : (
                <div className="mt-3 flex flex-col gap-3">
                  {topPicks.map((lead) => (
                    <TrackerRow key={lead.id} lead={lead} profile={profile} onTracker={onTracker} onHideRequest={requestHide} onOpen={openLeadFromHome} />
                  ))}
                </div>
              )}
            </section>

            <section aria-label="Discovery feed">
              <p className="text-[11px] font-black uppercase tracking-[0.22em] text-[var(--teal)]">Wider · wilder · for fun</p>
              <div className="mt-1 flex flex-wrap items-center gap-3">
                <h2 className="section-headline min-w-0 flex-1 text-[28px] leading-[1.05]">Discovery</h2>
                <button
                  type="button"
                  disabled={refreshMutation.isPending}
                  onClick={() => refreshMutation.mutate()}
                  aria-label="Reload discovery feed"
                  className={`${btnPrimary} shrink-0 px-5 py-2.5`}
                >
                  {refreshMutation.isPending ? "Reloading…" : "↻ Reload"}
                </button>
              </div>
              <p className="mt-1 text-sm text-[var(--dim)]">
                The wider feed for this profile, including leads outside the saved settings (flagged on the card).
              </p>
              {refreshMutation.data && !refreshMutation.data.started && (
                <p
                  className={`mt-2 text-sm ${refreshMutation.data.alreadyRunning ? "text-[var(--dim)]" : "text-[var(--red-tx)]"}`}
                  role="status"
                >
                  {refreshMutation.data.alreadyRunning
                    ? "A hunt is already running for this profile — new listings land on their own when it finishes."
                    : "The refresh could not be started. No leads were changed."}
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Discovery flavour sort">
                {HOME_FLAVOURS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-label={`Discovery sort: ${f.label}`}
                    aria-pressed={discoverySort === f.id}
                    onClick={() => setDiscoverySort(f.id)}
                    className={`rounded-full px-4 py-1 text-sm font-extrabold transition-all ${
                      discoverySort === f.id
                        ? "jt-btn-gradient text-white"
                        : "border-2 border-[var(--border)] text-[var(--text)] hover:border-[var(--accent-strong)] hover:bg-[var(--surface2)]"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              {discoveryLeads.length === 0 ? (
                <div className="mt-3 rounded-[var(--radius)] border border-dashed border-[var(--border)] p-4 text-sm text-[var(--dim)]">
                  {discoveryFlavourSort
                    ? "Nothing in Discovery under this flavour right now."
                    : huntInFlight
                      ? "Your job hunt is running — Discovery picks will appear here on their own as soon as it finishes."
                      : "No Discovery picks yet for this profile. Tap Reload to discover new ones."}
                </div>
              ) : (
                <div className="mt-3 flex flex-col gap-3">
                  {discoveryLeads.map((lead) => (
                    <div key={lead.id}>
                      <TrackerRow lead={lead} profile={profile} onTracker={onTracker} onHideRequest={requestHide} onOpen={openLeadFromDiscovery} variant="discovery" />
                      {mobileDetail && selected?.id === lead.id && (
                        <InlineDetail>
                          <LeadDetail
                            lead={lead}
                            profile={profile}
                            onTracker={onTracker}
                            onHideRequest={requestHide}
                            onBack={() => setMobileDetail(false)}
                          />
                        </InlineDetail>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </section>
        )}

        {tab === "search" && (
          <section aria-label="Search jobs" className="space-y-4">
            {/* Controls bar: normal page flow (one scroll only).
                It is NOT sticky — it scrolls away with the page as
                you go down into the listings and comes back when
                you scroll back up, so it never sits fixed over the
                listings. The search form and the filter panel both
                start collapsed, open on tap, and collapse again
                when the page scrolls down. Notices live below it
                in normal flow and scroll away too. */}
            <div className="-mx-4 flex flex-col gap-2 border-b border-[var(--border)] bg-[var(--bg)] px-4 pt-1 pb-3">
            {/* Controls row: two toggles, the Remote pill, and the
                page-size picker. The search form and the filters
                both start collapsed underneath their toggles. */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSearchOpen((v) => !v)}
                aria-expanded={searchOpen}
                aria-label="Show or hide the search form"
                className={`${btnSecondary} px-4 py-2`}
              >
                {searchOpen ? "▾ Search" : "▸ Search"}
                {q.trim() ? `: ${q.trim()}` : ""}
              </button>
              <button
                type="button"
                onClick={() => setFiltersOpen((v) => !v)}
                aria-expanded={filtersOpen}
                aria-label="Toggle search filters and sort"
                className={`${btnSecondary} px-4 py-2`}
              >
                {filtersOpen ? "▾ Filters & sort" : "▸ Filters & sort"}
              </button>
              <button
                type="button"
                aria-pressed={fRemote}
                aria-label="Show remote jobs only"
                onClick={() => setFRemote((v) => !v)}
                className={
                  fRemote
                    ? "rounded-full bg-[var(--btn)] px-4 py-2 text-sm font-bold text-[var(--btn-fg)]"
                    : `${btnSecondary} rounded-full px-4 py-2 text-sm`
                }
              >
                Remote only{" "}
                <span className={fRemote ? "font-extrabold" : "font-bold text-[var(--dim)]"}>
                  · {fRemote ? "On" : "Off"}
                </span>
              </button>
              <PageSizeControl id="search-page-size" value={pageSize} onChange={setPageSize} />
            </div>

            {searchOpen && (
            <SearchBar
              q={qInput}
              qLoc={qLocInput}
              onQ={setQInput}
              onQLoc={setQLocInput}
              onSubmit={() => {
                setQ(qInput);
                setQLoc(qLocInput);
              }}
              idPrefix="search"
            />
            )}

            {filtersOpen && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div>
                  <label className={labelCls} htmlFor="f-cat">Position</label>
                  <select id="f-cat" value={fCat} onChange={(e) => setFCat(e.target.value)} className={selectCls}>
                    <option value="">All positions</option>
                    {categories.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor="f-dist">Distance</label>
                  <select id="f-dist" value={fDist} onChange={(e) => setFDist(e.target.value)} className={selectCls}>
                    <option value="">Any distance</option>
                    <option value="5">Within 5 miles</option>
                    <option value="10">Within 10 miles</option>
                    <option value="15">Within 15 miles</option>
                    <option value="20">Within 20 miles</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor="f-pay">Pay</label>
                  <select id="f-pay" value={fPay} onChange={(e) => setFPay(e.target.value)} className={selectCls}>
                    <option value="">Any pay</option>
                    {fPayType === "salary" ? (
                      <>
                        <option value="strong">Strong pay ({fmtUsd(hourlyToAnnual(profile.strongPayHourly))}/yr+)</option>
                        <option value="meets">Meets {fmtUsd(hourlyToAnnual(profile.payFloorHourly))}/yr floor</option>
                        <option value="below">Below {fmtUsd(hourlyToAnnual(profile.payFloorHourly))}/yr</option>
                      </>
                    ) : fPayType === "hourly" ? (
                      <>
                        <option value="strong">Strong pay (${profile.strongPayHourly}/hr+)</option>
                        <option value="meets">Meets ${profile.payFloorHourly} floor</option>
                        <option value="below">Below ${profile.payFloorHourly}</option>
                      </>
                    ) : (
                      <>
                        <option value="strong">Strong pay (${profile.strongPayHourly}/hr · {fmtUsd(hourlyToAnnual(profile.strongPayHourly))}/yr+)</option>
                        <option value="meets">Meets ${profile.payFloorHourly}/hr · {fmtUsd(hourlyToAnnual(profile.payFloorHourly))}/yr floor</option>
                        <option value="below">Below ${profile.payFloorHourly}/hr · {fmtUsd(hourlyToAnnual(profile.payFloorHourly))}/yr</option>
                      </>
                    )}
                    <option value="unknown">Pay not listed</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor="f-paytype">Pay type</label>
                  <select id="f-paytype" value={fPayType} onChange={(e) => setFPayType(e.target.value)} className={selectCls}>
                    <option value="">Hourly or salary</option>
                    <option value="hourly">Hourly only</option>
                    <option value="salary">Salary only</option>
                    <option value="not listed">Not listed</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor="f-minpay">Minimum pay</label>
                  <select id="f-minpay" value={fMinPay} onChange={(e) => setFMinPay(e.target.value)} className={selectCls}>
                    <option value="">No minimum</option>
                    <optgroup label="Hourly">
                      {HOURLY_MIN_PAY_OPTIONS.map((n) => (
                        <option key={`h-${n}`} value={n}>${n}/hr or more</option>
                      ))}
                    </optgroup>
                    <optgroup label="Salary (per year)">
                      {SALARY_MIN_PAY_OPTIONS.map((annual) => (
                        <option key={`s-${annual}`} value={annualToHourlyValue(annual)}>
                          {fmtUsd(annual)}/yr or more
                        </option>
                      ))}
                    </optgroup>
                    {fMinPay &&
                      !HOURLY_MIN_PAY_OPTIONS.some((n) => String(n) === fMinPay) &&
                      !SALARY_MIN_PAY_OPTIONS.some((a) => annualToHourlyValue(a) === fMinPay) && (
                        <option value={fMinPay}>
                          ${fMinPay}/hr · {fmtUsd(hourlyToAnnual(Number(fMinPay)))}/yr or more (current)
                        </option>
                      )}
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor="f-band">Match strength</label>
                  <select id="f-band" value={fBand} onChange={(e) => setFBand(e.target.value)} className={selectCls}>
                    <option value="">Any match</option>
                    {["Strong", "Good", "Fair", "Stretch"].map((b) => (
                      <option key={b} value={b}>{b}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor="f-rev">Reviews</label>
                  <select id="f-rev" value={fRev} onChange={(e) => setFRev(e.target.value)} className={selectCls}>
                    <option value="">Any rating</option>
                    <option value="3.5">3.5 stars or better</option>
                    <option value="3.0">3.0 stars or better</option>
                    <option value="has">Has a rating</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor="f-ver">Verified</label>
                  <select id="f-ver" value={fVer} onChange={(e) => setFVer(e.target.value)} className={selectCls}>
                    <option value="">Verified + unverified</option>
                    <option value="true">Verified only</option>
                    <option value="false">Unverified only</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor="f-sort">Sort by</label>
                  <select id="f-sort" value={sort} onChange={(e) => setSort(e.target.value)} className={selectCls} aria-label="Sort jobs by">
                    <option value="posted-newest">Date found — newest first</option>
                    <option value="posted-oldest">Date found — oldest first</option>
                    <option value="match">Best match</option>
                    <option value="match-worst">Worst match</option>
                    <option value="dist">Nearest</option>
                    <option value="dist-far">Furthest</option>
                    <option value="paydesc">Highest pay first</option>
                    <option value="payasc">Lowest pay first</option>
                    <option value="rev">Best reviewed first</option>
                    <option value="title">Title A–Z</option>
                  </select>
                </div>
              </div>
            </div>
            )}

            <p className="text-sm text-[var(--dim)]" role="status">
              Showing {windowedFiltered.length} of {displayFiltered.length}{" "}
              {searchView === "outside"
                ? "listings outside your settings"
                : searchView === "unverified"
                  ? "unverified listings"
                  : searchView === "saved"
                    ? "saved listings"
                    : searchView === "matching"
                      ? "matching jobs"
                      : "listings, matching first"}{" "}
              ({mainVisible.length} in your cached reserve)
              {(() => {
                const active =
                  (q.trim() ? 1 : 0) + (qLoc.trim() ? 1 : 0) + (fRemote ? 1 : 0) +
                  [fCat, fDist, fPay, fPayType, fMinPay, fBand, fRev, fVer].filter(Boolean).length;
                if (active === 0) return "";
                return (
                  <>
                    {` · ${active} filter${active === 1 ? "" : "s"} on · `}
                    <button
                      type="button"
                      className="font-semibold text-[var(--accent)] hover:underline"
                      aria-label="Reset all filters"
                      onClick={() => {
                        // Reset clears Compact too (combined build).
                        setQ(""); setQLoc(""); setQInput(""); setQLocInput("");
                        setFCat(""); setFDist(""); setFPay("");
                        setFPayType(""); setFMinPay(""); setFBand(""); setFRev(""); setFVer("");
                        setFRemote(false); setSearchView("all");
                        if (settings.compact) settingsMutation.mutate({ compact: false });
                      }}
                    >
                      Reset all filters
                    </button>
                  </>
                );
              })()}
              {searchHasMore ? ` · ${displayFiltered.length - windowedFiltered.length} more in reserve — scroll down to load them` : ""}
              {leads.some((l) => l.hidden) && (
                <>
                  {" · "}
                  <button
                    type="button"
                    className="font-semibold text-[var(--accent)] hover:underline"
                    onClick={() => {
                      for (const l of leads.filter((x) => x.hidden)) onTracker(l.id, { hidden: false });
                    }}
                  >
                    Unhide all ({leads.filter((l) => l.hidden).length} hidden)
                  </button>
                </>
              )}
            </p>
            </div>

            {/* Search views (per owner, 2026-12-08): All is the
                default — every listing, matching first, with a
                plain "outside your settings" note on the cards
                that miss a criterion. The other views are
                optional filters the user navigates to
                deliberately, counts on the tabs themselves. */}
            <div className="space-y-3">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Search views">
              {(
                [
                  ["all", "All", filtered.length],
                  ["matching", "Matching", matchingFiltered.length],
                  ["outside", "Outside my settings", outsideHidden.length],
                  ["unverified", "Unverified", unverifiedHidden.length],
                  ["saved", "Saved", savedFiltered.length],
                ] as const
              ).map(([view, label, count]) => (
                <button
                  key={view}
                  type="button"
                  aria-pressed={searchView === view}
                  aria-label={`Show the ${label} view, ${count} listings`}
                  onClick={() => setSearchView(view)}
                  className={searchView === view ? btnPrimary : btnSecondary}
                >
                  {label} · {count}
                </button>
              ))}
            </div>
            {searchView === "all" && (
              <p className="text-sm text-[var(--dim)]" role="status">
                Every listing in your reserve, matching ones first. Your settings are
                preferences, not a gate: a job outside them is still shown, with a note on
                its card saying why — the call is yours.
              </p>
            )}
            {searchView === "outside" && (
              <p className="text-sm text-[var(--dim)]" role="status">
                Listings in your reserve that fall outside this profile&apos;s hunt settings.
                They are in the All view too — this filter just gathers them. Saved and
                applied jobs always stay in Matching.
              </p>
            )}
            {searchView === "unverified" && (
              <p className="text-sm text-[var(--dim)]" role="status">
                Listings that fit your settings but are unverified or job-board-only — check
                them yourself before applying. Saved and applied jobs always stay in Matching.
              </p>
            )}
            {searchView === "saved" && (
              <p className="text-sm text-[var(--dim)]" role="status">
                Everything you saved with a listing&apos;s Save button. Tap Saved on a listing
                again to take it off this list.
              </p>
            )}
            {mainVisible.length < 100 && searchView === "all" && (
              <p className="text-xs text-[var(--dim)]" role="status">
                Building your list: {mainVisible.length} of 100+ listings so far (
                {mainVisible.filter((l) => l.verified).length} verified on the employer&apos;s own
                posting). New listings arrive on their own — a hunt runs automatically every 10
                minutes.
              </p>
            )}
            </div>

            {/* No recheck panel here anymore (per owner,
                2026-12-08): rechecking happens automatically
                inside every crawl, quietly — the listings below
                are the last thing on this page. */}
            {displayFiltered.length === 0 ? (
              <p className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-6 text-center text-[var(--dim)]">
                {leads.length === 0
                  ? huntInFlight
                    ? "Your job hunt is running — listings will appear here on their own as soon as it finishes."
                    : "No listings yet for this profile. A first hunt starts on its own when a profile is set up; if nothing appears, tap Reload in the Discovery feed on Home."
                  : searchView === "saved"
                    ? "Nothing saved yet — tap Save on any listing and it will be kept here."
                    : searchView === "outside"
                      ? "Nothing in your reserve falls outside your hunt settings right now."
                      : searchView === "unverified"
                        ? "No unverified listings right now — everything that fits your settings is verified."
                        : searchView === "matching"
                          ? "No jobs match your settings right now — the All view shows everything in your reserve, matching first."
                          : "No jobs here. Loosen a filter above."}
              </p>
            ) : (
              <div
                className="listings-box"
                aria-label="Job listings — the last thing on this page. Scroll down the page to load more from your cached reserve"
              >
              <div className={settings.compact ? "space-y-2" : "space-y-3"}>
                {/* Only for jumps (a notification tap) whose job is
                    not among the visible results: in-list taps open
                    inline under their own card instead. No
                    list-membership guard — the opened job always
                    renders. */}
                {mobileDetail && selected && !windowedFiltered.some((l) => l.id === selected.id) && (
                  <div ref={searchDetailRef}>
                    <div className="mb-2 flex justify-end">
                      <button
                        type="button"
                        onClick={() => setMobileDetail(false)}
                        className={btnSecondary}
                        aria-label="Close job detail"
                      >
                        Close detail
                      </button>
                    </div>
                    <LeadDetail
                      key={selected.id}
                      lead={selected}
                      profile={profile}
                      onTracker={onTracker}
                      onHideRequest={requestHide}
                      onBack={() => setMobileDetail(false)}
                    />
                  </div>
                )}
                {/* Search results use the tracker-card format: tick
                    Applied, set source/stage, add a note — right here,
                    no extra taps. Tap a card for full details. Jobs
                    you tick Applied move to My Jobs. */}
                {windowedFiltered.map((lead, idx) => (
                  <div key={lead.id} className="ticker-stream-in">
                    <TrackerRow lead={lead} profile={profile} onTracker={onTracker} onHideRequest={requestHide} onOpen={openLead} rank={idx + 1} />
                    {/* Fit is information, not a gate (per owner,
                        2026-12-08): in the All and Outside views, a
                        card outside the settings says so plainly,
                        with the specifics, right under the card. */}
                    {(searchView === "all" || searchView === "outside") &&
                      (() => {
                        const note = outsideSettingsNote(lead, profile);
                        return note ? (
                          <p className="mt-1.5 px-1 text-xs font-semibold leading-relaxed text-[var(--amber-tx)]" role="note">
                            {note}
                          </p>
                        ) : null;
                      })()}
                    {mobileDetail && selected?.id === lead.id && (
                      <InlineDetail>
                        <LeadDetail
                          lead={lead}
                          profile={profile}
                          onTracker={onTracker}
                          onHideRequest={requestHide}
                          onBack={() => setMobileDetail(false)}
                        />
                      </InlineDetail>
                    )}
                  </div>
                ))}
                {searchHasMore ? (
                  <div ref={searchSentinelRef}>
                    <ListingSkeleton label="More jobs are loading from your cached reserve" />
                    <p className="pt-2 text-center text-sm text-[var(--dim)]" role="status">
                      ↓ Keep scrolling — {displayFiltered.length - windowedFiltered.length} more in reserve load as you go…
                    </p>
                  </div>
                ) : (
                  displayFiltered.length > pageSize && (
                    <p className="pt-1 text-center text-sm text-[var(--dim)]" role="status">
                      End of the list — all {displayFiltered.length} {searchView === "matching" ? "matching jobs" : "listings"} from your reserve are shown.
                    </p>
                  )
                )}
              </div>
              </div>
            )}

          </section>
        )}

        {tab === "list" && (
          <section aria-label="My Jobs" className="space-y-4">
            {/* My Jobs houses ONLY jobs you applied to. Everything else
                lives in Search, in this same card format. */}
            <div className="flex flex-wrap items-end gap-3">
              <h2 className={`${sectionTitleCls} min-w-0 flex-1`}>
                My Jobs — applied ({appliedLeadsAll.length})
              </h2>
              <div className="min-w-[200px]">
                <label className={labelCls} htmlFor="list-sort">Sort by</label>
                <select
                  id="list-sort"
                  value={listSort}
                  onChange={(e) => setListSort(e.target.value)}
                  className={selectCls}
                  aria-label="Sort My Jobs by"
                >
                  <option value="posted-newest">Date found — newest first</option>
                  <option value="posted-oldest">Date found — oldest first</option>
                  <option value="match">Best match</option>
                  <option value="match-worst">Worst match</option>
                  <option value="dist">Nearest</option>
                  <option value="dist-far">Furthest</option>
                  <option value="paydesc">Highest pay first</option>
                  <option value="payasc">Lowest pay first</option>
                  <option value="rev">Best reviewed first</option>
                  <option value="title">Title A–Z</option>
                </select>
              </div>
            </div>
            {appliedLeadsAll.length === 0 ? (
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-6 text-center">
                <p className="font-semibold">No applications yet.</p>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  Jobs you tick Applied land here — and only those.
                </p>
                <button
                  type="button"
                  onClick={() => goTab("search")}
                  className={`${btnPrimary} mt-4 px-5 py-2.5`}
                >
                  Find jobs in Search
                </button>
              </div>
            ) : (
              <div className={settings.compact ? "space-y-2" : "space-y-3"}>
                {(() => {
                  const appliedLeads = appliedLeadsAll;
                  const movingCount = appliedLeads.filter((l) =>
                    ["First Interview", "Second Interview", "Third Interview", "Offer", "Accepted"].includes(l.stage),
                  ).length;
                  return (
                    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
                      <ProgressBar
                        label="Applications moving"
                        pct={appliedLeads.length > 0 ? (movingCount / appliedLeads.length) * 100 : 0}
                        detail={`${movingCount} of ${appliedLeads.length} applications are at an interview, offer, or accepted stage`}
                      />
                    </div>
                  );
                })()}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <PageSizeControl id="list-page-size" value={pageSize} onChange={setPageSize} />
                  <span className="text-sm text-[var(--dim)]" role="status">
                    Showing {Math.min(listWindow, appliedTotal)} of {appliedTotal} applied jobs — more load as you scroll down.
                  </span>
                </div>
                {sortLeads(appliedLeadsAll, listSort).slice(0, listWindow).map((lead, idx) => (
                  <div key={lead.id}>
                    <TrackerRow lead={lead} profile={profile} onTracker={onTracker} onHideRequest={requestHide} onOpen={openLead} rank={idx + 1} />
                    {mobileDetail && selected?.id === lead.id && (
                      <InlineDetail>
                        <LeadDetail
                          lead={lead}
                          profile={profile}
                          onTracker={onTracker}
                          onHideRequest={requestHide}
                          onBack={() => setMobileDetail(false)}
                        />
                      </InlineDetail>
                    )}
                  </div>
                ))}
                {listHasMore ? (
                  <div ref={listSentinelRef}>
                    <ListingSkeleton label="More applied jobs are loading from your cached reserve" />
                    <p className="pt-2 text-center text-sm text-[var(--dim)]" role="status">
                      ↓ Keep scrolling — {appliedTotal - listWindow} more load as you go…
                    </p>
                  </div>
                ) : (
                  appliedTotal > pageSize && (
                    <p className="pt-1 text-center text-sm text-[var(--dim)]" role="status">
                      End of the list — all {appliedTotal} applied jobs are shown.
                    </p>
                  )
                )}
              </div>
            )}
            <p className="text-sm text-[var(--dim)]">
              Funnel view:{" "}
              <button
                type="button"
                onClick={() => goTab("sankey")}
                className="font-semibold text-[var(--accent)] hover:underline"
              >
                Open the Sankey
              </button>
            </p>
          </section>
        )}

        {tab === "claude" && profile.id === 5 && (
          <section aria-label="Muse Referrals" className="space-y-4">
            <div className={boxCls}>
              <h2 className={sectionTitleCls}>Muse Referrals</h2>
              <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                The applications Muse submitted for you, newest first. Tap one to open
                the job.
              </p>
              {(() => {
                const leadById = new Map(leads.map((l) => [l.id, l] as const));
                const rows = (data.claudeReferrals ?? [])
                  .map((r) => ({ appliedDate: r.appliedDate, lead: leadById.get(r.leadId) }))
                  .filter((r): r is { appliedDate: string; lead: Lead } => r.lead != null)
                  .sort((a, b) => b.appliedDate.localeCompare(a.appliedDate));
                if (rows.length === 0) {
                  return (
                    <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]" role="status">
                      No Muse Referrals recorded yet. The applications Muse submitted
                      for you will appear here once they are recorded.
                    </p>
                  );
                }
                return (
                  <ul className="mt-3 space-y-3">
                    {rows.map(({ appliedDate, lead }) => (
                      <li key={lead.id}>
                        <button
                          type="button"
                          onClick={() => openLeadFromHome(lead)}
                          aria-label={`Open ${lead.title} at ${lead.company}`}
                          className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-left transition-colors hover:border-[var(--accent-strong)] hover:bg-[var(--surface2)]"
                        >
                          <span className="font-heading block text-base leading-snug font-extrabold">{lead.title}</span>
                          <span className="mt-0.5 block text-sm font-semibold text-[var(--dim)]">
                            {lead.company} · {lead.location}
                          </span>
                          <span className="mt-1 block text-xs font-bold text-[var(--teal)]">
                            Applied {fmtDate(appliedDate)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                );
              })()}
            </div>
          </section>
        )}

        {tab === "hidden" && (
          <section aria-label="Hidden listings" className="space-y-4">
            <div className={boxCls}>
              <h2 className={sectionTitleCls}>Hidden listings</h2>
              <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                Everything you hid, with the feedback you gave. Hidden listings stay out of
                Search, Home, Top picks, and Discovery — and if a crawl finds one again, it
                comes back hidden, not as a new lead. The assistant reads these reasons before
                future hunts. Unhide puts a listing back everywhere (and clears its
                feedback). A hidden job you applied to still lives in My Jobs.
              </p>
              {(() => {
                const hiddenLeads = leads.filter((l) => l.hidden);
                const feedbackByLead = new Map<number, Bootstrap["hiddenFeedback"][number]>();
                for (const f of data.hiddenFeedback) {
                  if (f.leadId != null && !feedbackByLead.has(f.leadId)) feedbackByLead.set(f.leadId, f);
                }
                const hiddenLeadIds = new Set(hiddenLeads.map((l) => l.id));
                const orphanFeedback = data.hiddenFeedback.filter(
                  (f) => f.leadId == null || !hiddenLeadIds.has(f.leadId),
                );
                if (hiddenLeads.length === 0 && orphanFeedback.length === 0) {
                  return (
                    <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]" role="status">
                      Nothing hidden yet. Tap Hide on any listing and it will be kept here,
                      with the reason you gave.
                    </p>
                  );
                }
                return (
                  <>
                    {hiddenLeads.length > 0 && (
                      <ul className="mt-3 space-y-3">
                        {hiddenLeads.map((lead) => {
                          const fb = feedbackByLead.get(lead.id);
                          return (
                            <li key={lead.id} className={`${outlineCls} text-left`}>
                              <div className="flex flex-wrap items-start gap-3">
                                <div className="min-w-0 flex-1">
                                  <p className="font-heading text-base leading-snug font-extrabold">{lead.title}</p>
                                  <p className="mt-0.5 text-sm font-semibold text-[var(--dim)]">
                                    {lead.company} · {lead.location} · {lead.payText}
                                  </p>
                                  {lead.applied && (
                                    <p className="mt-1 text-xs font-bold text-[var(--teal)]">
                                      Applied — still tracked in My Jobs
                                    </p>
                                  )}
                                  {fb ? (
                                    <div className="mt-2">
                                      {fb.reasons.length > 0 && (
                                        <div className="flex flex-wrap gap-1.5" aria-label="Your reasons for hiding this listing">
                                          {fb.reasons.map((r) => (
                                            <span key={r} className="rounded-full bg-[var(--surface2)] px-2.5 py-0.5 text-xs font-bold">
                                              {r}
                                            </span>
                                          ))}
                                        </div>
                                      )}
                                      {fb.note && (
                                        <p className="mt-1.5 text-sm leading-relaxed whitespace-pre-wrap text-[var(--dim)]">
                                          “{fb.note}”
                                        </p>
                                      )}
                                      {fb.reasons.length === 0 && !fb.note && (
                                        <p className="mt-1.5 text-sm text-[var(--dim)]">No feedback given — you skipped it.</p>
                                      )}
                                      <p className="mt-1 text-xs text-[var(--dim)]">
                                        Hidden {fmtDateTime(fb.createdAt)}
                                      </p>
                                    </div>
                                  ) : (
                                    <p className="mt-2 text-sm text-[var(--dim)]">No feedback recorded for this one.</p>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => onTracker(lead.id, { hidden: false })}
                                  aria-label={`Unhide: ${lead.title}`}
                                  className={btnSecondary}
                                >
                                  Unhide
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {orphanFeedback.length > 0 && (
                      <div className="mt-4 border-t border-[var(--border)] pt-3">
                        <h3 className="text-sm font-bold">Feedback for listings no longer in your list</h3>
                        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                          These postings were removed after you hid them (for example, a
                          confirmed closure). The feedback stays on record for the assistant, and
                          if the posting ever comes back it returns hidden.
                        </p>
                        <ul className="mt-2 divide-y divide-[var(--border)]">
                          {orphanFeedback.map((f) => (
                            <li key={f.id} className="py-2.5 text-left">
                              <p className="font-semibold">
                                {f.leadTitle} · {f.leadCompany}
                              </p>
                              <p className="text-sm text-[var(--dim)]">
                                {f.leadLocation} · {f.leadPayText}
                              </p>
                              {f.reasons.length > 0 && (
                                <p className="mt-0.5 text-sm text-[var(--dim)]">{f.reasons.join(" · ")}</p>
                              )}
                              {f.note && (
                                <p className="mt-0.5 text-sm leading-relaxed whitespace-pre-wrap text-[var(--dim)]">“{f.note}”</p>
                              )}
                              <p className="mt-0.5 text-xs text-[var(--dim)]">Hidden {fmtDateTime(f.createdAt)}</p>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </section>
        )}

        {tab === "sankey" && (
          <section aria-label="Sankey" className="space-y-6">
            <div className={boxCls}>
              <h2 className={sectionTitleCls}>Sankey — application funnel</h2>
              <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                Your applications by source and stage. Live from My Jobs.
              </p>
              <div className="mt-3">
                <Sankey leads={leads.filter((l) => !l.archived)} onOpenLead={openLeadFromHome} />
              </div>
            </div>

            <div className={boxCls}>
              <h2 className={sectionTitleCls}>Applications table</h2>
              {appliedLeadsAll.length === 0 ? (
                <div className="py-6 text-center">
                  <p className="font-semibold">You haven&apos;t listed any applications yet.</p>
                  <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--dim)]">
                    Tick Applied on a job in Search and it shows up here.
                  </p>
                  <button
                    type="button"
                    onClick={() => goTab("search")}
                    className={`${btnPrimary} mt-4 px-5 py-2.5`}
                  >
                    Go to Search
                  </button>
                </div>
              ) : (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full min-w-[520px] text-left text-sm" aria-label="Your applications">
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-[var(--surface2)] text-[11px] tracking-[0.08em] text-[var(--dim)] uppercase">
                        <th scope="col" className="px-3 py-2 font-semibold">Job</th>
                        <th scope="col" className="px-3 py-2 font-semibold">Company</th>
                        <th scope="col" className="px-3 py-2 font-semibold">Source</th>
                        <th scope="col" className="px-3 py-2 font-semibold">Stage</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortLeads(appliedLeadsAll, listSort).map((lead) => (
                        <tr key={lead.id} className="border-b border-[var(--border)] transition-colors last:border-0 hover:bg-[var(--surface2)]">
                          <td className="px-3 py-2.5 font-semibold">{lead.title}</td>
                          <td className="px-3 py-2.5">{lead.company}</td>
                          <td className="px-3 py-2.5">{lead.source}</td>
                          <td className="px-3 py-2.5">{lead.stage || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}

        {tab === "resume" && (
          <section aria-label="Resume" className="space-y-4">
            <ResumeView text={(effProfile ?? profile).resumeText} name={profile.name} isPrivate={profile.resumePrivate} />
            {deviceOnly && (
              <p className="text-sm leading-relaxed text-[var(--dim)]">
                On this device only — not on the server. Manage in Settings → Privacy
                &amp; security.
              </p>
            )}
            {isOwnerProfile(profile) && (
              <div className={critCls} aria-label="What actually needs your attention">
                <h3 className={`${sectionTitleCls} text-[var(--hl-tx)]`}>
                  What actually needs your attention
                </h3>
                <ul className="mt-3 list-disc space-y-2 pl-5 leading-relaxed text-[var(--dim)]">
                  <AttentionItems variant="resume" />
                </ul>
              </div>
            )}
          </section>
        )}

        {(introOpen || introForced) && profile && (
          <OnboardingWizard
            profile={profile}
            onClose={() => {
              setIntroOpen(false);
              setIntroForced(false);
              setIntroDismissed(true);
            }}
          />
        )}

        {tab === "settings" && (
          <SettingsTab
            key={`${profile.id}-${deviceOnly ? "device" : "server"}`}
            data={data}
            profile={effProfile ?? profile}
            settings={settings}
            onSettings={(patch) => settingsMutation.mutate(patch)}
            onProfile={async (profileId, patch) => {
              // Device-only mode: the resume is saved to this device
              // only and is never sent to the server. The promise
              // resolves with the profile's current version so the
              // caller's save feedback (launch-audit M10) works the
              // same in both modes.
              if (deviceOnly && typeof patch.resumeText === "string") {
                const base: VaultData = vault ?? { resumeText: "", notes: {} };
                saveVault({ ...base, resumeText: patch.resumeText });
                const { resumeText: _r, expectedVersion: _v, ...rest } = patch;
                if (Object.keys(rest).length > 0) {
                  return profileMutation.mutateAsync({
                    profileId,
                    patch: { ...rest, expectedVersion: _v },
                  });
                }
                return { ok: true as const, version: profile.version };
              }
              return profileMutation.mutateAsync({ profileId, patch });
            }}
            onSwitch={(id) => switchMutation.mutate(id)}
            onOpenAdmin={() => goTab("admin")}
            onShowIntro={() => {
              setIntroDismissed(false);
              setIntroForced(true);
            }}
            editMode={editMode}
            onToggleEditMode={() => setEditMode((v) => !v)}
            privacy={{
              deviceOnly,
              hasVault: vault != null,
              syncCiphertext: data.syncCiphertext,
              onEnableDeviceOnly: () => void enableDeviceOnly(),
              onDisableDeviceOnly: () => void disableDeviceOnly(),
              onSaveSync: async (passphrase: string) => {
                const current: VaultData =
                  vault ??
                  ({
                    resumeText: (effProfile ?? profile).resumeText,
                    notes: Object.fromEntries(
                      (data?.leads ?? []).filter((l) => l.notes).map((l) => [String(l.id), l.notes]),
                    ),
                  } as VaultData);
                const ciphertext = await encryptVault(passphrase, current);
                await api.saveEncryptedSync({ profileId: profile.id, ciphertext });
                if (!deviceOnly) {
                  saveVault(current);
                  setDeviceOnly(true);
                }
                invalidate();
              },
              onLoadSync: async (passphrase: string) => {
                if (!data.syncCiphertext) throw new Error("no sync data");
                const loaded = await decryptVault(passphrase, data.syncCiphertext);
                saveVault(loaded);
                setDeviceOnly(true);
                await api.purgeSensitiveFromServer({ profileId: profile.id });
                invalidate();
              },
              onDeleteSync: async () => {
                await api.deleteEncryptedSync({ profileId: profile.id });
                invalidate();
              },
              onExport: () => {
                const payload = {
                  exportedFrom: "JobTicker",
                  profile: {
                    name: profile.name,
                    homeLabel: profile.homeLabel,
                    roles: profile.roles,
                    payFloorHourly: profile.payFloorHourly,
                    strongPayHourly: profile.strongPayHourly,
                    maxDistanceMi: profile.maxDistanceMi,
                  },
                  resumeText: (effProfile ?? profile).resumeText,
                  tracker: (data?.leads ?? [])
                    .filter((l) => l.applied || l.saved || l.notes)
                    .map((l) => ({
                      title: l.title,
                      company: l.company,
                      applied: l.applied,
                      stage: l.stage,
                      source: l.source,
                      saved: l.saved,
                      notes: deviceOnly && vault ? (vault.notes[String(l.id)] ?? "") : l.notes,
                    })),
                };
                const blob = new Blob([JSON.stringify(payload, null, 2)], {
                  type: "application/json",
                });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = "jobticker-my-data.json";
                a.click();
                URL.revokeObjectURL(url);
              },
              onDeleteDeviceData: () => {
                try {
                  window.localStorage.removeItem(vaultKey(profile.id));
                  window.localStorage.removeItem(privacyKey(profile.id));
                } catch {
                  // ignore
                }
                setVault(null);
                setDeviceOnlyState(false);
              },
            }}
          />
        )}

        {tab === "admin" && data.isAdmin && <AdminPanel data={data} />}

        {tab === "how" && (
          <section aria-label="About JobTicker" className="space-y-4">
            <div className={`${boxCls} leading-relaxed`}>
              <h2 className={sectionTitleCls}>About JobTicker</h2>
              <p className="mt-2 text-[var(--dim)]">
                JobTicker keeps one job list for you: jobs that fit the pay,
                distance, and kinds of work you set in Settings, checked to
                make sure they are still open.
              </p>
              <p className="mt-1.5 text-[var(--dim)]">
                Right now this list holds {stats.total} jobs, within{" "}
                {profile.maxDistanceMi} mi of {profile.homeLabel}, at $
                {profile.payFloorHourly}/hr and up.
              </p>
            </div>

            <div className={`${boxCls} leading-relaxed`}>
              <h2 className={sectionTitleCls}>The basics</h2>
              <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[var(--dim)]">
                <li>Home shows your newest matches and top picks.</li>
                <li>Search holds the full list. Save the jobs you want to keep, and tick Applied on the ones you apply to.</li>
                <li>Applied jobs live in My Jobs, where you can track where each one stands.</li>
                <li>Your list is checked regularly, and again with every refresh. A job whose posting has closed comes off the list; saved and applied jobs are never removed.</li>
                <li>JobTicker never applies for you and never contacts an employer.</li>
              </ul>
            </div>

            <div className={`${boxCls} leading-relaxed`}>
              <h2 className={sectionTitleCls}>Where listings come from</h2>
              <p className="mt-2 text-[var(--dim)]">
                Every refresh checks the same standing sources, employer
                postings first. A listing counts as verified only when its
                employer's own posting was read; bulletin and feed finds
                stay unverified until that posting confirms them.
              </p>
              <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[var(--dim)]">
                <li>
                  Employer postings first, through their own career pages
                  and ATS feeds (Greenhouse, Lever, Ashby,
                  SmartRecruiters, Workable, Workday, Paylocity, Paycor,
                  PeopleAdmin).
                </li>
                <li>
                  Local workforce bulletins and job feeds for your area,
                  plus the wider boards (Indeed, LinkedIn Jobs, Jooble,
                  ZipRecruiter, SimplyHired, Snagajob) and general web
                  search. Bulletin and feed finds stay unverified until
                  the employer's own posting confirms them.
                </li>
                <li>
                  A listing outside your pay, distance, or role settings
                  is not thrown away: it shows up under "Outside my
                  settings" with the mismatch named in plain words, and
                  you decide.
                </li>
              </ul>
            </div>

            <div className={`${boxCls} leading-relaxed`}>
              <h2 className={sectionTitleCls}>Your account</h2>
              <p className="mt-2 text-[var(--dim)]">
                You are signed in as {data.signedInUsername ?? "your account"}.
                Your pay, distance, and role settings, your resume, and your
                account options all live in Settings.
              </p>
            </div>

            <div className={`${boxCls} leading-relaxed`}>
              <h2 className={sectionTitleCls}>Privacy policy</h2>
              <div className="mt-2">
                <PrivacyPolicy />
              </div>
            </div>
          </section>
        )}
        </main>
      </div>

      {hideTarget && (
        <HideFeedbackSheet
          lead={hideTarget}
          reasons={hideReasons}
          note={hideNote}
          busy={hideMutation.isPending}
          error={hideError}
          onToggleReason={(r) =>
            setHideReasons((prev) => (prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r]))
          }
          onNote={setHideNote}
          onSubmit={() =>
            hideMutation.mutate({ leadId: hideTarget.id, reasons: hideReasons, note: hideNote.trim() })
          }
          onSkip={() => hideMutation.mutate({ leadId: hideTarget.id, reasons: [], note: "" })}
          onCancel={() => setHideTarget(null)}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          leads={mainVisible}
          onClose={() => setPaletteOpen(false)}
          onGoTab={goTab}
          onOpenLead={openLeadFromHome}
          onReload={() => refreshMutation.mutate()}
          reloading={refreshMutation.isPending || huntInFlight}
        />
      )}

      {chatOpen && (
        <AssistantChat
          key={profile.id}
          profileId={profile.id}
          profileName={profile.name}
          deviceOnly={deviceOnly}
          onClose={() => setChatOpen(false)}
        />
      )}

      {dockExpanded && !dockCollapsed && (
        <button
          type="button"
          aria-label="Close navigation menu"
          onClick={() => setDockExpanded(false)}
          className="fixed inset-0 z-30 cursor-default"
        />
      )}
      <div
        className={`pointer-events-none fixed inset-x-0 bottom-safe-offset-3 z-40 flex px-3 transition-all duration-300 ${
          dockCollapsed ? "justify-start" : "justify-center"
        }`}
      >
        {dockCollapsed ? (
          <button
            type="button"
            onClick={restoreDock}
            aria-label="Home — show full navigation"
            aria-current={tab === "home" ? "page" : undefined}
            className="jt-dock-in pointer-events-auto flex h-14 w-14 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bar-bg)]/90 text-[var(--text)] shadow-[0_14px_36px_rgba(10,30,55,0.42)] backdrop-blur-md [&_svg]:h-[26px] [&_svg]:w-[26px]"
          >
            <TabIcon id="home" />
            <span className="sr-only">Home</span>
          </button>
        ) : (
          <nav
            aria-label="Bottom dock navigation"
            className="jt-dock-in pointer-events-auto relative flex w-full max-w-[24rem] items-stretch justify-between gap-1 rounded-full border border-[var(--border)] bg-[var(--bar-bg)]/90 px-2 py-1.5 shadow-[0_14px_36px_rgba(10,30,55,0.36)] backdrop-blur-md"
          >
            {dockExpanded && (
              <div
                role="group"
                aria-label="More navigation"
                className="absolute inset-x-0 bottom-full mb-3 rounded-[1.75rem] border border-[var(--border)] bg-[var(--bar-bg)] p-2 shadow-[0_18px_44px_rgba(10,30,55,0.38)]"
              >
                <button
                  type="button"
                  onClick={() => {
                    setChatOpen((v) => !v);
                    setDockExpanded(false);
                  }}
                  aria-expanded={chatOpen}
                  aria-label={chatOpen ? "Close assistant chat — Ask the assistant" : "Open assistant chat — Ask the assistant"}
                  className="jt-btn-gradient mb-2 flex w-full items-center gap-3 rounded-3xl px-4 py-3 text-left text-white [&_svg]:h-[24px] [&_svg]:w-[24px]"
                >
                  <ChatIcon />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-black leading-tight">Ask the assistant</span>
                    <span className="block text-xs font-semibold leading-tight opacity-90">Chat with the assistant</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditMode((v) => !v);
                    setDockExpanded(false);
                  }}
                  aria-pressed={editMode}
                  aria-label={editMode ? "Turn edit mode off" : "Turn edit mode on — move, resize, restyle, and pin notes to any part of the app"}
                  className="mb-2 flex w-full items-center gap-3 rounded-3xl border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-left text-[var(--text)]"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-black leading-tight">Edit mode {editMode ? "· on" : ""}</span>
                    <span className="block text-xs font-semibold leading-tight text-[var(--dim)]">Select, move, resize, and pin notes to any part of the app</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    goTab("hidden");
                    setDockExpanded(false);
                  }}
                  aria-current={tab === "hidden" ? "page" : undefined}
                  aria-label={`Hidden listings, ${leads.filter((l) => l.hidden).length} hidden`}
                  className="mb-2 flex w-full items-center gap-3 rounded-3xl border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-left text-[var(--text)]"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-black leading-tight">
                      Hidden listings{leads.filter((l) => l.hidden).length > 0 ? ` · ${leads.filter((l) => l.hidden).length}` : ""}
                    </span>
                    <span className="block text-xs font-semibold leading-tight text-[var(--dim)]">Listings you hid, the feedback you gave, and unhide</span>
                  </span>
                </button>
                <div className="grid grid-cols-3 gap-1">
                  {DOCK_OVERFLOW_TABS.flatMap((id) => {
                    const t = TABS.find((x) => x.id === id);
                    if (!t) return [];
                    const shortLabel = id === "how" ? "About" : id === "list" ? "My Jobs" : t.label;
                    const active = tab === id;
                    const tile = (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          goTab(id);
                          setDockExpanded(false);
                        }}
                        aria-pressed={active}
                        aria-current={active ? "page" : undefined}
                        aria-label={t.label}
                        className={`flex min-h-[4.25rem] flex-col items-center justify-center gap-1 rounded-3xl px-1 py-2 text-center text-[11px] leading-tight transition-colors [&_svg]:h-[22px] [&_svg]:w-[22px] ${
                          active
                            ? "bg-[var(--surface2)] font-black text-[var(--accent)]"
                            : "font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]"
                        }`}
                      >
                        <TabIcon id={id} />
                        <span className="w-full truncate text-center">{shortLabel}</span>
                      </button>
                    );
                    // Muse Referrals tile (owner profile only,
                    // 2026-12-15): same tile style and size as the
                    // other five, sitting in this same More grid
                    // right after Resume. It appears only on the
                    // owner profile (id 5); no other profile's More
                    // grid changes, and no existing tile moves.
                    if (id === "resume" && profile.id === 5) {
                      const claudeActive = tab === "claude";
                      return [
                        tile,
                        <button
                          key="claude"
                          type="button"
                          onClick={() => {
                            goTab("claude");
                            setDockExpanded(false);
                          }}
                          aria-pressed={claudeActive}
                          aria-current={claudeActive ? "page" : undefined}
                          aria-label="Muse Referrals"
                          className={`flex min-h-[4.25rem] flex-col items-center justify-center gap-1 rounded-3xl px-1 py-2 text-center text-[11px] leading-tight transition-colors [&_svg]:h-[22px] [&_svg]:w-[22px] ${
                            claudeActive
                              ? "bg-[var(--surface2)] font-black text-[var(--accent)]"
                              : "font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]"
                          }`}
                        >
                          <TabIcon id="claude" />
                          <span className="w-full truncate text-center">Muse Referrals</span>
                        </button>,
                      ];
                    }
                    return [tile];
                  })}
                </div>
              </div>
            )}
            {(
              [
                { id: "home", label: "Home", aria: "Home and Discovery" },
                { id: "search", label: "Search", aria: "Search Jobs" },
              ] as const
            ).map((slot) => {
              const active = tab === slot.id;
              return (
                <button
                  key={slot.id}
                  type="button"
                  onClick={() => {
                    goTab(slot.id);
                    setDockExpanded(false);
                  }}
                  aria-pressed={active}
                  aria-current={active ? "page" : undefined}
                  aria-label={slot.aria}
                  className={`flex h-[3.25rem] min-w-[3.3rem] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 text-[11px] leading-tight [&_svg]:h-[22px] [&_svg]:w-[22px] ${
                    active
                      ? "bg-[var(--surface2)] font-black text-[var(--accent)]"
                      : "font-bold text-[var(--dim)] hover:text-[var(--text)]"
                  }`}
                >
                  <TabIcon id={slot.id} />
                  <span>{slot.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setDockExpanded((v) => !v)}
              aria-expanded={dockExpanded}
              aria-pressed={dockExpanded || DOCK_OVERFLOW_TABS.includes(tab) || tab === "hidden" || tab === "claude"}
              aria-current={DOCK_OVERFLOW_TABS.includes(tab) || tab === "hidden" || tab === "claude" ? "page" : undefined}
              aria-label={dockExpanded ? "Hide more navigation" : "Show more navigation"}
              className={`flex h-[3.25rem] min-w-[3.3rem] flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 text-[11px] leading-tight ${
                dockExpanded || DOCK_OVERFLOW_TABS.includes(tab) || tab === "hidden" || tab === "claude"
                  ? "bg-[var(--surface2)] font-black text-[var(--accent)]"
                  : "font-bold text-[var(--dim)] hover:text-[var(--text)]"
              }`}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="19" cy="12" r="1.8" />
              </svg>
              <span>More</span>
            </button>
          </nav>
        )}
      </div>

      {/* Edit mode layer (per owner, 2026-12-08): mounted ONLY
          while edit mode is on. It adds the editing sidebar and
          the select / drag / resize / pin machinery on top of
          this exact app — nothing above changes behavior while
          it is off, and listings, links, saves, and the dock all
          keep working while it is on. */}
      {editMode && (
        <EditLayer
          profileId={profile.id}
          screen={tab}
          screens={[
            ...TABS.map((t) => ({ id: t.id as string, label: t.label as string })),
            ...(data.isAdmin ? [{ id: "admin", label: "Admin" }] : []),
          ]}
          onNavigate={(id) => goTab(id as TabId)}
          onExit={() => setEditMode(false)}
        />
      )}
    </div>
  );
}

// ---------- Account security (email + password reset) ----------------------------
// Lives in the Settings Account box. The email is used only for
// password-reset codes. The FIRST reset needs no verification (the
// email step is bypassed once, by the owner's choice); after that, a
// reset needs the one-time code emailed to the address on file. Both
// password boxes must match — the server checks too.

function AccountSecurity({ data }: { data: Bootstrap }) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] });
  const [email, setEmail] = useState(data.accountEmail ?? "");
  const [emailMsg, setEmailMsg] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailDirty, setEmailDirty] = useState(false);
  // Verified email change (launch-audit M25): the new address only
  // takes effect after a code emailed TO that address is entered.
  const [changeCode, setChangeCode] = useState("");
  const [changeToken, setChangeToken] = useState<string | null>(null);
  const changeDelivery = useEmailChangeDeliveryStatus(changeToken);
  const [changeBusy, setChangeBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [code, setCode] = useState("");
  const [resetMsg, setResetMsg] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [codeBusy, setCodeBusy] = useState(false);
  const [deliveryToken, setDeliveryToken] = useState<string | null>(null);
  const delivery = useResetDeliveryStatus(deliveryToken);
  const firstReset = !data.passwordResetDone;

  // Turn the watched delivery status into the line under the reset
  // box: the user sees whether the code email actually went out.
  useEffect(() => {
    if (delivery === "sent") {
      setResetError(null);
      setResetMsg(
        `Code emailed to ${data.accountEmail ?? "your email address"} — check your inbox, spam folder too. It expires in 10 minutes and works once.`,
      );
    } else if (delivery === "failed") {
      setResetMsg(null);
      setResetError(
        "That email could not be sent, so the code was cancelled. Check the email address above and try again.",
      );
    } else if (delivery === "unknown") {
      setResetMsg(null);
      setResetError("That code is no longer active. Email yourself a new code.");
    } else if (delivery === "timeout") {
      setResetError(null);
      setResetMsg(
        "The code email is taking a while to confirm. If nothing arrives in a few minutes, check spam or email yourself a new code.",
      );
    }
  }, [delivery, data.accountEmail]);

  // Keep the email box in step with the account (launch-audit
  // M11) unless the user is mid-edit.
  useEffect(() => {
    if (!emailDirty) setEmail(data.accountEmail ?? "");
  }, [data.accountEmail, emailDirty]);

  // Delivery watch for the email-change code, same shape as the
  // reset-code watch below.
  useEffect(() => {
    if (changeDelivery === "sent") {
      setEmailError(null);
      setEmailMsg(
        `Code emailed to ${email.trim()} — enter it below to finish the change. It expires in 10 minutes and works once.`,
      );
    } else if (changeDelivery === "failed") {
      setEmailMsg(null);
      setEmailError("That email could not be sent, so the code was cancelled. Check the address and try again.");
    } else if (changeDelivery === "unknown") {
      setEmailMsg(null);
      setEmailError("That code is no longer active. Email yourself a new code.");
    } else if (changeDelivery === "timeout") {
      setEmailError(null);
      setEmailMsg("The code email is taking a while to confirm. If nothing arrives in a few minutes, check spam or email yourself a new code.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changeDelivery]);

  const sendChangeCode = async () => {
    setEmailBusy(true);
    setEmailMsg(null);
    setEmailError(null);
    setChangeToken(null);
    try {
      const res = await api.requestEmailChangeCode({ email: email.trim() });
      if (res.ok) {
        setChangeToken(res.deliveryToken);
        setEmailMsg("Emailing your code…");
      } else {
        setEmailError(res.error ?? "The code could not be sent.");
      }
    } catch {
      setEmailError("The code could not be sent. Try again.");
    }
    setEmailBusy(false);
  };

  const confirmChange = async () => {
    if (changeCode.trim().length === 0) {
      setEmailError("Enter the code from the email first.");
      return;
    }
    setChangeBusy(true);
    setEmailMsg(null);
    setEmailError(null);
    try {
      const res = await api.confirmEmailChange({ code: changeCode.trim() });
      if (res.ok) {
        setEmailMsg(`Email changed. Reset codes now go to ${email.trim()}.`);
        setChangeCode("");
        setChangeToken(null);
        setEmailDirty(false);
        invalidate();
      } else {
        setEmailError(res.error ?? "That code was not right.");
      }
    } catch {
      setEmailError("The change could not be finished. Try again.");
    }
    setChangeBusy(false);
  };

  const removeEmail = async () => {
    setEmailBusy(true);
    setEmailMsg(null);
    setEmailError(null);
    try {
      const res = await api.setAccountEmail({ email: "" });
      if (res.ok) {
        setEmail("");
        setChangeCode("");
        setChangeToken(null);
        setEmailDirty(false);
        setEmailMsg("Email removed. Password resets by email are off until you add and verify an address.");
        invalidate();
      } else {
        setEmailError(res.error ?? "The email could not be removed.");
      }
    } catch {
      setEmailError("The email could not be removed. Try again.");
    }
    setEmailBusy(false);
  };

  const sendCode = async () => {
    setCodeBusy(true);
    setResetError(null);
    setResetMsg(null);
    setDeliveryToken(null);
    try {
      const res = await api.requestPasswordResetCode({});
      if (res.ok) {
        setDeliveryToken(res.deliveryToken);
        setResetMsg("Emailing your code…");
      } else {
        setResetError(res.error ?? "The code could not be sent.");
      }
    } catch {
      setResetError("The code could not be sent. Try again.");
    }
    setCodeBusy(false);
  };

  const doReset = async () => {
    setResetError(null);
    setResetMsg(null);
    // Signed-in resets prove the current password first
    // (launch-audit M25): a borrowed signed-in session can no
    // longer reset the password — and with it the account — on
    // its own.
    if (currentPassword.length === 0) {
      setResetError("Enter your current password first.");
      return;
    }
    if (newPassword.length < 6) {
      setResetError("The new password needs at least 6 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setResetError("The two passwords do not match. Type the same password in both boxes.");
      return;
    }
    if (!firstReset && code.trim().length === 0) {
      setResetError("Enter the code from your email, or tap “Email me a code” to get one.");
      return;
    }
    setResetBusy(true);
    try {
      const res = await api.resetPassword({
        currentPassword,
        newPassword,
        confirmPassword,
        ...(firstReset ? {} : { code: code.trim() }),
      });
      if (res.ok) {
        setResetMsg("Password changed. Use the new password next time you sign in.");
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
        setCode("");
        setDeliveryToken(null);
        invalidate();
      } else {
        setResetError(res.error ?? "The password could not be reset.");
      }
    } catch {
      setResetError("The password could not be reset. Try again.");
    }
    setResetBusy(false);
  };

  return (
    <div className="mt-5 border-t border-[var(--border)] pt-4">
      <h3 className={sectionTitleSmCls}>Email for password resets</h3>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Used only for reset codes. Nothing else. Changing it takes a code emailed to
        the NEW address — the change is not live until that code is entered.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <label className="sr-only" htmlFor="account-email">Email address</label>
        <input
          id="account-email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => { setEmail(e.target.value); setEmailDirty(true); }}
          placeholder="you@example.com"
          className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm sm:max-w-xs"
        />
        <button type="button" disabled={emailBusy} onClick={() => void sendChangeCode()} className={btnSecondary}>
          {emailBusy ? "Sending…" : "Email me a code"}
        </button>
        {(data.accountEmail ?? "") !== "" && (
          <button type="button" disabled={emailBusy} onClick={() => void removeEmail()} className={btnSecondary}>
            Remove email
          </button>
        )}
      </div>
      {changeToken && (
        <div className="mt-3 flex flex-wrap gap-2">
          <label className="sr-only" htmlFor="email-change-code">Verification code from the new email address</label>
          <input
            id="email-change-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            {...FIELDS.confirmEmailChange.code}
            value={changeCode}
            onChange={(e) => setChangeCode(e.target.value)}
            placeholder="6-digit code"
            className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm sm:max-w-xs"
          />
          <button type="button" disabled={changeBusy} onClick={() => void confirmChange()} className={btnPrimary}>
            {changeBusy ? "Confirming…" : "Confirm new email"}
          </button>
        </div>
      )}
      {emailMsg && (
        <p className="mt-2 text-sm text-[var(--dim)]" role="status">{emailMsg}</p>
      )}
      {emailError && (
        <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">{emailError}</p>
      )}

      <h3 className={`${sectionTitleSmCls} mt-5`}>Reset password</h3>
      {firstReset ? (
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          First reset — no code needed, just your current password. Later resets
          email you a code as well.
        </p>
      ) : (
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          Email yourself a code, then enter it with your current and new password.
        </p>
      )}
      <div className="mt-2 grid grid-cols-1 gap-3 sm:max-w-sm">
        <div>
          <label className={labelCls} htmlFor="reset-current-password">Current password</label>
          <input
            id="reset-current-password"
            type="password"
            autoComplete="current-password"
            {...FIELDS.resetPassword.currentPassword}
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className={inputCls}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor="reset-new-password">New password</label>
          <input
            id="reset-new-password"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className={inputCls}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor="reset-confirm-password">Confirm new password</label>
          <input
            id="reset-confirm-password"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className={inputCls}
          />
        </div>
        {!firstReset && (
          <div>
            <label className={labelCls} htmlFor="reset-code">Verification code from your email</label>
            <span className="flex gap-2">
              <input
                id="reset-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
              />
              <button
                type="button"
                disabled={codeBusy || delivery === "pending"}
                onClick={() => void sendCode()}
                aria-label="Email me a password reset code"
                className={btnSecondary}
              >
                {codeBusy || delivery === "pending" ? "Sending…" : "Email me a code"}
              </button>
            </span>
          </div>
        )}
      </div>
      {resetError && (
        <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">{resetError}</p>
      )}
      {resetMsg && (
        <p className="mt-2 text-sm text-[var(--dim)]" role="status">{resetMsg}</p>
      )}
      <button
        type="button"
        disabled={resetBusy}
        onClick={() => void doReset()}
        className={`${btnPrimary} mt-3`}
      >
        {resetBusy ? "Resetting…" : "Reset password"}
      </button>
    </div>
  );
}

// ---------- Admin approval toggle ----------------------------------------------
// Admin only, reversible (2026-12-08, per owner: "Just turn off
// admin approval for testing purposes"). Shown in the Admin panel
// AND in Settings → Account so the state is impossible to miss
// while it is off. Email verification stays on either way; only
// the admin-approval step is skipped while the toggle is off.
// Requests already pending stay pending — flipping the toggle
// never retroactively approves anyone.

function AdminApprovalToggle({ data }: { data: Bootstrap }) {
  const queryClient = useQueryClient();
  const toggleMutation = useMutation({
    mutationFn: async (requireApproval: boolean) =>
      api.setAdminApprovalRequirement({ requireApproval }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] }),
    onError: () => {},
  });
  return (
    <div>
      {!data.requireAdminApproval && (
        <p
          role="status"
          className="rounded-md border border-[var(--amber-bd)] bg-[var(--amber-bg)] px-3 py-2 text-sm font-semibold leading-relaxed text-[var(--amber-tx)]"
        >
          Admin approval is OFF for testing — new verified accounts are admitted automatically
        </p>
      )}
      <label className="mt-3 flex min-h-9 cursor-pointer items-start gap-2.5 text-sm">
        <input
          type="checkbox"
          checked={data.requireAdminApproval}
          disabled={toggleMutation.isPending}
          onChange={(e) => toggleMutation.mutate(e.target.checked)}
          aria-label="Require admin approval for new accounts"
          className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--accent)]"
        />
        <span>
          <span className="font-semibold">Require admin approval for new accounts</span>
          <span className="block text-xs font-normal leading-relaxed text-[var(--dim)]">
            {data.requireAdminApproval
              ? "On: after email verification, a join request waits here for your Approve or Deny before any account is created."
              : "Off (testing): after email verification, the account is created automatically — no approval step. Email verification is still required either way. Requests already waiting stay waiting; turning this off does not approve them."}
          </span>
        </span>
      </label>
      {toggleMutation.isPending && (
        <p className="mt-1.5 text-sm text-[var(--dim)]" role="status">
          Saving…
        </p>
      )}
      {toggleMutation.isError && (
        <p className="mt-1.5 text-sm text-[var(--red-tx)]" role="alert">
          That setting could not be saved. Try again.
        </p>
      )}
      {toggleMutation.isSuccess && !toggleMutation.isPending && (
        <p className="mt-1.5 text-sm text-[var(--dim)]" role="status">
          Saved.
        </p>
      )}
    </div>
  );
}

// ---------- Public source export + automation secrets ------------------------
// Admin only. The export button downloads ONE bundle file holding the
// privacy-scrubbed public version of the full source — the copy that
// is safe to publish (for example to a public GitHub repo). Personal
// data files, one-time actions, the reserved admin username, and all
// secret values are stripped server-side, a README is included, and
// the scrub is fail-closed: if anything personal survives, the
// server refuses and nothing downloads. The first account created
// on a fresh install from that bundle becomes the admin.


// The shared secrets scheduled automation presents instead of a
// sign-in. Only hashes are stored server-side; the plain values
// live in the schedule / crawl definitions. A fresh install starts
// with none set, so both automation paths refuse everything until
// the admin sets them here.
function AutomationSecretsSection() {
  const [crawlImportSecret, setCrawlImportSecret] = useState("");
  const [scheduleSecret, setScheduleSecret] = useState("");
  const [status, setStatus] = useState<
    { kind: "success" | "error"; text: string } | null
  >(null);
  const saveMutation = useMutation({
    mutationFn: async (input: {
      crawlImportSecret?: string;
      scheduleSecret?: string;
    }) => api.setAutomationSecrets(input),
    onSuccess: (res) => {
      setCrawlImportSecret("");
      setScheduleSecret("");
      const updated = [
        res.crawlImportSecretUpdated ? "crawl import secret" : null,
        res.scheduleSecretUpdated ? "schedule secret" : null,
      ].filter(Boolean);
      setStatus({
        kind: "success",
        text: `Saved. The new ${updated.join(" and ")} is in effect now; the old value no longer works. Put the plain value only in the schedule or crawl definition that presents it — never in the published source.`,
      });
    },
    onError: (err) =>
      setStatus({
        kind: "error",
        text:
          err instanceof Error
            ? err.message
            : "The secrets could not be saved. Try again.",
      }),
  });
  const save = () => {
    const crawl = crawlImportSecret.trim();
    const schedule = scheduleSecret.trim();
    if (crawl === "" && schedule === "") {
      setStatus({
        kind: "error",
        text: "Enter at least one new secret to save. Leave a field blank to keep its current secret.",
      });
      return;
    }
    if ((crawl !== "" && crawl.length < 16) || (schedule !== "" && schedule.length < 16)) {
      setStatus({
        kind: "error",
        text: "Each secret needs at least 16 characters — use a long random value.",
      });
      return;
    }
    setStatus(null);
    saveMutation.mutate({
      ...(crawl !== "" ? { crawlImportSecret: crawl } : {}),
      ...(schedule !== "" ? { scheduleSecret: schedule } : {}),
    });
  };
  return (
    <div className={boxCls}>
      <h2 className={sectionTitleCls}>Automation secrets</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        The shared secrets scheduled automation presents instead of a
        sign-in: the crawl import secret for crawl drop-offs, and the
        schedule secret for scheduled refreshes. Only hashes are stored
        here. No secret ships in the public source — a fresh install
        refuses both automation paths until its admin sets them here.
        Enter a new value to rotate it; leave a field blank to keep
        its current secret.
      </p>
      <div className="mt-3 space-y-3">
        <div>
          <label htmlFor="automation-crawl-secret" className="text-sm font-semibold">
            Crawl import secret
          </label>
          <input
            {...FIELDS.setAutomationSecrets.crawlImportSecret}
            id="automation-crawl-secret"
            type="password"
            autoComplete="new-password"
            value={crawlImportSecret}
            onChange={(e) => setCrawlImportSecret(e.target.value)}
            placeholder="New crawl import secret (16+ characters)"
            className={`${inputCls} mt-1`}
          />
        </div>
        <div>
          <label htmlFor="automation-schedule-secret" className="text-sm font-semibold">
            Schedule secret
          </label>
          <input
            {...FIELDS.setAutomationSecrets.scheduleSecret}
            id="automation-schedule-secret"
            type="password"
            autoComplete="new-password"
            value={scheduleSecret}
            onChange={(e) => setScheduleSecret(e.target.value)}
            placeholder="New schedule secret (16+ characters)"
            className={`${inputCls} mt-1`}
          />
        </div>
      </div>
      <button
        type="button"
        disabled={saveMutation.isPending}
        onClick={save}
        aria-label="Save automation secrets"
        className={`${btnPrimary} mt-3`}
      >
        {saveMutation.isPending ? "Saving…" : "Save automation secrets"}
      </button>
      {status?.kind === "success" && (
        <p role="status" className="mt-3 text-sm font-semibold text-[var(--green-tx)]">
          {status.text}
        </p>
      )}
      {status?.kind === "error" && (
        <p role="alert" className="mt-3 text-sm font-semibold text-[var(--red-tx)]">
          {status.text}
        </p>
      )}
    </div>
  );
}

// ---------- Admin panel ----------------------------------------------------------
// Admin only (the server only sends joinRequests / adminUsers to the
// admin account, and this view only renders for it). Join requests
// arrive here as alerts: the admin reads why each person wants to
// join and approves or denies. Approving creates their account with
// the password they chose and a blank profile of their own.

function AdminPanel({ data }: { data: Bootstrap }) {
  const queryClient = useQueryClient();
  // L9 (ported from the test copy, 2026-11-20): approve/deny feedback
  // is per request, keyed by request id, so each row shows its own
  // success or error instead of one shared panel message. Entries
  // survive the row moving down to the decided list.
  const [rowStatus, setRowStatus] = useState<
    Record<number, { kind: "success" | "error"; text: string }>
  >({});
  const decideMutation = useMutation({
    mutationFn: async (input: { requestId: number; decision: "approved" | "denied" }) =>
      api.decideJoinRequest(input),
    onSuccess: (res, input) => {
      queryClient.invalidateQueries({ queryKey: ["bootstrap"] });
      if (res.ok) {
        setRowStatus((prev) => ({
          ...prev,
          [input.requestId]: {
            kind: "success",
            text:
              input.decision === "approved"
                ? `Approved — ${res.username ?? "their"} account was created with a blank profile.`
                : `Denied — ${res.username ?? "that"} request was closed, nothing was created.`,
          },
        }));
      } else {
        setRowStatus((prev) => ({
          ...prev,
          [input.requestId]: {
            kind: "error",
            text: res.error ?? "That decision could not be saved. Try again.",
          },
        }));
      }
    },
    // Per-row error state above marks the failure handled, so it is
    // not shown a second time as a page-level notice.
    onError: (_err, input) =>
      setRowStatus((prev) => ({
        ...prev,
        [input.requestId]: {
          kind: "error",
          text: "That decision could not be saved. Try again.",
        },
      })),
  });
  const pending = data.joinRequests.filter((r) => r.status === "pending");
  const awaitingVerification = data.joinRequests.filter((r) => r.status === "pending_email");
  const decided = data.joinRequests.filter(
    (r) => r.status === "approved" || r.status === "denied",
  );

  return (
    <section aria-label="Admin panel" className="space-y-4">
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>Account approval</h2>
        <div className="mt-2">
          <AdminApprovalToggle data={data} />
        </div>
      </div>
      <AutomationSecretsSection />
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>Join requests</h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          {data.requireAdminApproval
            ? "Every request here has a verified email. Approve = account created with a blank profile; on their first sign-in they get the step-by-step introduction. Deny = nothing created."
            : "Admin approval is off for testing, so new requests are admitted automatically once their email is verified and will not wait here. The requests below verified before the toggle was turned off (or could not be auto-created) and still need your Approve or Deny."}
        </p>
        {pending.length === 0 ? (
          <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
            No requests waiting.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {pending.map((r) => (
              <li key={r.id} className={`${outlineCls} text-left`}>
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-bold">{r.username}</span>
                  <span className="text-xs text-[var(--dim)]">
                    Asked {fmtDateTime(r.createdAt)}
                  </span>
                </div>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  {r.email ? r.email : "No email on file (requested before email was required)"}
                  {r.emailVerified ? " · Email verified ✓" : ""}
                </p>
                <p className="mt-1.5 text-sm leading-relaxed whitespace-pre-wrap">{r.reason}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={decideMutation.isPending && decideMutation.variables?.requestId === r.id}
                    onClick={() => decideMutation.mutate({ requestId: r.id, decision: "approved" })}
                    aria-label={`Approve ${r.username}'s join request`}
                    className={btnPrimary}
                  >
                    Approve — create their account
                  </button>
                  <button
                    type="button"
                    disabled={decideMutation.isPending && decideMutation.variables?.requestId === r.id}
                    onClick={() => decideMutation.mutate({ requestId: r.id, decision: "denied" })}
                    aria-label={`Deny ${r.username}'s join request`}
                    className={btnSecondary}
                  >
                    Deny
                  </button>
                </div>
                {decideMutation.isPending && decideMutation.variables?.requestId === r.id && (
                  <p className="mt-2 text-sm text-[var(--dim)]" role="status">
                    Working on {r.username}&apos;s request…
                  </p>
                )}
                {rowStatus[r.id] && (
                  <p
                    className={`mt-2 text-sm font-semibold ${rowStatus[r.id]?.kind === "success" ? "text-[var(--green-tx)]" : "text-[var(--red-tx)]"}`}
                    role="status"
                  >
                    {rowStatus[r.id]?.text}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        {awaitingVerification.length > 0 && (
          <div className="mt-4 border-t border-[var(--border)] pt-3">
            <h3 className="text-sm font-bold">Waiting for email verification</h3>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              These people asked to join but have not entered their emailed code yet.
              {data.requireAdminApproval
                ? "They move up here for approval on their own once the email is verified — nothing for you to do."
                : "Their account is created automatically once the email is verified — nothing for you to do."}
            </p>
            <ul className="mt-2 divide-y divide-[var(--border)]">
              {awaitingVerification.map((r) => (
                <li key={r.id} className="py-2.5">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-semibold">{r.username}</span>
                    <span className="text-xs text-[var(--dim)]">{fmtDateTime(r.createdAt)}</span>
                  </div>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">{r.email}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {decided.length > 0 && (
        <div className={boxCls}>
          <h2 className={sectionTitleCls}>Decided requests</h2>
          <ul className="mt-2 divide-y divide-[var(--border)]">
            {decided.map((r) => (
              <li key={r.id} className="py-2.5">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-semibold">{r.username}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                      r.status === "approved"
                        ? "bg-[var(--green-bg)] text-[var(--green-tx)]"
                        : "bg-[var(--red-bg)] text-[var(--red-tx)]"
                    }`}
                  >
                    {r.status === "approved" ? "Approved" : "Denied"}
                  </span>
                  <span className="text-xs text-[var(--dim)]">{fmtDateTime(r.createdAt)}</span>
                </div>
                <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-[var(--dim)]">{r.reason}</p>
                {rowStatus[r.id] && (
                  <p
                    className={`mt-1 text-sm font-semibold ${rowStatus[r.id]?.kind === "success" ? "text-[var(--green-tx)]" : "text-[var(--red-tx)]"}`}
                    role="status"
                  >
                    {rowStatus[r.id]?.text}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <UserSupportSection data={data} />

      <div className={boxCls}>
        <h2 className={sectionTitleCls}>Accounts</h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          Typical account details only — passwords are stored hashed and are
          never shown, and resumes, notes, and criteria stay the account's
          own. Deactivate pauses an account until you reactivate it. Ban
          blocks sign-in until you lift it. Delete login only removes the
          sign-in and keeps the profile and its jobs, ready to link to a
          fresh account below. Delete removes the account and its profile
          for good.
        </p>
        <ul className="mt-2 divide-y divide-[var(--border)]">
          {data.adminUsers.map((u) => (
            <AdminAccountRow key={u.id} u={u} />
          ))}
        </ul>
      </div>

      {data.orphanedProfiles.length > 0 && (
        <div className={boxCls}>
          <h2 className={sectionTitleCls}>Kept profiles — waiting for a fresh login</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            These profiles kept everything when their login was deleted:
            criteria, resume, settings, and jobs are all still here. Once
            the person has a fresh account (approve their new join request
            above), link it here and that account opens straight onto
            this profile instead of a blank one.
          </p>
          <ul className="mt-2 divide-y divide-[var(--border)]">
            {data.orphanedProfiles.map((p) => (
              <KeptProfileRow
                key={p.id}
                p={p}
                accounts={data.adminUsers.filter((u) => !u.isAdmin)}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// One kept profile in the admin panel's kept-profiles list: pick the
// fresh account it belongs to and link them. Linking points that
// account at this profile (its blank starter profile is removed when
// it is still untouched), so the person's next sign-in loads the
// kept criteria, resume, and jobs.
function KeptProfileRow({
  p,
  accounts,
}: {
  p: Bootstrap["orphanedProfiles"][number];
  accounts: Bootstrap["adminUsers"];
}) {
  const queryClient = useQueryClient();
  const [userId, setUserId] = useState<number | "">("");
  const assignMutation = useMutation({
    mutationFn: async () => {
      if (userId === "") throw new Error("Pick an account first.");
      return api.adminAssignKeptProfile({ userId, profileId: p.id });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] }),
    onError: () => {},
  });
  return (
    <li className="py-3 text-left">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-semibold">{p.name}</span>
        <span className="rounded bg-[var(--amber-bg)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--amber-tx)]">
          No login
        </span>
      </div>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        {p.homeLabel} · {p.leadCount} job{p.leadCount === 1 ? "" : "s"} kept
      </p>
      {accounts.length === 0 ? (
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          No fresh account to link yet. Approve their new join request
          first, then come back here.
        </p>
      ) : (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`kept-profile-account-${p.id}`}>
            Fresh account for {p.name}
          </label>
          <select
            id={`kept-profile-account-${p.id}`}
            value={userId === "" ? "" : String(userId)}
            onChange={(e) => setUserId(e.target.value === "" ? "" : Number(e.target.value))}
            className="rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-2 py-2 text-sm text-[var(--text)]"
          >
            <option value="">Pick the fresh account…</option>
            {accounts.map((a) => (
              <option key={a.id} value={String(a.id)}>
                {a.username} (currently on {a.profileName})
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={assignMutation.isPending || userId === ""}
            onClick={() => assignMutation.mutate()}
            aria-label={`Link ${p.name}'s kept profile to the picked account`}
            className={btnPrimary}
          >
            Link to this account
          </button>
        </div>
      )}
      {assignMutation.isError && (
        <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">
          That link could not be saved. Try again.
        </p>
      )}
      {assignMutation.isSuccess && (
        <p className="mt-2 text-sm text-[var(--dim)]" role="status">
          Linked. That account now opens onto this profile.
        </p>
      )}
    </li>
  );
}

// User support dashboard (admin only): every job flag and bug report
// users filed, open ones first. Removing a job deletes it from its
// owner's list and writes the removal into the admin's own
// removed-leads log; the closed list below is the running log of what
// was removed or dismissed, and when.
const REPORT_KIND_LABELS: Record<string, string> = {
  expired: "Expired",
  broken_link: "Broken link",
  job_deleted: "No longer posted",
  bug: "Bug report",
};

function UserSupportSection({ data }: { data: Bootstrap }) {
  const queryClient = useQueryClient();
  const resolveMutation = useMutation({
    mutationFn: async (input: { reportId: number; resolution: "remove_job" | "dismiss" }) =>
      api.adminResolveReport(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] }),
    onError: () => {},
  });
  const open = data.supportReports.filter((r) => r.status === "open");
  const closed = data.supportReports.filter((r) => r.status !== "open");
  const jobLine = (r: Bootstrap["supportReports"][number]) =>
    r.kind === "bug"
      ? "Bug report — no job attached"
      : `${r.leadTitle} · ${r.leadCompany} · ${r.leadLocation}`;
  return (
    <div className={boxCls}>
      <h2 className={sectionTitleCls}>User support</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Job flags and bug reports from every account. Remove takes the job off its
        owner&apos;s list and logs the removal in your removed-leads list. Dismiss just
        closes the report. A job its owner has applied to or saved is protected —
        Remove refuses it and the report stays open, the same rule the crawls follow.
      </p>
      {open.length === 0 ? (
        <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
          No open reports. You&apos;re all caught up.
        </p>
      ) : (
        <ul className="mt-3 space-y-3">
          {open.map((r) => (
            <li key={r.id} className={`${outlineCls} text-left`}>
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span
                  className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                    r.kind === "bug"
                      ? "bg-[var(--blue-bg)] text-[var(--blue-tx)]"
                      : "bg-[var(--amber-bg)] text-[var(--amber-tx)]"
                  }`}
                >
                  {REPORT_KIND_LABELS[r.kind] ?? r.kind}
                </span>
                <span className="font-bold">{jobLine(r)}</span>
              </div>
              <p className="mt-1 text-sm text-[var(--dim)]">
                Reported by {r.reporterUsername || "a user"} · {fmtDateTime(r.createdAt)}
                {r.leadProfileName ? ` · on ${r.leadProfileName}'s list` : ""}
                {r.kind !== "bug" && !r.leadStillExists ? " · job already gone" : ""}
              </p>
              {r.note && (
                <p className="mt-1.5 text-sm leading-relaxed whitespace-pre-wrap">{r.note}</p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                {r.kind !== "bug" && r.leadStillExists && (
                  <button
                    type="button"
                    disabled={resolveMutation.isPending}
                    onClick={() =>
                      resolveMutation.mutate({ reportId: r.id, resolution: "remove_job" })
                    }
                    aria-label={`Remove the job reported in report ${r.id}`}
                    className={btnPrimary}
                  >
                    Remove this job
                  </button>
                )}
                <button
                  type="button"
                  disabled={resolveMutation.isPending}
                  onClick={() =>
                    resolveMutation.mutate({ reportId: r.id, resolution: "dismiss" })
                  }
                  aria-label={`Dismiss report ${r.id}`}
                  className={btnSecondary}
                >
                  Dismiss
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {resolveMutation.isError && (
        <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">
          {resolveMutation.error instanceof Error && resolveMutation.error.message
            ? resolveMutation.error.message
            : "That could not be saved. Try again."}
        </p>
      )}
      {closed.length > 0 && (
        <>
          <h3 className={`${sectionTitleSmCls} mt-5`}>Report log</h3>
          <ul className="mt-2 divide-y divide-[var(--border)]">
            {closed.map((r) => (
              <li key={r.id} className="py-2.5">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                      r.status === "removed"
                        ? "bg-[var(--red-bg)] text-[var(--red-tx)]"
                        : "bg-[var(--chip)] text-[var(--dim)]"
                    }`}
                  >
                    {r.status === "removed" ? "Job removed" : "Dismissed"}
                  </span>
                  <span className="font-semibold">{jobLine(r)}</span>
                </div>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  {REPORT_KIND_LABELS[r.kind] ?? r.kind} · reported by{" "}
                  {r.reporterUsername || "a user"} · {fmtDateTime(r.createdAt)}
                  {r.resolvedAt ? ` · closed ${fmtDateTime(r.resolvedAt)}` : ""}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

// One account in the admin Accounts list, with its moderation
// controls. Admin accounts render read-only: the panel can never ban,
// deactivate, or delete the admin (the server refuses it too).
function AdminAccountRow({ u }: { u: Bootstrap["adminUsers"][number] }) {
  const queryClient = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmLoginOnly, setConfirmLoginOnly] = useState(false);
  const statusMutation = useMutation({
    mutationFn: async (status: "active" | "deactivated" | "banned") =>
      api.adminSetAccountStatus({ userId: u.id, status }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] }),
    onError: () => {},
  });
  const deleteMutation = useMutation({
    mutationFn: async () => api.adminDeleteAccount({ userId: u.id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] }),
    onError: () => {},
  });
  const loginOnlyMutation = useMutation({
    mutationFn: async () => api.adminDeleteLoginOnly({ userId: u.id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] }),
    onError: () => {},
  });
  const busy = statusMutation.isPending || deleteMutation.isPending || loginOnlyMutation.isPending;
  const statusChip =
    u.status === "banned"
      ? "bg-[var(--red-bg)] text-[var(--red-tx)]"
      : u.status === "deactivated"
        ? "bg-[var(--amber-bg)] text-[var(--amber-tx)]"
        : "bg-[var(--green-bg)] text-[var(--green-tx)]";
  const statusLabel =
    u.status === "banned" ? "Banned" : u.status === "deactivated" ? "Deactivated" : "Active";
  return (
    <li className="py-3 text-left">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-semibold">{u.username}</span>
        {u.isAdmin && (
          <span className="rounded bg-[var(--blue-bg)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--blue-tx)]">
            Admin
          </span>
        )}
        <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${statusChip}`}>
          {statusLabel}
        </span>
      </div>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Profile: {u.profileName} · Joined {fmtDateTime(u.createdAt)} · {u.leadCount} job
        {u.leadCount === 1 ? "" : "s"} · {u.email ? u.email : "no email on file"}
      </p>
      {u.isAdmin ? (
        <p className="mt-1.5 text-sm text-[var(--dim)]">
          The admin account — it can't be banned, deactivated, or deleted here.
        </p>
      ) : confirmLoginOnly ? (
        <div className="mt-2.5">
          <p className="text-sm leading-relaxed">
            Delete only {u.username}&apos;s login? They can no longer sign in
            with it, but their profile — criteria, resume, settings, and all{" "}
            {u.leadCount} job{u.leadCount === 1 ? "" : "s"} — is kept. It
            waits below under Kept profiles until you link a fresh account
            to it.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => loginOnlyMutation.mutate()}
              aria-label={`Delete only ${u.username}'s login and keep their profile`}
              className={btnPrimary}
            >
              Delete login only — keep profile
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmLoginOnly(false)}
              aria-label={`Cancel deleting ${u.username}'s login`}
              className={btnSecondary}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : confirmDelete ? (
        <div className="mt-2.5">
          <p className="text-sm leading-relaxed">
            Delete {u.username} permanently? Their account, profile, and jobs are removed and
            can't be brought back.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => deleteMutation.mutate()}
              aria-label={`Delete ${u.username}'s account permanently`}
              className="rounded-md bg-[var(--red-tx)] px-3 py-2 text-sm font-semibold text-white"
            >
              Delete permanently
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmDelete(false)}
              aria-label={`Cancel deleting ${u.username}'s account`}
              className={btnSecondary}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {u.status !== "active" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => statusMutation.mutate("active")}
              aria-label={`Reactivate ${u.username}'s account`}
              className={btnPrimary}
            >
              Reactivate
            </button>
          )}
          {u.status === "active" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => statusMutation.mutate("deactivated")}
              aria-label={`Deactivate ${u.username}'s account`}
              className={btnSecondary}
            >
              Deactivate
            </button>
          )}
          {u.status !== "banned" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => statusMutation.mutate("banned")}
              aria-label={`Ban ${u.username}'s account`}
              className={btnSecondary}
            >
              Ban
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => statusMutation.mutate("active")}
              aria-label={`Lift the ban on ${u.username}'s account`}
              className={btnSecondary}
            >
              Lift ban
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirmLoginOnly(true)}
            aria-label={`Delete only ${u.username}'s login, keeping their profile and jobs`}
            className={btnSecondary}
          >
            Delete login only
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirmDelete(true)}
            aria-label={`Delete ${u.username}'s account`}
            className={btnSecondary}
          >
            Delete account
          </button>
        </div>
      )}
      {(statusMutation.isError || deleteMutation.isError || loginOnlyMutation.isError) && (
        <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">
          That change could not be saved. Try again.
        </p>
      )}
    </li>
  );
}

// ---------- Privacy & security controls -----------------------------------------
// The user's controls for the security model: device-only storage for
// the sensitive text (resume + tracker notes), opt-in end-to-end
// encrypted sync, an export of their own data, and deletion of the
// device copy. The status list at the top states plainly who holds
// what, so the promise is checkable, not just claimed.

interface PrivacyBundle {
  deviceOnly: boolean;
  hasVault: boolean;
  syncCiphertext: string | null;
  onEnableDeviceOnly: () => void;
  onDisableDeviceOnly: () => void;
  onSaveSync: (passphrase: string) => Promise<void>;
  onLoadSync: (passphrase: string) => Promise<void>;
  onDeleteSync: () => Promise<void>;
  onExport: () => void;
  onDeleteDeviceData: () => void;
}

function PrivacyControls({ privacy }: { privacy: PrivacyBundle }) {
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteDevice, setConfirmDeleteDevice] = useState(false);
  const syncOn = privacy.syncCiphertext != null;

  const run = async (label: string, fn: () => Promise<void>, ok: string) => {
    setBusy(label);
    setMsg(null);
    setError(null);
    try {
      await fn();
      setMsg(ok);
    } catch {
      setError(
        label === "load"
          ? "That passphrase could not decrypt the synced copy. Check it and try again — nothing was changed."
          : "That could not be done just now. Nothing was changed. Try again.",
      );
    }
    setBusy("");
  };

  return (
    <div className={boxCls}>
      <h2 className={sectionTitleCls}>Privacy &amp; security</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Not tracked. Not stored by the owner. Who holds what:
      </p>
      <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-[var(--dim)]">
        <li>
          <strong className="text-[var(--text)]">the admin sees:</strong> usernames only.
          Never password, resume, or notes.
        </li>
        <li>
          <strong className="text-[var(--text)]">Server holds:</strong> account,
          criteria, leads, tracker — only for you, signed in.
          {privacy.deviceOnly
            ? " Resume and notes are NOT on it right now."
            : " Resume and notes are on it until you move them below."}
        </li>
        <li>
          <strong className="text-[var(--text)]">This device holds:</strong>{" "}
          {privacy.deviceOnly
            ? "your resume and notes — here only."
            : "nothing yet. Turn on device-only below."}
        </li>
        <li>
          <strong className="text-[var(--text)]">Employers / boards:</strong> only when
          you tap Apply.
        </li>
      </ul>

      <h3 className={`${sectionTitleSmCls} mt-5`}>Device-only storage for your resume &amp; notes</h3>
      {privacy.deviceOnly ? (
        <>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]" role="status">
            On — resume and notes live only here. Clearing browser data deletes them, so
            export a backup below.
          </p>
          <button
            type="button"
            disabled={busy !== ""}
            onClick={() => void run("off", async () => privacy.onDisableDeviceOnly(), "Device-only storage is off. Your resume and notes were saved back to your account.")}
            className={`${btnSecondary} mt-3`}
          >
            {busy === "off" ? "Working…" : "Move back to my account"}
          </button>
        </>
      ) : (
        <>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            Move resume + notes off the server, onto this device only. Criteria and
            tracker stay on your account.
          </p>
          <button
            type="button"
            disabled={busy !== ""}
            onClick={() => void run("on", async () => privacy.onEnableDeviceOnly(), "Done. Your resume and notes are now stored only on this device and were cleared from the server.")}
            className={`${btnPrimary} mt-3`}
          >
            {busy === "on" ? "Working…" : "Move my resume & notes to this device only"}
          </button>
        </>
      )}

      <h3 className={`${sectionTitleSmCls} mt-5`}>Encrypted sync (optional, off by default)</h3>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Encrypted on this device with your passphrase. The server stores only scrambled
        data it cannot read. Forget the passphrase and it cannot be recovered.
      </p>
      <div className="mt-2 grid grid-cols-1 gap-3 sm:max-w-sm">
        <div>
          <label className={labelCls} htmlFor="sync-passphrase">Sync passphrase</label>
          <input
            id="sync-passphrase"
            type="password"
            autoComplete="new-password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            className={inputCls}
          />
        </div>
        {!syncOn && (
          <div>
            <label className={labelCls} htmlFor="sync-confirm-passphrase">Confirm sync passphrase</label>
            <input
              id="sync-confirm-passphrase"
              type="password"
              autoComplete="new-password"
              value={confirmPassphrase}
              onChange={(e) => setConfirmPassphrase(e.target.value)}
              className={inputCls}
            />
          </div>
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {!syncOn ? (
          <button
            type="button"
            disabled={busy !== "" || passphrase.length < 8 || passphrase !== confirmPassphrase}
            onClick={() => void run("save", () => privacy.onSaveSync(passphrase), "Encrypted sync is on. Only ciphertext is stored on the server; enter this passphrase on another device to load your copy there.")}
            className={btnPrimary}
          >
            {busy === "save" ? "Encrypting…" : "Turn on encrypted sync"}
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={busy !== "" || passphrase.length < 8}
              onClick={() => void run("save", () => privacy.onSaveSync(passphrase), "Synced copy updated — still encrypted, still unreadable on the server.")}
              className={btnPrimary}
            >
              {busy === "save" ? "Encrypting…" : "Update synced copy"}
            </button>
            <button
              type="button"
              disabled={busy !== "" || passphrase.length < 8}
              onClick={() => void run("load", () => privacy.onLoadSync(passphrase), "Loaded. Your resume and notes from the synced copy are now on this device, and the server copies were cleared.")}
              className={btnSecondary}
            >
              {busy === "load" ? "Decrypting…" : "Load synced copy onto this device"}
            </button>
            <button
              type="button"
              disabled={busy !== ""}
              onClick={() => void run("del", () => privacy.onDeleteSync(), "Sync is off and the stored ciphertext was deleted. Your device copy is untouched.")}
              className={btnSecondary}
            >
              {busy === "del" ? "Working…" : "Turn sync off"}
            </button>
          </>
        )}
      </div>
      {!syncOn && passphrase.length > 0 && passphrase.length < 8 && (
        <p className="mt-2 text-sm text-[var(--dim)]">Use at least 8 characters for the sync passphrase.</p>
      )}
      {!syncOn && confirmPassphrase.length > 0 && passphrase !== confirmPassphrase && (
        <p className="mt-2 text-sm text-[var(--dim)]">The two passphrases do not match yet.</p>
      )}

      <h3 className={`${sectionTitleSmCls} mt-5`}>Your copy, your call</h3>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={privacy.onExport} className={btnSecondary}>
          Download my data (JSON)
        </button>
        {privacy.hasVault && !confirmDeleteDevice && (
          <button
            type="button"
            onClick={() => setConfirmDeleteDevice(true)}
            className={btnSecondary}
            aria-label="Delete the data stored on this device"
          >
            Delete data stored on this device…
          </button>
        )}
        {privacy.hasVault && confirmDeleteDevice && (
          <>
            <button
              type="button"
              onClick={() => {
                privacy.onDeleteDeviceData();
                setConfirmDeleteDevice(false);
                setMsg("The resume and notes stored on this device were deleted.");
              }}
              className="rounded-md border border-[var(--red-bd)] bg-[var(--red-bg)] px-4 py-2 text-sm font-semibold text-[var(--red-tx)]"
              aria-label="Confirm: permanently delete the data stored on this device"
            >
              Delete permanently
            </button>
            <button type="button" onClick={() => setConfirmDeleteDevice(false)} className={btnSecondary}>
              Cancel
            </button>
          </>
        )}
      </div>
      {error && (
        <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">{error}</p>
      )}
      {msg && (
        <p className="mt-2 text-sm text-[var(--dim)]" role="status">{msg}</p>
      )}
    </div>
  );
}

// ---------- Settings -------------------------------------------------------------

interface SettingsTabProps {
  data: Bootstrap;
  profile: Profile;
  settings: Bootstrap["settings"];
  onSettings: (patch: Record<string, unknown>) => void;
  onProfile: (profileId: number, patch: Record<string, unknown>) => Promise<{ ok: true; version: number }>;
  onSwitch: (profileId: number) => void;
  onOpenAdmin: () => void;
  onShowIntro: () => void;
  editMode: boolean;
  onToggleEditMode: () => void;
  privacy: PrivacyBundle;
}

// US home presets for new profiles: one tap fills the home label and
// coordinates for a metro anywhere in the country, so wildly
// different hunters (a nurse in Seattle, a dispatcher in Texas, a
// barista in Chicago…) can each start from their real home without
// looking up lat/lon. US coverage only, per the owner's brief.
const US_HOME_PRESETS: { label: string; lat: number; lon: number }[] = [
  { label: "Atlanta, GA 30303", lat: 33.749, lon: -84.388 },
  { label: "New York, NY 10001", lat: 40.7128, lon: -74.006 },
  { label: "Chicago, IL 60601", lat: 41.8781, lon: -87.6298 },
  { label: "Houston, TX 77002", lat: 29.7604, lon: -95.3698 },
  { label: "Phoenix, AZ 85004", lat: 33.4484, lon: -112.074 },
  { label: "Denver, CO 80202", lat: 39.7392, lon: -104.9903 },
  { label: "Seattle, WA 98101", lat: 47.6062, lon: -122.3321 },
  { label: "Miami, FL 33132", lat: 25.7617, lon: -80.1918 },
  { label: "Los Angeles, CA 90012", lat: 34.0522, lon: -118.2437 },
  { label: "Nashville, TN 37219", lat: 36.1627, lon: -86.7816 },
  { label: "Minneapolis, MN 55401", lat: 44.9778, lon: -93.265 },
  { label: "Portland, OR 97205", lat: 45.5152, lon: -122.6784 },
];

// ---------- Settings Place check (L6 UI caller) --------------------
// A direct caller for geocodeAddress, ported from the test copy:
// type a place, see the label and coordinates the app would use for
// it. Fresh lookups are throttled per account on the server
// (10/hour, keyed by account id); repeats inside 7 days come back
// from the cache and say so.
function PlaceCheck() {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (!query.trim()) {
      setResult(null);
      setError("Type a place or address first.");
      return;
    }
    setBusy(true);
    setResult(null);
    setError(null);
    try {
      const res = await api.geocodeAddress({ address: query.trim() });
      if (res.ok) {
        setResult(
          `${res.label} — ${res.lat?.toFixed(4)}, ${res.lon?.toFixed(4)}${res.cached ? " (from the recent-lookup cache — no new lookup used)" : ""}`,
        );
      } else {
        setError(res.error ?? "That place could not be looked up.");
      }
    } catch {
      setError("That place could not be looked up. Try again.");
    }
    setBusy(false);
  };
  return (
    <div className={boxCls}>
      <h2 className={sectionTitleCls}>Place check</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Look up a place or address to see the label and coordinates the app
        would use for it. Repeats within 7 days come from the cache; fresh
        lookups are limited to 10 an hour per account.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <input
          {...FIELDS.geocodeAddress.address}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Place or address to check"
          placeholder="the admin"
          className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
        />
        <button type="button" onClick={run} disabled={busy} aria-label="Check place" className={btnPrimary}>
          {busy ? "Checking…" : "Check place"}
        </button>
      </div>
      {result && (
        <p className="mt-2 text-sm text-[var(--green-tx)]" role="status">{result}</p>
      )}
      {error && (
        <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">{error}</p>
      )}
    </div>
  );
}

function SettingsTab({ data, profile, settings, onSettings, onProfile, onSwitch, onOpenAdmin, onShowIntro, editMode, onToggleEditMode, privacy }: SettingsTabProps) {
  const queryClient = useQueryClient();
  // Master recheck (per owner, 2026-12-08): the ONE on-demand
  // recheck control, kept quiet here in Crawl rules — one line,
  // one button, no panel, no list. Rechecking otherwise happens
  // automatically inside every crawl.
  const [recheckMsg, setRecheckMsg] = useState<string | null>(null);
  const recheckAllMutation = useMutation({
    mutationFn: async () => api.recheckAllListings({ profileId: profile.id }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["bootstrap"] });
      setRecheckMsg(
        res.alreadyRunning
          ? "A hunt is already running — it rechecks your listings as part of that run."
          : res.started
            ? "Recheck started — listings that are gone will come off your list, and older listings come back only if their posting is still open."
            : "There are no listings to recheck yet.",
      );
    },
    onError: (err) =>
      setRecheckMsg(err instanceof Error ? err.message : "The recheck could not be started. Try again."),
  });
  const huntRunningInSettings = data.crawlRuns.some((r) => r.status === "running");
  const [resumeDraft, setResumeDraft] = useState(profile.resumeText);
  const [resumeMsg, setResumeMsg] = useState<string | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  // The criteria form, built from a profile row. Kept as a builder
  // (not a one-time literal) so the form can RESYNC when the
  // server's values move (launch-audit M11): the old one-time
  // useState snapshot kept stale values forever, and a later Save
  // silently overwrote newer data saved elsewhere.
  const buildCrit = (p: Profile) => ({
    name: p.name,
    homeLabel: p.homeLabel,
    homeLat: String(p.homeLat),
    homeLon: String(p.homeLon),
    // Pay amounts are kept in the profile's chosen unit (per hour or
    // per year) and converted to hourly at save time.
    payType: (p.payType === "salary" ? "salary" : "hourly") as PayType,
    payFloorHourly: String(toPayDisplay(p.payFloorHourly, p.payType === "salary" ? "salary" : "hourly")),
    strongPayHourly: String(toPayDisplay(p.strongPayHourly, p.payType === "salary" ? "salary" : "hourly")),
    maxDistanceMi: String(p.maxDistanceMi),
    roles: p.roles,
    privateOnly: p.privateOnly,
    noManualLabor: p.noManualLabor,
    noGovernment: p.noGovernment,
    excludeContract: p.excludeContract,
    excludePartTime: p.excludePartTime,
    excludeCommission: p.excludeCommission,
    excludeWeekends: p.excludeWeekends,
    excludeNights: p.excludeNights,
    excludeOnCall: p.excludeOnCall,
    excludeDegree: p.excludeDegree,
    roleLevels: p.roleLevels as string[],
    workSetting: p.workSetting || "any",
    currentLevel: p.currentLevel || "",
    relativeLevel: p.relativeLevel || "any",
  });
  const [crit, setCritState] = useState(() => buildCrit(profile));
  // Optimistic concurrency (launch-audit M18): the version this
  // form loaded, sent back as expectedVersion on every save. The
  // server refuses a save whose version has moved, so a stale form
  // can never overwrite a newer one.
  const [knownVersion, setKnownVersion] = useState(profile.version);
  const [critDirty, setCritDirty] = useState(false);
  const [resumeDirty, setResumeDirty] = useState(false);
  const [staleWarning, setStaleWarning] = useState(false);
  const [critMsg, setCritMsg] = useState<string | null>(null);
  const [critSaving, setCritSaving] = useState(false);
  const [resumeSaving, setResumeSaving] = useState(false);
  const setCrit = (v: ReturnType<typeof buildCrit>) => {
    setCritDirty(true);
    setCritState(v);
  };
  // Resync on a server-side version change (M11): a form the user
  // has not touched follows the newest values; a form being edited
  // is left alone but flagged, and its save carries the old
  // version, so the server — not this form — has the last word.
  useEffect(() => {
    if (profile.version === knownVersion) return;
    if (!critDirty) setCritState(buildCrit(profile));
    if (!resumeDirty) setResumeDraft(profile.resumeText);
    if (critDirty || resumeDirty) setStaleWarning(true);
    setKnownVersion(profile.version);
    // buildCrit is a stable per-render builder over the same
    // profile; the version guard above is the real trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, knownVersion, critDirty, resumeDirty]);
  const [newProfile, setNewProfile] = useState({
    name: "",
    homeLabel: "",
    homeLat: "",
    homeLon: "",
    payType: "hourly" as PayType,
    payFloorHourly: "15",
    strongPayHourly: "20",
    maxDistanceMi: "20",
    roles: "",
    privateOnly: true,
    noManualLabor: true,
    noGovernment: true,
    excludeContract: false,
    excludePartTime: false,
    excludeCommission: false,
    excludeWeekends: false,
    excludeNights: false,
    excludeOnCall: false,
    excludeDegree: false,
    roleLevels: [] as string[],
    workSetting: "any",
    currentLevel: "",
    relativeLevel: "any",
  });

  const createMutation = useMutation({
    onError: () => {},
    mutationFn: async () =>
      api.createProfile({
        name: newProfile.name.trim(),
        homeLabel: newProfile.homeLabel.trim(),
        homeLat: Number(newProfile.homeLat),
        homeLon: Number(newProfile.homeLon),
        payFloorHourly: toPayHourly(Number(newProfile.payFloorHourly), newProfile.payType),
        strongPayHourly: toPayHourly(Number(newProfile.strongPayHourly), newProfile.payType),
        payType: newProfile.payType,
        maxDistanceMi: Number(newProfile.maxDistanceMi),
        roles: newProfile.roles,
        privateOnly: newProfile.privateOnly,
        noManualLabor: newProfile.noManualLabor,
        noGovernment: newProfile.noGovernment,
        excludeContract: newProfile.excludeContract,
        excludePartTime: newProfile.excludePartTime,
        excludeCommission: newProfile.excludeCommission,
        excludeWeekends: newProfile.excludeWeekends,
        excludeNights: newProfile.excludeNights,
        excludeOnCall: newProfile.excludeOnCall,
        excludeDegree: newProfile.excludeDegree,
        roleLevels: newProfile.roleLevels as ("entry" | "lead" | "coordinator" | "supervisor" | "manager" | "director" | "executive")[],
        workSetting: newProfile.workSetting as "any" | "desk" | "floor",
        currentLevel: newProfile.currentLevel as "" | "entry" | "lead" | "coordinator" | "supervisor" | "manager" | "director" | "executive",
        relativeLevel: newProfile.relativeLevel as "any" | "below" | "same" | "above",
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] }),
  });

  const pictureMutation = useMutation({
    mutationFn: async (file: File) => {
      const { dataBase64, mimeType } = await fileToBase64(file);
      return api.setProfilePicture({ profileId: profile.id, dataBase64, mimeType });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] }),
    onError: () => {},
  });
  const removePictureMutation = useMutation({
    mutationFn: async () => api.removeProfilePicture({ profileId: profile.id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] }),
    onError: () => {},
  });
  // Delete account: a two-step confirm keyed to the profile it targets,
  // so switching profiles mid-confirm can never aim it at the wrong one.
  // The final button stays disabled until the profile name is typed.
  const [deleteForId, setDeleteForId] = useState<number | null>(null);
  const [deleteName, setDeleteName] = useState("");
  // Why a save was not attempted, shown next to the form it belongs to.
  const [critError, setCritError] = useState<string | null>(null);
  const [newError, setNewError] = useState<string | null>(null);
  const deleteMutation = useMutation({
    mutationFn: async () => api.deleteProfile({ profileId: profile.id }),
    onError: () => {},
    onSuccess: () => {
      setDeleteForId(null);
      setDeleteName("");
      queryClient.invalidateQueries({ queryKey: ["bootstrap"] });
    },
  });
  const pictureSrc = profilePictureSrc(profile);
  // Settings is a menu of separate views, not one long scroll
  // (per user): the menu at the top picks one view and only that
  // view's sections render — the rest are hidden entirely.
  const [settingsView, setSettingsView] = useState<
    "account" | "privacy" | "profiles" | "display" | "criteria" | "resume" | "new-profile" | "help" | "delete" | "edit"
  >("account");

  const checkCls = "flex min-h-9 cursor-pointer items-center gap-2.5 text-sm font-medium";

  const criteriaFields = (
    values: typeof crit,
    setValues: (v: typeof crit) => void,
    prefix: string,
  ) => {
    // The same fields feed two actions: "new" creates a profile,
    // "crit" updates the active one. Each input takes its limits
    // from the schema of the action it will actually submit to.
    const F = prefix === "new" ? FIELDS.createProfile : FIELDS.updateProfile;
    const switchPayType = (t: PayType) => {
      if (t === values.payType) return;
      const floor = Number(values.payFloorHourly);
      const strong = Number(values.strongPayHourly);
      setValues({
        ...values,
        payType: t,
        payFloorHourly: Number.isFinite(floor)
          ? String(toPayDisplay(toPayHourly(floor, values.payType), t))
          : values.payFloorHourly,
        strongPayHourly: Number.isFinite(strong)
          ? String(toPayDisplay(toPayHourly(strong, values.payType), t))
          : values.strongPayHourly,
      });
    };
    return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div>
        <label className={labelCls} htmlFor={`${prefix}-name`}>Profile name</label>
        <input {...F.name} id={`${prefix}-name`} value={values.name} onChange={(e) => setValues({ ...values, name: e.target.value })} className={inputCls} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`${prefix}-home`}>Home (city, state ZIP)</label>
        <input {...F.homeLabel} id={`${prefix}-home`} value={values.homeLabel} onChange={(e) => setValues({ ...values, homeLabel: e.target.value })} className={inputCls} placeholder="the admin" />
      </div>
      <div className="sm:col-span-2">
        <AddressLookup
          idPrefix={prefix}
          onFound={(r) =>
            setValues({ ...values, homeLabel: r.label, homeLat: String(r.lat), homeLon: String(r.lon) })
          }
        />
      </div>
      <div>
        <label className={labelCls} htmlFor={`${prefix}-lat`}>Home latitude</label>
        <input {...F.homeLat} id={`${prefix}-lat`} inputMode="decimal" value={values.homeLat} onChange={(e) => setValues({ ...values, homeLat: e.target.value })} className={inputCls} placeholder="33.5877" />
      </div>
      <div>
        <label className={labelCls} htmlFor={`${prefix}-lon`}>Home longitude</label>
        <input {...F.homeLon} id={`${prefix}-lon`} inputMode="decimal" value={values.homeLon} onChange={(e) => setValues({ ...values, homeLon: e.target.value })} className={inputCls} placeholder="-84.1939" />
      </div>
      <div className="sm:col-span-2">
        <PayTypeToggle idPrefix={prefix} value={values.payType} onChange={switchPayType} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`${prefix}-floor`}>
          {values.payType === "salary" ? "Pay floor ($/yr)" : "Pay floor ($/hr)"}
        </label>
        <input {...F.payFloorHourly} id={`${prefix}-floor`} inputMode="decimal" value={values.payFloorHourly} onChange={(e) => setValues({ ...values, payFloorHourly: e.target.value })} className={inputCls} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`${prefix}-strong`}>
          {values.payType === "salary" ? "Strong pay ($/yr or more)" : "Strong pay ($/hr or more)"}
        </label>
        <input {...F.strongPayHourly} id={`${prefix}-strong`} inputMode="decimal" value={values.strongPayHourly} onChange={(e) => setValues({ ...values, strongPayHourly: e.target.value })} className={inputCls} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`${prefix}-dist`}>Max distance (miles)</label>
        <input {...F.maxDistanceMi} id={`${prefix}-dist`} inputMode="decimal" value={values.maxDistanceMi} onChange={(e) => setValues({ ...values, maxDistanceMi: e.target.value })} className={inputCls} />
      </div>
      <div className="sm:col-span-2">
        <label className={labelCls} htmlFor={`${prefix}-roles`}>Roles (comma separated)</label>
        <input {...F.roles} id={`${prefix}-roles`} value={values.roles} onChange={(e) => setValues({ ...values, roles: e.target.value })} className={inputCls} placeholder="Any roles, any field — e.g. registered nurse, electrician, teacher, developer" />
        <RoleSuggestions value={values.roles} onChange={(v) => setValues({ ...values, roles: v })} />
      </div>
      <div className="sm:col-span-2">
        <span className={labelCls}>Narrow the hunt (optional)</span>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Role levels to hunt">
          {(
            [
              ["entry", "Entry level"],
              ["lead", "Lead"],
              ["coordinator", "Coordinator"],
              ["supervisor", "Supervisor"],
              ["manager", "Manager"],
              ["director", "Director"],
              ["executive", "Executive"],
            ] as const
          ).map(([level, label]) => {
            const on = values.roleLevels.includes(level);
            return (
              <button
                key={level}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  setValues({
                    ...values,
                    roleLevels: on
                      ? values.roleLevels.filter((l) => l !== level)
                      : [...values.roleLevels, level],
                  })
                }
                className={`rounded-full border px-3 py-1.5 text-sm ${
                  on
                    ? "border-[var(--btn)] bg-[var(--btn)] font-bold text-[var(--btn-fg)]"
                    : "border-[var(--border)] bg-[var(--chip)] text-[var(--text)]"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-sm text-[var(--dim)]">
          Pick role levels to prefer. None picked means every level.
          Listings at other levels are not skipped: they still show in
          Search under “Outside my settings” with the level mismatch
          noted, so you can decide on them yourself.
          For manager roles, each posting's scope (one facility, one shift, or
          the whole operation) is noted on the lead when the posting states it.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className={labelCls} htmlFor={`${prefix}-curlevel`}>My current role level</label>
            <select
              id={`${prefix}-curlevel`}
              value={values.currentLevel}
              onChange={(e) => setValues({ ...values, currentLevel: e.target.value })}
              className={inputCls}
            >
              <option value="">Not set</option>
              <option value="entry">Entry level</option>
              <option value="lead">Lead</option>
              <option value="coordinator">Coordinator</option>
              <option value="supervisor">Supervisor</option>
              <option value="manager">Manager</option>
              <option value="director">Director</option>
              <option value="executive">Executive</option>
            </select>
          </div>
          <div>
            <span className={labelCls}>Compared to my current role</span>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Level compared to my current role">
              {(
                [
                  ["any", "No preference"],
                  ["below", "Below my current role"],
                  ["same", "Same level as my current role"],
                  ["above", "Above my current role"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={values.relativeLevel === value}
                  onClick={() => setValues({ ...values, relativeLevel: value })}
                  className={`rounded-full border px-3 py-1.5 text-sm ${
                    values.relativeLevel === value
                      ? "border-[var(--btn)] bg-[var(--btn)] font-bold text-[var(--btn-fg)]"
                      : "border-[var(--border)] bg-[var(--chip)] text-[var(--text)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <p className="mt-1.5 text-sm text-[var(--dim)]">
          Or skip the level list and pick relative to the job you have now:
          set your current level, then choose below, same, or above it. For
          example, a manager who wants roles below manager picks Manager and
          "Below my current role".
        </p>
        <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Desk or warehouse floor">
          {(
            [
              ["any", "Desk or floor — either"],
              ["desk", "Mostly desk"],
              ["floor", "Mostly out in the operation"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={values.workSetting === value}
              onClick={() => setValues({ ...values, workSetting: value })}
              className={`rounded-full border px-3 py-1.5 text-sm ${
                values.workSetting === value
                  ? "border-[var(--btn)] bg-[var(--btn)] font-bold text-[var(--btn-fg)]"
                  : "border-[var(--border)] bg-[var(--chip)] text-[var(--text)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1 sm:col-span-2">
        <label className={checkCls}>
          <input type="checkbox" checked={values.privateOnly} onChange={(e) => setValues({ ...values, privateOnly: e.target.checked })} className="h-5 w-5 accent-[var(--accent)]" />
          Private sector only
        </label>
        <label className={checkCls}>
          <input type="checkbox" checked={values.noManualLabor} onChange={(e) => setValues({ ...values, noManualLabor: e.target.checked })} className="h-5 w-5 accent-[var(--accent)]" />
          No manual labor
        </label>
        <label className={checkCls}>
          <input type="checkbox" checked={values.noGovernment} onChange={(e) => setValues({ ...values, noGovernment: e.target.checked })} className="h-5 w-5 accent-[var(--accent)]" />
          No government jobs
        </label>
      </div>
      <div className="sm:col-span-2">
        <ExclusionChecks
          values={values}
          onChange={(key, checked) => setValues({ ...values, [key]: checked })}
        />
      </div>
    </div>
    );
  };

  return (
    <section aria-label="Settings" className="space-y-4">
      <nav aria-label="Settings menu" className="flex flex-wrap gap-2">
        {(
          [
            ["account", "Account"],
            ["privacy", "Privacy & security"],
            ["profiles", "Profiles"],
            ["display", "Display"],
            ["criteria", "Criteria & home"],
            ["resume", "Resume"],
            ["new-profile", "New profile"],
            ["help", "Help & crawl rules"],
            ["edit", "Edit mode"],
            ["delete", "Delete account"],
          ] as const
        ).map(([view, label]) => (
          <button
            key={view}
            type="button"
            onClick={() => setSettingsView(view)}
            aria-pressed={settingsView === view}
            aria-label={`Show ${label} settings`}
            className={settingsView === view ? btnPrimary : btnSecondary}
          >
            {label}
          </button>
        ))}
      </nav>
      {settingsView === "account" && (
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>Account</h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          {data.signedInUsername
            ? `Signed in as ${data.signedInUsername}.`
            : "Not signed in."}
        </p>
        {data.isAdmin && (
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
            {data.requireAdminApproval
              ? "Admin account — join requests wait in the admin panel."
              : "Admin account — admin approval is off for testing, so new verified accounts are admitted automatically instead of waiting in the admin panel."}
          </p>
        )}
        {data.isAdmin && (
          <div className="mt-3 border-t border-[var(--border)] pt-3">
            <AdminApprovalToggle data={data} />
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {data.signedInUsername && (
            <button
              type="button"
              onClick={async () => {
                await api.signOut({});
                queryClient.invalidateQueries({ queryKey: ["bootstrap"] });
              }}
              className={btnSecondary}
            >
              Sign out
            </button>
          )}
          {data.isAdmin && (
            <button type="button" onClick={onOpenAdmin} className={btnPrimary}>
              Open admin panel
              {data.joinRequests.some((r) => r.status === "pending") &&
                ` (${data.joinRequests.filter((r) => r.status === "pending").length} waiting)`}
            </button>
          )}
        </div>
        {data.signedInUsername && <AccountSecurity data={data} />}
      </div>
      )}
      {settingsView === "privacy" && <PrivacyControls privacy={privacy} />}
      {settingsView === "edit" && (
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>Edit mode</h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          Edit mode adds an editing panel to this app — the real app, fully usable as
          it stands. Tap any part of a screen to select it, then drag it, resize it,
          restyle it, or pin a note to it saying what change you want. Edits are saved
          as a layer on top of the app: your jobs, tracker, and settings are never
          touched, and turning edit mode off (or Reset in the panel) puts every
          screen back exactly as it was.
        </p>
        <div className="mt-3">
          <button
            type="button"
            onClick={onToggleEditMode}
            aria-pressed={editMode}
            aria-label={editMode ? "Turn edit mode off" : "Turn edit mode on"}
            className={editMode ? btnSecondary : btnPrimary}
          >
            {editMode ? "Edit mode is on — turn it off" : "Turn edit mode on"}
          </button>
        </div>
      </div>
      )}
      {settingsView === "profiles" && (
      <>
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>Profiles</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Tap to switch. Each profile has its own jobs and resume.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {data.profiles.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onSwitch(p.id)}
              aria-pressed={p.id === profile.id}
              className={
                p.id === profile.id
                  ? btnPrimary
                  : btnSecondary
              }
            >
              {p.name} · {p.homeLabel}
            </button>
          ))}
        </div>
      </div>

      <div className={boxCls}>
        <h2 className={sectionTitleCls}>Profile picture</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Shown on Home. Change or remove anytime.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          {pictureSrc ? (
            <img
              src={pictureSrc}
              alt={`Current profile picture for ${profile.name}`}
              className="h-20 w-20 rounded-lg border border-[var(--border)] object-cover"
            />
          ) : (
            <div
              role="img"
              aria-label={`Current profile picture for ${profile.name}: initials`}
              className="flex h-20 w-20 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface2)] text-2xl font-bold text-[var(--accent)]"
            >
              {profileInitials(profile.name)}
            </div>
          )}
          <div className="flex flex-col items-start gap-2">
            <label
              htmlFor="profile-picture-file"
              className={`${btnPrimary} inline-block cursor-pointer px-5 py-2.5 text-center`}
            >
              {pictureMutation.isPending
                ? "Uploading…"
                : pictureSrc
                  ? "Change photo"
                  : "Choose a photo"}
            </label>
            <input
              id="profile-picture-file"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              aria-label="Choose a profile picture from your device"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) pictureMutation.mutate(file);
              }}
            />
            {pictureSrc && (
              <button
                type="button"
                disabled={removePictureMutation.isPending}
                onClick={() => removePictureMutation.mutate()}
                className={`${btnSecondary} px-5 py-2.5`}
              >
                {removePictureMutation.isPending ? "Removing…" : "Remove picture"}
              </button>
            )}
          </div>
        </div>
        {pictureMutation.isError && (
          <p className="mt-2 text-sm text-[var(--red-tx)]">
            That photo could not be saved. Use a JPG, PNG, WebP, or GIF under 10 MB and try
            again.
          </p>
        )}
        {removePictureMutation.isError && (
          <p className="mt-2 text-sm text-[var(--red-tx)]">
            The picture could not be removed. Try again.
          </p>
        )}
        {pictureMutation.isSuccess && (
          <p className="mt-2 text-sm text-[var(--dim)]" role="status">
            Picture saved. It now shows in the profile card on the dashboard.
          </p>
        )}
        {removePictureMutation.isSuccess && (
          <p className="mt-2 text-sm text-[var(--dim)]" role="status">
            Picture removed. The profile card shows initials again.
          </p>
        )}
      </div>
      </>
      )}
      {settingsView === "display" && (
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>Display settings</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Display only — scores and crawl do not change.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:max-w-sm">
          <div>
            <span className={labelCls} id="set-theme-label">Color scheme</span>
            <div aria-labelledby="set-theme-label">
              <ThemeControl
                id="settings-theme"
                theme={settings.theme === "light" || settings.theme === "dark" ? settings.theme : "system"}
                onTheme={(t) => onSettings({ theme: t })}
              />
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
              System follows your device. Light / Dark pin it.
            </p>
          </div>
          <div>
            <label className={labelCls} htmlFor="set-maxdist">Max distance to show</label>
            <select
              id="set-maxdist"
              value={settings.maxDistance == null ? "" : String(settings.maxDistance)}
              onChange={(e) =>
                onSettings({ maxDistance: e.target.value === "" ? null : Number(e.target.value) })
              }
              className={selectCls}
            >
              <option value="">Any distance</option>
              <option value="5">Within 5 miles</option>
              <option value="10">Within 10 miles</option>
              <option value="15">Within 15 miles</option>
              <option value="20">Within 20 miles</option>
            </select>
          </div>
          <label className={checkCls}>
            <input
              type="checkbox"
              checked={settings.hideApplied}
              onChange={(e) => onSettings({ hideApplied: e.target.checked })}
              className="h-5 w-5 accent-[var(--accent)]"
            />
            Hide applied leads
          </label>
          <label className={checkCls}>
            <input
              type="checkbox"
              checked={settings.compact}
              onChange={(e) => onSettings({ compact: e.target.checked })}
              className="h-5 w-5 accent-[var(--accent)]"
            />
            Compact view
          </label>
        </div>
      </div>
      )}
      {settingsView === "criteria" && (
      <>
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>{profile.name}'s criteria &amp; home</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          The crawl and scores follow these.
        </p>
        {profile.homeLat === 0 && profile.homeLon === 0 && (
          <p className="mt-2 rounded-md border border-[var(--amber-bd)] bg-[var(--amber-bg)] px-3 py-2 text-sm leading-relaxed text-[var(--amber-tx)]" role="status">
            This profile has no home location yet, so it can never get leads. Add your
            address below — “Find coordinates” fills in the latitude and longitude — then save.
          </p>
        )}
        {profile.homeLat !== 0 && !profile.roles.trim() && (
          <p className="mt-2 rounded-md border border-[var(--amber-bd)] bg-[var(--amber-bg)] px-3 py-2 text-sm leading-relaxed text-[var(--amber-tx)]" role="status">
            No roles are set yet, so the hunt has nothing to look for. Add at least one
            role below, then save.
          </p>
        )}
        {staleWarning && (
          <p className="mt-2 rounded-md border border-[var(--amber-bd)] bg-[var(--amber-bg)] px-3 py-2 text-sm leading-relaxed text-[var(--amber-tx)]" role="alert">
            This profile was changed somewhere else while this form was open, so the
            values here may be out of date. If a save is refused, reload to see the
            newest values before saving again.
          </p>
        )}
        <div className="mt-3">{criteriaFields(crit, setCrit, "crit")}</div>
        <button
          type="button"
          disabled={critSaving}
          onClick={async () => {
            if (!crit.name.trim()) {
              setCritError("Give the profile a name first.");
              return;
            }
            if (!crit.homeLabel.trim()) {
              setCritError("Add the home location (city, state ZIP) first.");
              return;
            }
            if (
              crit.homeLat.trim() === "" || !Number.isFinite(Number(crit.homeLat)) ||
              crit.homeLon.trim() === "" || !Number.isFinite(Number(crit.homeLon))
            ) {
              setCritError("Home latitude and longitude need to be numbers — use Find coordinates on your address above to fill them in.");
              return;
            }
            // Numbers are validated HERE, with a message naming the
            // field (launch-audit M10): the old save passed
            // Number(...) straight through, so "abc" became NaN and
            // the server's refusal arrived with no explanation — and
            // a good save got no confirmation either.
            const floorDisp = Number(crit.payFloorHourly);
            const strongDisp = Number(crit.strongPayHourly);
            const dist = Number(crit.maxDistanceMi);
            if (!Number.isFinite(floorDisp) || floorDisp < 0) {
              setCritError("Pay floor needs to be a number, 0 or more.");
              return;
            }
            if (!Number.isFinite(strongDisp) || strongDisp < 0) {
              setCritError("Strong pay needs to be a number, 0 or more.");
              return;
            }
            if (toPayHourly(strongDisp, crit.payType) < toPayHourly(floorDisp, crit.payType)) {
              setCritError("Strong pay cannot be lower than the pay floor.");
              return;
            }
            if (!Number.isFinite(dist) || dist < 1 || dist > 200) {
              setCritError("Max distance needs to be a number of miles between 1 and 200.");
              return;
            }
            setCritError(null);
            setCritMsg(null);
            setCritSaving(true);
            try {
              const res = await onProfile(profile.id, {
                name: crit.name.trim(),
                homeLabel: crit.homeLabel.trim(),
                homeLat: Number(crit.homeLat),
                homeLon: Number(crit.homeLon),
                payFloorHourly: toPayHourly(floorDisp, crit.payType),
                strongPayHourly: toPayHourly(strongDisp, crit.payType),
                payType: crit.payType,
                maxDistanceMi: dist,
                roles: crit.roles,
                privateOnly: crit.privateOnly,
                noManualLabor: crit.noManualLabor,
                noGovernment: crit.noGovernment,
                excludeContract: crit.excludeContract,
                excludePartTime: crit.excludePartTime,
                excludeCommission: crit.excludeCommission,
                excludeWeekends: crit.excludeWeekends,
                excludeNights: crit.excludeNights,
                excludeOnCall: crit.excludeOnCall,
                excludeDegree: crit.excludeDegree,
                roleLevels: crit.roleLevels,
                workSetting: crit.workSetting,
                currentLevel: crit.currentLevel,
                relativeLevel: crit.relativeLevel,
                expectedVersion: knownVersion,
              });
              setKnownVersion(res.version);
              setCritDirty(false);
              setStaleWarning(false);
              setCritMsg("Criteria saved. Search now filters the listings already in your reserve by them too, and a fresh hunt is running with them.");
            } catch (err) {
              setCritError(err instanceof Error ? err.message : "That could not be saved. Try again.");
            }
            setCritSaving(false);
          }}
          className={`${btnPrimary} mt-4 px-5 py-2.5`}
        >
          {critSaving ? "Saving…" : "Save criteria"}
        </button>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          Saving applies these settings to Search right away — listings already in
          your reserve that fall outside them move under Search&apos;s “Outside my
          settings” view (saved and applied jobs always stay in Matching) — and
          starts a fresh hunt for this profile using the criteria you just saved,
          no waiting for the next scheduled refresh.
        </p>
        {critMsg && (
          <p className="mt-2 text-sm text-[var(--green-tx)]" role="status">{critMsg}</p>
        )}
        {critError && (
          <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">{critError}</p>
        )}
      </div>

      <PlaceCheck />
      </>
      )}
      {settingsView === "resume" && (
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>Resume</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Shown in the Resume tab. Upload a plain-text resume file (.txt or .md)
          or paste below — either way it saves to this profile only.
          {privacy.deviceOnly
            ? " Device-only is on — saves to this device only."
            : ""}
        </p>
        {profile.resumePrivate && (
          <p className="mt-2 rounded-md bg-[var(--amber-bg)] px-3 py-2 text-sm leading-relaxed text-[var(--amber-tx)]" role="note">
            This profile's resume belongs to another account, so it isn't shown here — a resume
            is only ever visible to its owner, admin included. The editor below is off so it
            can't be pasted over by mistake; the owner can edit it when they sign in.
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label
            htmlFor="resume-file"
            className={`${btnSecondary} inline-block cursor-pointer px-5 py-2.5 text-center`}
          >
            Upload resume file (.txt / .md)
          </label>
          <input
            id="resume-file"
            type="file"
            accept=".txt,.md,.text,text/plain,text/markdown"
            aria-label="Upload a resume text file"
            disabled={profile.resumePrivate}
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              setResumeError(null);
              setResumeMsg(null);
              if (file.size > 200_000) {
                setResumeError("That file is too large for a resume. Keep it under 200 KB of plain text.");
                return;
              }
              void file
                .text()
                .then(async (text) => {
                  const clean = text.replace(/^\uFEFF/, "").trim();
                  if (!clean || clean.includes("\u0000")) {
                    setResumeError("That file did not read as plain text. Export your resume as .txt and try again — a PDF needs its text pasted below instead.");
                    return;
                  }
                  const clipped = clean.slice(0, 20000);
                  setResumeDraft(clipped);
                  // The "saved" message waits for the server now
                  // (launch-audit M10): the old code announced the
                  // save before it was even sent.
                  try {
                    const res = await onProfile(profile.id, {
                      resumeText: clipped,
                      expectedVersion: knownVersion,
                    });
                    setKnownVersion(res.version);
                    setResumeDirty(false);
                    setResumeMsg(
                      `Resume loaded from ${file.name} and saved (${clipped.length.toLocaleString()} characters${clean.length > clipped.length ? ` — the file was longer, so only the first 20,000 characters were kept` : ""}). Check Home — your title, skills, and work history come from it.`,
                    );
                  } catch (err) {
                    setResumeError(err instanceof Error ? err.message : "That resume could not be saved. Try again.");
                  }
                })
                .catch(() => {
                  setResumeError("That file could not be read. Try again, or paste the resume text below.");
                });
            }}
          />
          <span className="text-xs text-[var(--dim)]" role="status">
            {resumeDraft.length.toLocaleString()} / 20,000 characters
          </span>
        </div>
        {resumeError && (
          <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">{resumeError}</p>
        )}
        {resumeMsg && (
          <p className="mt-2 text-sm text-[var(--dim)]" role="status">{resumeMsg}</p>
        )}
        <label className="sr-only" htmlFor="resume-edit">
          Resume text
        </label>
        <textarea
          {...FIELDS.updateProfile.resumeText}
          id="resume-edit"
          disabled={profile.resumePrivate}
          value={resumeDraft}
          onChange={(e) => { setResumeDraft(e.target.value); setResumeDirty(true); setResumeMsg(null); }}
          rows={14}
          className="mt-3 w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] p-3.5 leading-relaxed"
        />
        <button
          type="button"
          disabled={resumeSaving || profile.resumePrivate}
          onClick={async () => {
            // Success is announced only after the server confirms
            // (launch-audit M10) — and a refusal (a blank save over
            // a stored resume, a version conflict) shows its reason
            // here instead of a false "saved".
            setResumeError(null);
            setResumeMsg(null);
            setResumeSaving(true);
            try {
              const res = await onProfile(profile.id, {
                resumeText: resumeDraft,
                expectedVersion: knownVersion,
              });
              setKnownVersion(res.version);
              setResumeDirty(false);
              setResumeMsg("Resume saved. Check Home — your title, skills, and work history come from it.");
            } catch (err) {
              setResumeError(err instanceof Error ? err.message : "The resume could not be saved. Try again.");
            }
            setResumeSaving(false);
          }}
          className={`${btnPrimary} mt-3 px-5 py-2.5`}
        >
          {resumeSaving ? "Saving…" : "Save resume"}
        </button>
      </div>
      )}
      {settingsView === "new-profile" && (
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>New profile</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Fresh start, own home and criteria, empty list. Pick a US home
          preset or type any US city with its lat/lon — every profile can
          hunt somewhere completely different.
        </p>
        <div className="mt-3 max-w-sm">
          <label className={labelCls} htmlFor="new-home-preset">US home preset</label>
          <select
            id="new-home-preset"
            defaultValue=""
            aria-label="Pick a US home city preset for the new profile"
            onChange={(e) => {
              const p = US_HOME_PRESETS.find((x) => x.label === e.target.value);
              if (p) {
                setNewProfile({ ...newProfile, homeLabel: p.label, homeLat: String(p.lat), homeLon: String(p.lon) });
              }
            }}
            className={selectCls}
          >
            <option value="">Choose a city…</option>
            {US_HOME_PRESETS.map((p) => (
              <option key={p.label} value={p.label}>{p.label}</option>
            ))}
          </select>
        </div>
        <div className="mt-3">{criteriaFields(newProfile, setNewProfile, "new")}</div>
        <button
          type="button"
          disabled={createMutation.isPending}
          onClick={() => {
            if (!newProfile.name.trim()) {
              setNewError("Give the new profile a name first.");
              return;
            }
            if (!newProfile.homeLabel.trim()) {
              setNewError("Add the home location (city, state ZIP) first.");
              return;
            }
            if (
              newProfile.homeLat.trim() === "" || !Number.isFinite(Number(newProfile.homeLat)) ||
              newProfile.homeLon.trim() === "" || !Number.isFinite(Number(newProfile.homeLon))
            ) {
              setNewError("Home latitude and longitude need to be numbers — use Find coordinates on your address above to fill them in.");
              return;
            }
            setNewError(null);
            createMutation.mutate();
          }}
          className={`${btnPrimary} mt-4 px-5 py-2.5`}
        >
          {createMutation.isPending ? "Creating…" : "Create profile & switch to it"}
        </button>
        {newError && (
          <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">{newError}</p>
        )}
        {createMutation.isError && (
          <p className="mt-2 text-sm text-[var(--red-tx)]">
            Could not create the profile. Check the numbers and try again.
          </p>
        )}
      </div>
      )}
      {settingsView === "help" && (
      <>
      <div className={boxCls}>
        <h2 className={sectionTitleCls}>Help</h2>
        <h3 className={`${sectionTitleSmCls} mt-4`}>How to read a listing</h3>
        <ul className="mt-1.5 list-disc space-y-1.5 pl-5 leading-relaxed text-[var(--dim)]">
          <li>Distance is straight-line, not driving. Check the real drive.</li>
          <li>Verified = read on the employer&apos;s own posting. Unverified = check it yourself first.</li>
          <li>Tick Applied in Search to track a job. Applied jobs live in My Jobs.</li>
        </ul>
        <BugReportBox />
        <h3 className={`${sectionTitleSmCls} mt-5`}>The introduction</h3>
        <p className="mt-1.5 leading-relaxed text-[var(--dim)]">
          The step-by-step setup new accounts get on their first sign-in: home, hunt,
          background, first search.
        </p>
        <button type="button" onClick={onShowIntro} className={`${btnSecondary} mt-2`}>
          See the introduction again
        </button>
        <h3 className={`${sectionTitleSmCls} mt-5`}>How jobs are ranked</h3>
        <p className="mt-1.5 leading-relaxed text-[var(--dim)]">
          Jobs are ranked by a fit score from 0 to 10, worked out only
          from what is actually known about a listing: the roles you
          are looking for (a listing whose category is administrative
          / operations counts in full when you are hunting office
          administration or administrative assistant roles, even if
          its title says Specialist), the work your resume covers,
          distance from home against your own distance setting, and
          pay when it is listed. Jobs that fit better sit higher on
          the list, and a low score never hides or removes a job.
        </p>
        <p className="mt-1.5 leading-relaxed text-[var(--dim)]">
          What is NOT known about a listing — pay not listed, not
          verified on the employer&apos;s posting, no employer rating,
          no apply link — never lowers the fit score. It is shown
          separately on each listing as data completeness, so a job
          that fits well but has thin data reads as a good fit with
          incomplete data, not as a bad job. Each listing&apos;s
          detail view shows the full breakdown.
        </p>
      </div>

      <div className={boxCls}>
        <h2 className={sectionTitleCls}>Crawl rules</h2>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 leading-relaxed text-[var(--dim)]">
          <li>Every 1.5 hours · building toward at least 200 jobs, with no upper limit · for {profile.name}.</li>
          <li>Pay ${profile.payFloorHourly}+ · within {profile.maxDistanceMi} mi of {profile.homeLabel} · checked real and local.</li>
          <li>Listings are rechecked automatically with every crawl — a listing whose posting is gone comes off, and saved or applied jobs are never removed.</li>
          <li>Never auto-applies.</li>
        </ul>
        <p className="mt-3 flex flex-wrap items-center gap-3 text-sm leading-relaxed text-[var(--dim)]">
          <span className="min-w-0 flex-1">To recheck every listing right now, instead of waiting for the next crawl:</span>
          <button
            type="button"
            disabled={recheckAllMutation.isPending || huntRunningInSettings}
            onClick={() => recheckAllMutation.mutate()}
            aria-label={`Recheck all listings for ${profile.name}`}
            className={btnSecondary}
          >
            {recheckAllMutation.isPending ? "Starting…" : huntRunningInSettings ? "A hunt is already running" : "Recheck all listings"}
          </button>
        </p>
        {recheckMsg && (
          <p className="mt-2 text-sm text-[var(--dim)]" role="status">{recheckMsg}</p>
        )}
      </div>
      </>
      )}
      {settingsView === "delete" && (
      <div className={boxCls}>
        <h2 className={`${sectionTitleCls} text-[var(--red-tx)]`}>Delete account</h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          Deletes {profile.name}&apos;s account and everything in it. Cannot be undone.
        </p>
        {profile.isOwner || profile.isDefault ? (
          <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
            {profile.isOwner
              ? "This is the owner's profile — it holds the admin account, so it can't be deleted."
              : "This is the blank starter template every new account begins from, so it can't be deleted."}
          </p>
        ) : data.isAdmin && data.profiles.length <= 1 ? (
          <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
            Only account in the app — create another profile first to delete this one.
          </p>
        ) : deleteForId !== profile.id ? (
          <button
            type="button"
            onClick={() => {
              setDeleteForId(profile.id);
              setDeleteName("");
            }}
            aria-label={`Delete ${profile.name}'s account`}
            className="mt-3 rounded-md border border-[var(--red-bd)] bg-[var(--red-bg)] px-5 py-2.5 text-sm font-semibold text-[var(--red-tx)]"
          >
            Delete {profile.name}&apos;s account…
          </button>
        ) : (
          <div className={`${critCls} mt-3`}>
            <p className="text-sm leading-relaxed font-semibold">
              Are you sure? This permanently deletes {profile.name}&apos;s account and all of
              its data. There is no undo.
            </p>
            <div className="mt-3">
              <label className={labelCls} htmlFor="delete-confirm-name">
                Type “{profile.name}” to confirm
              </label>
              <input
                id="delete-confirm-name"
                value={deleteName}
                onChange={(e) => setDeleteName(e.target.value)}
                autoComplete="off"
                className={inputCls}
                aria-label={`Type ${profile.name} to confirm deleting this account`}
              />
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={deleteName.trim() !== profile.name || deleteMutation.isPending}
                onClick={() => deleteMutation.mutate()}
                aria-label={`Permanently delete ${profile.name}'s account`}
                className="rounded-md bg-[#b3261e] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#8c1d18] disabled:opacity-50"
              >
                {deleteMutation.isPending ? "Deleting…" : "Delete permanently"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDeleteForId(null);
                  setDeleteName("");
                }}
                className={btnSecondary}
              >
                Cancel
              </button>
            </div>
            {deleteMutation.isError && (
              <p className="mt-2 text-sm text-[var(--red-tx)]" role="alert">
                {deleteMutation.error instanceof Error && deleteMutation.error.message
                  ? deleteMutation.error.message
                  : "The account could not be deleted. Nothing was removed. Try again."}
              </p>
            )}
          </div>
        )}
        {deleteMutation.isSuccess && (
          <p className="mt-2 text-sm text-[var(--dim)]" role="status">
            That account was deleted. You are now on another profile.
          </p>
        )}
      </div>
      )}
    </section>
  );
}
