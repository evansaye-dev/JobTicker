
export interface CrawlNewLeadInput {
  title: string;
  company: string;
  location: string;
  worksiteLat: number;
  worksiteLon: number;
  payText: string;
  payType: "hourly" | "salary" | "not listed";
  category: string;
  applyUrl: string | null;
  linkType: "employer_posting" | "employer_careers_page" | "board_posting" | "none";
  verified: boolean;
  recheckStatus: "confirmed" | "uncertain";
  rating: number | null;
  reviewsSummary: string;
  fitNote: string;
  requirements: string[];
  sourceNote: string;
  recheckNote: string;
  bachelorRequired: boolean;
  discovery: boolean;
  // Which extraction path produced this lead (crawl-methods
  // upgrade, 2026-12-08): ats_endpoint (a public ATS JSON
  // endpoint), json_ld (schema.org JobPosting structured data
  // parsed from the page), page_read (a full read of the posting
  // page), board_listing (a board's listing/search page), or
  // search_result. Optional so older payloads still save; the
  // server counts these per run so cost per path is visible.
  sourcePath?: "ats_endpoint" | "json_ld" | "page_read" | "board_listing" | "search_result";
  // The ATS requisition ID when the crawl knows it (layer-1
  // dedupe). Optional; the server also derives one from the
  // apply URL when it can.
  postingKey?: string;
}

// One employer's full-source snapshot as returned by a crawl
// (crawl-methods upgrade, 2026-12-08): the COMPLETE set of
// posting keys that employer's cheapest source (usually its ATS
// endpoint) currently lists. success=false means the fetch
// failed or was blocked — such a snapshot is logged but NEVER
// used for closure diffing. etag / lastModified / contentHash
// are the conditional-recheck state for that endpoint.
export interface CrawlSnapshotInput {
  company: string;
  sourceKind: "ats_endpoint" | "feed" | "sitemap" | "listing_page" | "page_read";
  platform?: string;
  endpointUrl?: string;
  success: boolean;
  postingKeys: string[];
  etag?: string;
  lastModified?: string;
  contentHash?: string;
}

export interface CrawlUpdateInput {
  slug: string;
  verified?: boolean;
  recheckStatus?: "confirmed" | "uncertain";
  recheckNote?: string;
  payText?: string;
  payType?: "hourly" | "salary" | "not listed";
  // Validity-gated restore (per owner, 2026-12-08: "Restore those
  // older listings if they're still valid"): true only when the
  // crawl actually found this opening still listed somewhere
  // public (the employer's own posting, or a live board listing).
  // It is what lets applyCrawlPayload bring an ARCHIVED lead back:
  // an archived lead is restored only on a confirmed recheck or on
  // stillListed=true; an update that could not tell either way
  // (blocked, login wall, conflicting results) leaves it archived.
  // Absent on older payloads, where only a confirmed recheck
  // restores — never a guess.
  stillListed?: boolean;
}

export interface CrawlRemovalInput {
  slug: string;
  reason: string;
}

export interface CrawlTokenLog {
  searches: number;
  pagesOpened: number;
  estimatedTokens: number;
  sourcesBlocked?: string;
  note?: string;
}

export interface CrawlPayload {
  summary: string;
  newLeads: CrawlNewLeadInput[];
  updates: CrawlUpdateInput[];
  removals: CrawlRemovalInput[];
  tokenLog?: CrawlTokenLog;
  isComprehensive?: boolean;
  snapshots?: CrawlSnapshotInput[];
}
