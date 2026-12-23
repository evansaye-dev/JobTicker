// Edit mode layer (per owner, 2026-12-08): an editing layer added
// on top of the REAL JobTicker app — this same app, fully usable —
// never a clone. This component is mounted only while edit mode is
// on; with it off, nothing here exists and the app behaves exactly
// as it always has.
//
// How it works:
// - Every element of the running app can be selected. The FIRST
//   tap only selects (and still works as a normal app tap —
//   listings open, links follow, the dock navigates). Only an
//   already-selected element can be dragged; the resize handle
//   shows only on the selected element.
// - Layout changes are stored as OVERRIDES (one JSON document per
//   profile, via getEditLayout / saveEditLayout) keyed by screen +
//   DOM path, and re-applied to the live DOM. The app's built-in
//   layout and all job data are never touched; Reset deletes the
//   overrides and every screen returns to its original appearance.
// - Pins are design notes tied to a screen + element, stored as
//   their own records (edit_pins), listed in the editing drawer, and
//   included in the exported change list.
// - The controls live in a compact bottom drawer on phones (about
//   one third of the viewport, internally scrolled) so the live app
//   remains the main surface. The drawer collapses to one small
//   floating Edit panel button; selecting an element reopens it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

export interface EditOverride {
  dx?: number;
  dy?: number;
  width?: number;
  height?: number;
  fontSize?: number;
  color?: string;
  background?: string;
  padding?: number;
  radius?: number;
  opacity?: number;
  zIndex?: number;
  hidden?: boolean;
  deleted?: boolean;
  text?: string;
  label?: string;
  hint?: string;
}

export interface AddedBlock {
  id: string;
  screen: string;
  kind: "text" | "button" | "card";
  text: string;
  x: number;
  y: number;
  width?: number;
  fontSize?: number;
  color?: string;
  background?: string;
  padding?: number;
  radius?: number;
  opacity?: number;
}

interface EditDoc {
  elements: Record<string, EditOverride>;
  added: AddedBlock[];
}

interface Pin {
  id: number;
  screen: string;
  elementKey: string;
  elementName: string;
  note: string;
  relX: number;
  relY: number;
  createdAt: string;
}

type Tool = "select" | "pin" | "text";
type Selection =
  | { kind: "element"; key: string; name: string; hint: string }
  | { kind: "added"; id: string }
  | null;

const EMPTY_DOC: EditDoc = { elements: {}, added: [] };

function parseDoc(json: string): EditDoc {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return EMPTY_DOC;
    const p = parsed as Partial<EditDoc>;
    return {
      elements:
        p.elements && typeof p.elements === "object" && !Array.isArray(p.elements)
          ? (p.elements as Record<string, EditOverride>)
          : {},
      added: Array.isArray(p.added) ? (p.added as AddedBlock[]) : [],
    };
  } catch {
    return EMPTY_DOC;
  }
}

// ---------- DOM element identification --------------------------------
// Elements are keyed by their child-index path from a base node:
// "m:..." for elements inside <main>, "r:..." for elements
// elsewhere in the app root (header, dock). A hint (tag + text
// prefix) is stored alongside so an element can be re-found when
// streaming lists shift the indices.

function appRoot(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>(".hatch-space-root > div") ??
    document.querySelector<HTMLElement>("main")
  );
}

function mainElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>("main");
}

function hintFor(el: HTMLElement): string {
  const text = (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
  return `${el.tagName}|${text}`;
}

function keyForElement(el: HTMLElement): string | null {
  const root = appRoot();
  if (!root) return null;
  const main = mainElement();
  const base = main && main !== root && main.contains(el) ? main : root;
  const prefix = base === main ? "m" : "r";
  const path: number[] = [];
  let node: HTMLElement | null = el;
  while (node && node !== base) {
    const parent: HTMLElement | null = node.parentElement;
    if (!parent) return null;
    path.unshift(Array.prototype.indexOf.call(parent.children, node));
    node = parent;
  }
  if (node !== base) return null;
  return `${prefix}:${path.join(".")}`;
}

function elementForKey(key: string, hint?: string): HTMLElement | null {
  const root = appRoot();
  if (!root) return null;
  const main = mainElement();
  const isMain = key.startsWith("m:");
  const base = isMain && main ? main : root;
  const pathText = key.slice(2);
  let node: HTMLElement | null = base;
  if (pathText) {
    for (const part of pathText.split(".")) {
      if (!node) break;
      const child: Element | undefined = node.children[Number(part)];
      node = child instanceof HTMLElement ? child : null;
    }
  }
  if (node && node !== base) return node;
  // Fallback: re-find by hint (tag + text prefix) inside the base.
  if (hint) {
    const [tag, ...rest] = hint.split("|");
    const text = rest.join("|");
    const candidates = Array.from(base.querySelectorAll(tag ? tag.toLowerCase() : "*"));
    for (const c of candidates) {
      if (c instanceof HTMLElement && hintFor(c) === hint) return c;
    }
    if (text) {
      for (const c of candidates) {
        if (
          c instanceof HTMLElement &&
          (c.textContent ?? "").trim().replace(/\s+/g, " ").startsWith(text.slice(0, 30))
        ) {
          return c;
        }
      }
    }
  }
  return null;
}

function nameFor(el: HTMLElement): string {
  const aria = el.getAttribute("aria-label");
  const text = (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 42);
  const base = aria || text || el.tagName.toLowerCase();
  return `${el.tagName.toLowerCase()} · ${base}`;
}

function isBlockCandidate(el: HTMLElement): boolean {
  const tag = el.tagName;
  if (
    ["SECTION", "ARTICLE", "LI", "BUTTON", "A", "H1", "H2", "H3", "H4", "P", "SUMMARY", "LABEL"].includes(tag)
  ) {
    return true;
  }
  const cls = el.className;
  if (typeof cls === "string" && (cls.includes("rounded") || cls.includes("border"))) {
    const r = el.getBoundingClientRect();
    if (r.width >= 56 && r.height >= 22) return true;
  }
  return false;
}

function findBlock(target: HTMLElement): HTMLElement | null {
  const root = appRoot();
  if (!root) return null;
  let node: HTMLElement | null = target;
  while (node && node !== root) {
    if (isBlockCandidate(node)) return node;
    node = node.parentElement;
  }
  // Fallback: the deepest element ancestor still below the root.
  node = target;
  while (node && node.parentElement && node.parentElement !== root) {
    node = node.parentElement;
  }
  return node && node !== root ? node : null;
}

function findTextLeaf(target: HTMLElement): HTMLElement | null {
  if (target.children.length === 0) return (target.textContent ?? "").trim() ? target : null;
  const descendants = Array.from(target.querySelectorAll("*"));
  for (const d of descendants) {
    if (d instanceof HTMLElement && d.children.length === 0 && (d.textContent ?? "").trim()) {
      return d;
    }
  }
  return null;
}

function isEditUi(node: EventTarget | null): boolean {
  return node instanceof Element && node.closest("[data-edit-ui]") != null;
}

// ---------- Inline-style override application --------------------------

const MANAGED_PROPS = [
  "transform",
  "width",
  "height",
  "font-size",
  "color",
  "background-color",
  "padding",
  "border-radius",
  "opacity",
  "z-index",
  "position",
  "display",
] as const;

const originals = new WeakMap<HTMLElement, Map<string, string>>();
const originalText = new WeakMap<HTMLElement, string>();

function touchOriginals(el: HTMLElement): void {
  if (originals.has(el)) return;
  const saved = new Map<string, string>();
  for (const prop of MANAGED_PROPS) {
    saved.set(prop, el.style.getPropertyValue(prop));
  }
  originals.set(el, saved);
}

function clearOverrideStyles(el: HTMLElement): void {
  const saved = originals.get(el);
  if (saved) {
    for (const prop of MANAGED_PROPS) {
      el.style.setProperty(prop, saved.get(prop) ?? "");
    }
  }
  const text = originalText.get(el);
  if (text !== undefined && el.children.length === 0) {
    el.textContent = text;
  }
}

function applyOverride(el: HTMLElement, ov: EditOverride): void {
  touchOriginals(el);
  const s = el.style;
  if (ov.hidden || ov.deleted) s.display = "none";
  if (ov.dx != null || ov.dy != null) {
    s.transform = `translate(${ov.dx ?? 0}px, ${ov.dy ?? 0}px)`;
  }
  if (ov.width != null) s.width = `${ov.width}px`;
  if (ov.height != null) s.height = `${ov.height}px`;
  if (ov.fontSize != null) s.fontSize = `${ov.fontSize}px`;
  if (ov.color) s.color = ov.color;
  if (ov.background) s.backgroundColor = ov.background;
  if (ov.padding != null) s.padding = `${ov.padding}px`;
  if (ov.radius != null) s.borderRadius = `${ov.radius}px`;
  if (ov.opacity != null) s.opacity = String(ov.opacity);
  if (ov.zIndex != null) {
    s.zIndex = String(ov.zIndex);
    if (!s.position || s.position === "static") s.position = "relative";
  }
  if (ov.text != null && el.children.length === 0 && el.textContent !== ov.text) {
    if (!originalText.has(el)) originalText.set(el, el.textContent ?? "");
    el.textContent = ov.text;
  }
}

// ---------- The layer ---------------------------------------------------

export function EditLayer({
  profileId,
  screen,
  screens,
  onNavigate,
  onExit,
}: {
  profileId: number;
  screen: string;
  screens: { id: string; label: string }[];
  onNavigate: (id: string) => void;
  onExit: () => void;
}) {
  const queryClient = useQueryClient();
  const layoutQuery = useQuery({
    queryKey: ["editLayout", profileId],
    queryFn: async () => api.getEditLayout({ profileId }),
  });

  const [doc, setDoc] = useState<EditDoc>(EMPTY_DOC);
  const [pins, setPins] = useState<Pin[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [tool, setTool] = useState<Tool>("select");
  const [selection, setSelection] = useState<Selection>(null);
  const [selRect, setSelRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "error">("saved");
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [activePinId, setActivePinId] = useState<number | null>(null);
  const [exportText, setExportText] = useState<string | null>(null);
  const [mainNode, setMainNode] = useState<HTMLElement | null>(null);
  const [historyLen, setHistoryLen] = useState(0);
  const [panelOpen, setPanelOpen] = useState(true);
  // Bumped on scroll/resize so the pin markers (positioned from
  // live element rects) stay glued to their elements.
  const [, setPinTick] = useState(0);

  const docRef = useRef<EditDoc>(EMPTY_DOC);
  const toolRef = useRef<Tool>("select");
  const selectionRef = useRef<Selection>(null);
  const screenRef = useRef(screen);
  const historyRef = useRef<string[]>([]);
  const saveTimerRef = useRef<number | null>(null);
  const lastHistoryPushRef = useRef(0);
  const suppressClickRef = useRef(false);
  const touchedRef = useRef(new Map<string, HTMLElement>());
  const pinNoteRefs = useRef(new Map<number, HTMLTextAreaElement>());

  toolRef.current = tool;
  selectionRef.current = selection;
  screenRef.current = screen;

  const screenLabel = useCallback(
    (id: string) => screens.find((s) => s.id === id)?.label ?? id,
    [screens],
  );

  // Load the stored overrides + pins once per profile.
  useEffect(() => {
    if (!layoutQuery.data || loaded) return;
    const parsed = parseDoc(layoutQuery.data.dataJson);
    docRef.current = parsed;
    setDoc(parsed);
    setPins(layoutQuery.data.pins as Pin[]);
    setLoaded(true);
  }, [layoutQuery.data, loaded]);

  // Track the <main> node (portal target for added blocks) and make
  // it a positioning context while editing.
  useEffect(() => {
    const main = mainElement();
    setMainNode(main);
    if (!main) return;
    const prev = main.style.position;
    if (!prev || prev === "static") main.style.position = "relative";
    return () => {
      main.style.position = prev;
    };
  }, [screen]);

  const saveDoc = useCallback(
    (next: EditDoc) => {
      docRef.current = next;
      setDoc(next);
      setSaveState("saving");
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        void api
          .saveEditLayout({ profileId, dataJson: JSON.stringify(docRef.current) })
          .then(() => {
            setSaveState("saved");
            void queryClient.invalidateQueries({ queryKey: ["editLayout", profileId] });
          })
          .catch(() => setSaveState("error"));
      }, 350);
    },
    [profileId, queryClient],
  );

  const pushHistory = useCallback((force = false) => {
    const now = Date.now();
    if (!force && now - lastHistoryPushRef.current < 900) return;
    lastHistoryPushRef.current = now;
    historyRef.current.push(JSON.stringify(docRef.current));
    if (historyRef.current.length > 60) historyRef.current.shift();
    setHistoryLen(historyRef.current.length);
  }, []);

  const updateElementOverride = useCallback(
    (fullKey: string, patch: Partial<EditOverride>, withHistory = true) => {
      if (withHistory) pushHistory();
      const current = docRef.current;
      const existing: EditOverride = current.elements[fullKey] ?? {};
      const the admin: EditOverride = { ...existing, ...patch };
      // Drop undefined fields so the stored document stays clean.
      for (const k of Object.keys(the admin) as (keyof EditOverride)[]) {
        if (the admin[k] === undefined) delete the admin[k];
      }
      const elements = { ...current.elements };
      if (Object.keys(the admin).length === 0) delete elements[fullKey];
      else elements[fullKey] = the admin;
      saveDoc({ ...current, elements });
    },
    [pushHistory, saveDoc],
  );

  // Apply all overrides for the current screen to the live DOM.
  const applyAll = useCallback(() => {
    const current = docRef.current;
    const scr = screenRef.current;
    const desired = new Map<string, HTMLElement>();
    for (const [fullKey, ov] of Object.entries(current.elements)) {
      const sep = fullKey.indexOf(":");
      const scr2 = fullKey.slice(0, sep);
      const pathKey = fullKey.slice(sep + 1);
      if (scr2 !== scr) continue;
      const el = elementForKey(pathKey, ov.hint);
      if (el) desired.set(fullKey, el);
    }
    // Clear elements that no longer carry an override.
    for (const [fullKey, el] of [...touchedRef.current.entries()]) {
      if (desired.get(fullKey) !== el) {
        clearOverrideStyles(el);
        touchedRef.current.delete(fullKey);
      }
    }
    for (const [fullKey, el] of desired) {
      const ov = current.elements[fullKey];
      if (ov) applyOverride(el, ov);
      touchedRef.current.set(fullKey, el);
    }
  }, []);

  // Re-apply on screen/doc changes and whenever the app re-renders
  // (streaming lists replace DOM nodes under us).
  useEffect(() => {
    if (!loaded) return;
    applyAll();
  }, [applyAll, doc, screen, loaded]);

  useEffect(() => {
    if (!loaded) return;
    const root = appRoot();
    if (!root) return;
    let timer: number | null = null;
    const observer = new MutationObserver(() => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = null;
        applyAll();
      }, 120);
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, [applyAll, loaded, screen]);

  // On unmount (edit mode off), remove every applied override so
  // the app returns to exactly its built-in appearance.
  useEffect(() => {
    const touched = touchedRef.current;
    return () => {
      for (const el of touched.values()) clearOverrideStyles(el);
      touched.clear();
    };
  }, []);

  const selectedElement = useCallback((): HTMLElement | null => {
    const sel = selectionRef.current;
    if (!sel || sel.kind !== "element") return null;
    const sep = sel.key.indexOf(":");
    const pathKey = sel.key.slice(sep + 1);
    const ov = docRef.current.elements[sel.key];
    return elementForKey(pathKey, ov?.hint ?? sel.hint);
  }, []);

  // Keep the selection outline glued to the selected element.
  useEffect(() => {
    if (!selection) {
      setSelRect(null);
      return;
    }
    const update = () => {
      const el = selectedElement();
      if (!el || !document.contains(el)) {
        setSelRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      setSelRect({ x: r.left, y: r.top, w: r.width, h: r.height });
    };
    update();
    const interval = window.setInterval(update, 200);
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [selection, selectedElement, doc]);

  const selectElement = useCallback((el: HTMLElement) => {
    const pathKey = keyForElement(el);
    if (!pathKey) return;
    const fullKey = `${screenRef.current}:${pathKey}`;
    setPanelOpen(true);
    setSelection({
      kind: "element",
      key: fullKey,
      name: nameFor(el),
      hint: hintFor(el),
    });
    // Remember the element's label + hint on its override so the
    // change list and later re-resolution have them.
    const existing = docRef.current.elements[fullKey];
    if (!existing?.hint) {
      const elements = {
        ...docRef.current.elements,
        [fullKey]: { ...(existing ?? {}), hint: hintFor(el), label: nameFor(el) },
      };
      saveDoc({ ...docRef.current, elements });
    }
  }, [saveDoc]);

  // ---- Pointer machinery: select-first, drag only when selected.
  useEffect(() => {
    if (!loaded) return;

    const onClick = (e: MouseEvent) => {
      if (isEditUi(e.target)) return;
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (!(e.target instanceof HTMLElement)) return;
      const root = appRoot();
      if (!root || !root.contains(e.target)) return;
      const t = toolRef.current;
      if (t === "pin") {
        e.preventDefault();
        e.stopPropagation();
        const block = findBlock(e.target);
        if (!block) return;
        const pathKey = keyForElement(block);
        if (!pathKey) return;
        const rect = block.getBoundingClientRect();
        const relX = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
        const relY = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
        const fullKey = `${screenRef.current}:${pathKey}`;
        selectElement(block);
        void api
          .addEditPin({
            profileId,
            screen: screenRef.current,
            elementKey: fullKey,
            elementName: nameFor(block),
            note: "",
            relX,
            relY,
          })
          .then((res) => {
            setPins((prev) => [...prev, res.pin as Pin]);
            setActivePinId(res.pin.id);
            setPanelOpen(true);
            setNotice("Pin dropped — write what you want changed in the notes list.");
          })
          .catch(() => setNotice("That pin could not be saved. Try again."));
        return;
      }
      if (t === "text") {
        e.preventDefault();
        e.stopPropagation();
        const leaf = findTextLeaf(e.target);
        if (leaf) selectElement(leaf);
        return;
      }
      // Select tool: the first tap SELECTS and still works as a
      // normal app tap — nothing is prevented here.
      const block = findBlock(e.target);
      if (block) selectElement(block);
    };

    let drag: {
      el: HTMLElement;
      fullKey: string;
      startX: number;
      startY: number;
      dx: number;
      dy: number;
      moved: boolean;
    } | null = null;

    const onPointerDown = (e: PointerEvent) => {
      if (isEditUi(e.target)) return;
      if (toolRef.current !== "select") return;
      const sel = selectionRef.current;
      if (!sel || sel.kind !== "element") return;
      if (!(e.target instanceof Node)) return;
      const el = selectedElement();
      if (!el || !el.contains(e.target)) return;
      if (e.target instanceof Element && e.target.closest("input, select, textarea")) return;
      const ov = docRef.current.elements[sel.key] ?? {};
      drag = {
        el,
        fullKey: sel.key,
        startX: e.clientX,
        startY: e.clientY,
        dx: ov.dx ?? 0,
        dy: ov.dy ?? 0,
        moved: false,
      };
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!drag) return;
      const ndx = drag.dx + (e.clientX - drag.startX);
      const ndy = drag.dy + (e.clientY - drag.startY);
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 5) {
        drag.moved = true;
        pushHistory(true);
      }
      if (drag.moved) {
        drag.el.style.transform = `translate(${ndx}px, ${ndy}px)`;
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!drag) return;
      const finished = drag;
      drag = null;
      if (!finished.moved) return;
      suppressClickRef.current = true;
      const ndx = finished.dx + (e.clientX - finished.startX);
      const ndy = finished.dy + (e.clientY - finished.startY);
      updateElementOverride(finished.fullKey, { dx: Math.round(ndx), dy: Math.round(ndy) }, false);
    };

    document.addEventListener("click", onClick, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerup", onPointerUp);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (e.target instanceof Element && e.target.closest("[data-edit-ui]")) return;
      setSelection(null);
      setPanelOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("keydown", onKey);
    };
  }, [loaded, profileId, selectElement, selectedElement, updateElementOverride, pushHistory]);

  // ---- Selection-derived inspector data.
  const selOv: EditOverride | null =
    selection?.kind === "element" ? (doc.elements[selection.key] ?? {}) : null;
  const selAdded: AddedBlock | null =
    selection?.kind === "added" ? (doc.added.find((b) => b.id === selection.id) ?? null) : null;

  const updateAdded = useCallback(
    (id: string, patch: Partial<AddedBlock>, withHistory = true) => {
      if (withHistory) pushHistory();
      const current = docRef.current;
      saveDoc({
        ...current,
        added: current.added.map((b) => (b.id === id ? { ...b, ...patch } : b)),
      });
    },
    [pushHistory, saveDoc],
  );

  const addBlock = (kind: AddedBlock["kind"]) => {
    pushHistory(true);
    const main = mainElement();
    const rect = main?.getBoundingClientRect();
    const block: AddedBlock = {
      id: `added-${Date.now().toString(36)}`,
      screen,
      kind,
      text: kind === "text" ? "New text — edit me in the panel" : kind === "button" ? "New button" : "New card — edit this text in the panel",
      x: 24,
      y: Math.max(16, (window.scrollY + 120) - (rect ? rect.top + window.scrollY : 0)),
      fontSize: kind === "text" ? 16 : undefined,
      padding: kind === "card" ? 16 : undefined,
      radius: kind === "text" ? undefined : 16,
    };
    saveDoc({ ...docRef.current, added: [...docRef.current.added, block] });
    setPanelOpen(true);
    setSelection({ kind: "added", id: block.id });
  };

  const duplicateSelected = () => {
    if (!selection) return;
    pushHistory(true);
    if (selection.kind === "added" && selAdded) {
      const copy: AddedBlock = {
        ...selAdded,
        id: `added-${Date.now().toString(36)}`,
        x: selAdded.x + 18,
        y: selAdded.y + 18,
      };
      saveDoc({ ...docRef.current, added: [...docRef.current.added, copy] });
      setPanelOpen(true);
      setSelection({ kind: "added", id: copy.id });
      return;
    }
    if (selection.kind === "element") {
      const el = selectedElement();
      if (!el || !mainNode) return;
      const mainRect = mainNode.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      const block: AddedBlock = {
        id: `added-${Date.now().toString(36)}`,
        screen,
        kind: "card",
        text: (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 400) || "Copy",
        x: Math.max(8, r.left - mainRect.left + 16),
        y: Math.max(8, r.top - mainRect.top + 16),
        width: Math.round(r.width),
        fontSize: Math.round(parseFloat(cs.fontSize) || 16),
        color: cs.color,
        background: cs.backgroundColor,
        radius: Math.round(parseFloat(cs.borderTopLeftRadius) || 0),
      };
      saveDoc({ ...docRef.current, added: [...docRef.current.added, block] });
      setPanelOpen(true);
      setSelection({ kind: "added", id: block.id });
    }
  };

  const deleteSelected = () => {
    if (!selection) return;
    pushHistory(true);
    if (selection.kind === "added") {
      saveDoc({ ...docRef.current, added: docRef.current.added.filter((b) => b.id !== selection.id) });
      setSelection(null);
      setPanelOpen(false);
      return;
    }
    updateElementOverride(selection.key, { deleted: true, hidden: true }, false);
  };

  const undo = () => {
    const prev = historyRef.current.pop();
    if (!prev) return;
    setHistoryLen(historyRef.current.length);
    try {
      const parsed = parseDoc(prev);
      // Elements whose overrides vanish need their styles cleared;
      // applyAll handles that on the next pass.
      saveDoc(parsed);
      setNotice("Undid the last edit.");
    } catch {
      // History entries are our own JSON; a parse failure just
      // means there is nothing sensible to restore.
    }
  };

  const resetAll = () => {
    void api
      .resetEditLayout({ profileId })
      .then(() => {
        historyRef.current = [];
        setHistoryLen(0);
        setSelection(null);
        setConfirmReset(false);
        saveDoc(EMPTY_DOC);
        setNotice("All layout edits cleared — every screen is back to the original app.");
      })
      .catch(() => setNotice("Reset could not be completed. Try again."));
  };

  // ---- Export: the change list the owner hands back for a build.
  const buildChangeList = useCallback((): string => {
    const lines: string[] = [
      "JobTicker — design change list from Edit mode",
      `Exported ${new Date().toLocaleString()}`,
      "",
    ];
    const byScreen = new Map<string, string[]>();
    const push = (scr: string, line: string) => {
      const arr = byScreen.get(scr) ?? [];
      arr.push(line);
      byScreen.set(scr, arr);
    };
    for (const [fullKey, ov] of Object.entries(doc.elements)) {
      const sep = fullKey.indexOf(":");
      const scr = fullKey.slice(0, sep);
      const name = ov.label ?? "element";
      const changes: string[] = [];
      if (ov.deleted) changes.push("DELETE this element");
      else if (ov.hidden) changes.push("hide this element");
      if (ov.dx != null || ov.dy != null) changes.push(`move ${ov.dx ?? 0}px right, ${ov.dy ?? 0}px down`);
      if (ov.width != null) changes.push(`width ${ov.width}px`);
      if (ov.height != null) changes.push(`height ${ov.height}px`);
      if (ov.fontSize != null) changes.push(`text size ${ov.fontSize}px`);
      if (ov.color) changes.push(`text color ${ov.color}`);
      if (ov.background) changes.push(`background ${ov.background}`);
      if (ov.padding != null) changes.push(`padding ${ov.padding}px`);
      if (ov.radius != null) changes.push(`corner radius ${ov.radius}px`);
      if (ov.opacity != null) changes.push(`opacity ${ov.opacity}`);
      if (ov.zIndex != null) changes.push(`layer order (z) ${ov.zIndex}`);
      if (ov.text != null) changes.push(`change text to: "${ov.text}"`);
      if (changes.length > 0) push(scr, `• ${name}: ${changes.join("; ")}`);
    }
    for (const b of doc.added) {
      push(b.screen, `• ADD a ${b.kind} block: "${b.text}" at ${Math.round(b.x)}px, ${Math.round(b.y)}px${b.width ? `, width ${b.width}px` : ""}`);
    }
    for (const [scr, items] of byScreen) {
      lines.push(`== ${screenLabel(scr)} ==`, ...items, "");
    }
    if (pins.length > 0) {
      lines.push("== Pinned notes ==");
      pins.forEach((p, i) => {
        lines.push(`${i + 1}. [${screenLabel(p.screen)}] on ${p.elementName}: ${p.note || "(no note written yet)"}`);
      });
      lines.push("");
    }
    if (byScreen.size === 0 && pins.length === 0) {
      lines.push("No changes yet — select an element to move, resize, or restyle it, or pin a note.");
    }
    return lines.join("\n");
  }, [doc, pins, screenLabel]);

  const downloadExport = () => {
    const text = buildChangeList();
    const blob = new Blob([text], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "jobticker-design-changes.txt";
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyExport = () => {
    const text = buildChangeList();
    setExportText(text);
    const done = () => setNotice("Change list copied — paste it into a chat with Muse to have the changes built into the real app.");
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => setNotice("Copy was blocked — the change list is shown below instead; select it and copy by hand, or use Download."));
    } else {
      setNotice("The change list is shown below — select it and copy by hand, or use Download.");
    }
  };

  // ---- Pins on the current screen.
  const screenPins = useMemo(() => pins.filter((p) => p.screen === screen), [pins, screen]);

  useEffect(() => {
    if (screenPins.length === 0) return;
    const bump = () => setPinTick((n) => n + 1);
    const interval = window.setInterval(bump, 600);
    window.addEventListener("scroll", bump, { passive: true });
    window.addEventListener("resize", bump);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("scroll", bump);
      window.removeEventListener("resize", bump);
    };
  }, [screenPins.length]);
  const hiddenOnScreen = useMemo(
    () =>
      Object.entries(doc.elements).filter(
        ([k, ov]) => k.startsWith(`${screen}:`) && (ov.hidden || ov.deleted),
      ),
    [doc, screen],
  );

  const inputCls =
    "w-full rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-2 py-1.5 text-sm text-[var(--text)]";
  const labelCls = "block text-[11px] font-bold uppercase tracking-wide text-[var(--dim)]";
  const btnCls =
    "rounded-full border border-[var(--border)] bg-[var(--surface2)] px-3 py-1.5 text-xs font-bold text-[var(--text)] hover:border-[var(--accent)]";
  const btnPrimaryCls =
    "rounded-full bg-[var(--btn)] px-3 py-1.5 text-xs font-bold text-[var(--btn-fg)] hover:bg-[var(--btn-hover)]";

  const numField = (
    label: string,
    value: number | undefined,
    onChange: (n: number | undefined) => void,
    opts?: { min?: number; max?: number; step?: number },
  ) => (
    <div>
      <label className={labelCls}>{label}</label>
      <input
        type="number"
        value={value ?? ""}
        min={opts?.min}
        max={opts?.max}
        step={opts?.step}
        onChange={(e) => {
          const v = e.target.value;
          onChange(v === "" ? undefined : Number(v));
        }}
        aria-label={label}
        className={inputCls}
      />
    </div>
  );

  return (
    <>
      {/* Selection outline + resize handle + pin markers, drawn
          over the live app. Pointer events pass through except on
          the handle and the markers themselves. */}
      <div data-edit-ui className="pointer-events-none fixed inset-0 z-[85]" aria-hidden={false}>
        {selection?.kind === "element" && selRect && (
          <>
            <div
              className="absolute rounded-sm outline outline-2 outline-[var(--accent)]"
              style={{ left: selRect.x - 2, top: selRect.y - 2, width: selRect.w + 4, height: selRect.h + 4 }}
            >
              <span className="absolute -top-6 left-0 max-w-[240px] truncate rounded bg-[var(--accent)] px-2 py-0.5 text-[11px] font-bold text-white">
                {selection.name}
              </span>
            </div>
            <div
              role="slider"
              aria-label="Resize the selected element"
              aria-valuetext={selOv?.width ? `width ${selOv.width}px` : "natural width"}
              tabIndex={0}
              className="pointer-events-auto absolute h-5 w-5 cursor-nwse-resize rounded-sm bg-[var(--accent)] ring-2 ring-white"
              style={{ left: selRect.x + selRect.w - 8, top: selRect.y + selRect.h - 8 }}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const el = selectedElement();
                if (!el || !selection || selection.kind !== "element") return;
                const startX = e.clientX;
                const startY = e.clientY;
                const startW = el.getBoundingClientRect().width;
                const startH = el.getBoundingClientRect().height;
                pushHistory(true);
                const move = (ev: PointerEvent) => {
                  const w = Math.max(24, Math.round(startW + (ev.clientX - startX)));
                  const h = Math.max(16, Math.round(startH + (ev.clientY - startY)));
                  el.style.width = `${w}px`;
                  el.style.height = `${h}px`;
                  setSelRect((r) => (r ? { ...r, w, h } : r));
                };
                const up = (ev: PointerEvent) => {
                  window.removeEventListener("pointermove", move);
                  window.removeEventListener("pointerup", up);
                  const w = Math.max(24, Math.round(startW + (ev.clientX - startX)));
                  const h = Math.max(16, Math.round(startH + (ev.clientY - startY)));
                  updateElementOverride(selection.key, { width: w, height: h }, false);
                };
                window.addEventListener("pointermove", move);
                window.addEventListener("pointerup", up);
              }}
            />
          </>
        )}
        {screenPins.map((pin, i) => {
          const sep = pin.elementKey.indexOf(":");
          const el = elementForKey(pin.elementKey.slice(sep + 1), undefined);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return (
            <button
              key={pin.id}
              type="button"
              aria-label={`Pin ${i + 1} on ${pin.elementName}: ${pin.note || "no note yet"} — show in the panel`}
              onClick={() => {
                setActivePinId(pin.id);
                setPanelOpen(true);
                window.setTimeout(() => pinNoteRefs.current.get(pin.id)?.focus(), 60);
              }}
              className="pointer-events-auto absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-[var(--rust)] text-[11px] font-black text-white ring-2 ring-white"
              style={{ left: r.left + pin.relX * r.width, top: r.top + pin.relY * r.height }}
            >
              {pins.indexOf(pin) + 1}
            </button>
          );
        })}
      </div>

      {/* Added blocks, portaled into <main> so they scroll with the
          page like real content. */}
      {mainNode &&
        createPortal(
          <div data-edit-ui className="pointer-events-none absolute inset-0 z-30">
            {doc.added
              .filter((b) => b.screen === screen)
              .map((b) => {
                const isSel = selection?.kind === "added" && selection.id === b.id;
                return (
                  <div
                    key={b.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`Added ${b.kind} block: ${b.text.slice(0, 60)}${isSel ? " (selected)" : ""}`}
                    aria-pressed={isSel}
                    className={`pointer-events-auto absolute ${isSel ? "outline outline-2 outline-[var(--accent)]" : ""} ${
                      b.kind === "button"
                        ? "inline-flex items-center justify-center bg-[var(--btn)] font-bold text-[var(--btn-fg)]"
                        : b.kind === "card"
                          ? "border border-[var(--border)] bg-[var(--surface)] shadow"
                          : ""
                    }`}
                    style={{
                      left: b.x,
                      top: b.y,
                      width: b.width,
                      fontSize: b.fontSize,
                      color: b.color,
                      backgroundColor: b.kind === "button" ? undefined : b.background,
                      padding: b.padding ?? (b.kind === "button" ? "8px 16px" : undefined),
                      borderRadius: b.radius ?? (b.kind === "button" ? 999 : undefined),
                      opacity: b.opacity,
                    }}
                    onPointerDown={(e) => {
                      if (toolRef.current !== "select") return;
                      if (!isSel) return; // first tap only selects (click below)
                      const target = e.currentTarget;
                      const startX = e.clientX;
                      const startY = e.clientY;
                      const origX = b.x;
                      const origY = b.y;
                      let moved = false;
                      const move = (ev: PointerEvent) => {
                        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 5) {
                          if (!moved) pushHistory(true);
                          moved = true;
                        }
                        if (moved) {
                          target.style.left = `${origX + (ev.clientX - startX)}px`;
                          target.style.top = `${origY + (ev.clientY - startY)}px`;
                        }
                      };
                      const up = (ev: PointerEvent) => {
                        window.removeEventListener("pointermove", move);
                        window.removeEventListener("pointerup", up);
                        if (moved) {
                          suppressClickRef.current = true;
                          updateAdded(
                            b.id,
                            {
                              x: Math.round(origX + (ev.clientX - startX)),
                              y: Math.round(origY + (ev.clientY - startY)),
                            },
                            false,
                          );
                        }
                      };
                      window.addEventListener("pointermove", move);
                      window.addEventListener("pointerup", up);
                    }}
                    onClick={() => {
                      setPanelOpen(true);
                      setSelection({ kind: "added", id: b.id });
                    }}
                  >
                    {b.text}
                  </div>
                );
              })}
          </div>,
          mainNode,
        )}

      {/* Collapsed, Edit Mode stays on behind one small floating
          button, positioned above the app's bottom dock on phones. */}
      {!panelOpen && (
        <button
          type="button"
          data-edit-ui
          onClick={() => setPanelOpen(true)}
          aria-label="Expand edit panel"
          aria-expanded={false}
          className="fixed bottom-24 right-3 z-[90] flex min-h-11 items-center gap-2 rounded-full border-2 border-[var(--accent)] bg-[var(--surface)] px-4 py-2 text-sm font-black text-[var(--text)] shadow-[0_10px_30px_rgba(10,30,55,0.35)] sm:bottom-auto sm:right-4 sm:top-20"
        >
          <span aria-hidden="true">↑</span>
          Edit panel
          {selection && <span className="text-xs font-bold text-[var(--dim)]">· selected</span>}
        </button>
      )}

      {/* The editing drawer: compact on phones, a modest side panel
          on wider screens. Every editing control lives here, and its
          body scrolls internally so the panel itself stays small. */}
      {panelOpen && (
      <aside
        data-edit-ui
        aria-label="Edit mode panel"
        className="pb-safe fixed inset-x-0 bottom-0 z-[90] flex h-[33dvh] max-h-[33dvh] flex-col overflow-hidden border-t-2 border-[var(--accent)] bg-[var(--surface)] text-[var(--text)] shadow-[0_-12px_40px_rgba(10,30,55,0.35)] sm:inset-x-auto sm:right-0 sm:top-0 sm:h-full sm:max-h-none sm:w-[300px] sm:border-l-2 sm:border-t-0"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-2 sm:px-4">
          <span aria-hidden="true" className="h-1.5 w-10 shrink-0 rounded-full bg-[var(--border)] sm:hidden" />
          <h2 className="flex-1 text-sm font-black sm:text-base">Edit mode</h2>
          <span className="hidden text-[11px] font-semibold text-[var(--dim)] min-[420px]:inline" role="status">
            {!loaded ? "Loading…" : saveState === "saving" ? "Saving…" : saveState === "error" ? "Save failed" : "Saved"}
          </span>
          <button
            type="button"
            onClick={() => setPanelOpen(false)}
            aria-label="Collapse edit panel"
            aria-expanded={true}
            className={btnCls}
          >
            Collapse ↓
          </button>
          <button type="button" onClick={onExit} aria-label="Turn edit mode off" className={btnPrimaryCls}>
            Done
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-3">
          {notice && (
            <p className="rounded-md bg-[var(--surface2)] px-3 py-2 text-xs leading-relaxed" role="status">
              {notice}
            </p>
          )}

          <div>
            <p className={labelCls}>Tool</p>
            <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="Edit tools">
              {(
                [
                  ["select", "Select & move"],
                  ["pin", "Pin a note"],
                  ["text", "Edit text"],
                ] as const
              ).map(([t, label]) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={tool === t}
                  aria-label={`${label} tool`}
                  onClick={() => setTool(t)}
                  className={tool === t ? btnPrimaryCls : btnCls}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
              {tool === "select"
                ? "Tap anything to select it — the tap still works normally. Only a selected item can be dragged; drag its corner square to resize."
                : tool === "pin"
                  ? "Tap a spot on the app to drop a numbered pin there, then write what you want changed in the notes list below."
                  : "Tap any words in the app to select them, then rewrite them under Selected below."}
            </p>
          </div>

          <div>
            <p className={labelCls}>Screen</p>
            <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="Switch screen">
              {screens.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={screen === s.id}
                  aria-label={`Go to ${s.label}`}
                  onClick={() => onNavigate(s.id)}
                  className={screen === s.id ? btnPrimaryCls : btnCls}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          <div className="border-t border-[var(--border)] pt-3">
            <div className="flex items-center gap-2">
              <p className={`${labelCls} flex-1`}>Selected</p>
              {selection && (
                <button
                  type="button"
                  className={btnCls}
                  aria-label="Deselect the current element and collapse the edit panel"
                  onClick={() => {
                    setSelection(null);
                    setPanelOpen(false);
                  }}
                >
                  Deselect
                </button>
              )}
            </div>
            {!selection && (
              <p className="mt-1 text-sm text-[var(--dim)]">
                Nothing selected. Tap any part of the app to select it.
              </p>
            )}
            {selection?.kind === "element" && (
              <div className="mt-1 space-y-3">
                <p className="text-sm font-bold leading-snug">{selection.name}</p>
                {(() => {
                  const el = selectedElement();
                  const isLeaf = el ? el.children.length === 0 : false;
                  return isLeaf ? (
                    <div>
                      <label className={labelCls} htmlFor="edit-text-field">Text</label>
                      <textarea
                        id="edit-text-field"
                        rows={2}
                        value={selOv?.text ?? el?.textContent ?? ""}
                        onChange={(e) => updateElementOverride(selection.key, { text: e.target.value })}
                        aria-label="Text of the selected element"
                        className={inputCls}
                      />
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--dim)]">
                      This block holds other elements — use the Edit text tool and tap the exact words to change its text.
                    </p>
                  );
                })()}
                <div className="grid grid-cols-3 gap-2">
                  {numField("Text size", selOv?.fontSize, (n) => updateElementOverride(selection.key, { fontSize: n }), { min: 8, max: 96 })}
                  {numField("Padding", selOv?.padding, (n) => updateElementOverride(selection.key, { padding: n }), { min: 0, max: 96 })}
                  {numField("Corners", selOv?.radius, (n) => updateElementOverride(selection.key, { radius: n }), { min: 0, max: 999 })}
                  {numField("Move →", selOv?.dx, (n) => updateElementOverride(selection.key, { dx: n }), {})}
                  {numField("Move ↓", selOv?.dy, (n) => updateElementOverride(selection.key, { dy: n }), {})}
                  {numField("Layer (z)", selOv?.zIndex, (n) => updateElementOverride(selection.key, { zIndex: n }), { min: 0, max: 999 })}
                  {numField("Width", selOv?.width, (n) => updateElementOverride(selection.key, { width: n }), { min: 24, max: 2000 })}
                  {numField("Height", selOv?.height, (n) => updateElementOverride(selection.key, { height: n }), { min: 16, max: 2000 })}
                  {numField("Opacity", selOv?.opacity, (n) => updateElementOverride(selection.key, { opacity: n }), { min: 0.1, max: 1, step: 0.05 })}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className={labelCls} htmlFor="edit-color-text">Text color</label>
                    <div className="flex items-center gap-1">
                      <input
                        id="edit-color-text"
                        type="color"
                        value={selOv?.color ?? "#1d4066"}
                        onChange={(e) => updateElementOverride(selection.key, { color: e.target.value })}
                        aria-label="Text color of the selected element"
                        className="h-9 w-10 shrink-0 rounded border border-[var(--border)] bg-transparent"
                      />
                      <button type="button" className={btnCls} aria-label="Clear the text color" onClick={() => updateElementOverride(selection.key, { color: undefined })}>
                        Clear
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className={labelCls} htmlFor="edit-color-bg">Background</label>
                    <div className="flex items-center gap-1">
                      <input
                        id="edit-color-bg"
                        type="color"
                        value={selOv?.background ?? "#ffffff"}
                        onChange={(e) => updateElementOverride(selection.key, { background: e.target.value })}
                        aria-label="Background color of the selected element"
                        className="h-9 w-10 shrink-0 rounded border border-[var(--border)] bg-transparent"
                      />
                      <button type="button" className={btnCls} aria-label="Clear the background color" onClick={() => updateElementOverride(selection.key, { background: undefined })}>
                        Clear
                      </button>
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className={btnCls} aria-label="Duplicate the selected element" onClick={duplicateSelected}>Duplicate</button>
                  <button
                    type="button"
                    className={btnCls}
                    aria-label={selOv?.hidden ? "Show the selected element again" : "Hide the selected element"}
                    onClick={() => updateElementOverride(selection.key, { hidden: !selOv?.hidden, deleted: false })}
                  >
                    {selOv?.hidden ? "Show" : "Hide"}
                  </button>
                  <button type="button" className={btnCls} aria-label="Bring the selected element forward" onClick={() => updateElementOverride(selection.key, { zIndex: (selOv?.zIndex ?? 10) + 1 })}>Bring forward</button>
                  <button type="button" className={btnCls} aria-label="Send the selected element back" onClick={() => updateElementOverride(selection.key, { zIndex: Math.max(0, (selOv?.zIndex ?? 10) - 1) })}>Send back</button>
                  <button type="button" className={btnCls} aria-label="Delete the selected element" onClick={deleteSelected}>Delete</button>
                  <button
                    type="button"
                    className={btnCls}
                    aria-label="Reset the selected element to its original look"
                    onClick={() => {
                      pushHistory(true);
                      const elements = { ...docRef.current.elements };
                      delete elements[selection.key];
                      saveDoc({ ...docRef.current, elements });
                    }}
                  >
                    Reset this one
                  </button>
                </div>
              </div>
            )}
            {selection?.kind === "added" && selAdded && (
              <div className="mt-1 space-y-3">
                <p className="text-sm font-bold leading-snug">Added {selAdded.kind} block</p>
                <div>
                  <label className={labelCls} htmlFor="edit-added-text">Text</label>
                  <textarea
                    id="edit-added-text"
                    rows={2}
                    value={selAdded.text}
                    onChange={(e) => updateAdded(selAdded.id, { text: e.target.value })}
                    aria-label="Text of the added block"
                    className={inputCls}
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {numField("Text size", selAdded.fontSize, (n) => updateAdded(selAdded.id, { fontSize: n }), { min: 8, max: 96 })}
                  {numField("Padding", selAdded.padding, (n) => updateAdded(selAdded.id, { padding: n }), { min: 0, max: 96 })}
                  {numField("Corners", selAdded.radius, (n) => updateAdded(selAdded.id, { radius: n }), { min: 0, max: 999 })}
                  {numField("Left", Math.round(selAdded.x), (n) => updateAdded(selAdded.id, { x: n ?? 0 }), {})}
                  {numField("Top", Math.round(selAdded.y), (n) => updateAdded(selAdded.id, { y: n ?? 0 }), {})}
                  {numField("Width", selAdded.width, (n) => updateAdded(selAdded.id, { width: n }), { min: 24, max: 2000 })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className={btnCls} aria-label="Duplicate the added block" onClick={duplicateSelected}>Duplicate</button>
                  <button type="button" className={btnCls} aria-label="Delete the added block" onClick={deleteSelected}>Delete</button>
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-[var(--border)] pt-3">
            <p className={labelCls}>Add a block</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <button type="button" className={btnCls} aria-label="Add a text block to this screen" onClick={() => addBlock("text")}>+ Text</button>
              <button type="button" className={btnCls} aria-label="Add a button block to this screen" onClick={() => addBlock("button")}>+ Button</button>
              <button type="button" className={btnCls} aria-label="Add a card block to this screen" onClick={() => addBlock("card")}>+ Card</button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button type="button" className={btnCls} aria-label="Undo the last edit" onClick={undo} disabled={historyLen === 0}>
                Undo
              </button>
              {!confirmReset ? (
                <button type="button" className={btnCls} aria-label="Reset all layout edits" onClick={() => setConfirmReset(true)}>
                  Reset all edits
                </button>
              ) : (
                <>
                  <button type="button" className={btnPrimaryCls} aria-label="Confirm reset of all layout edits" onClick={resetAll}>
                    Yes, reset everything
                  </button>
                  <button type="button" className={btnCls} aria-label="Cancel reset" onClick={() => setConfirmReset(false)}>
                    Keep my edits
                  </button>
                </>
              )}
            </div>
            {hiddenOnScreen.length > 0 && (
              <div className="mt-2">
                <p className={labelCls}>Hidden on this screen</p>
                <ul className="mt-1 space-y-1">
                  {hiddenOnScreen.map(([k, ov]) => (
                    <li key={k} className="flex items-center gap-2 text-xs">
                      <span className="min-w-0 flex-1 truncate">{ov.label ?? "element"}{ov.deleted ? " (deleted)" : ""}</span>
                      <button
                        type="button"
                        className={btnCls}
                        aria-label={`Show ${ov.label ?? "element"} again`}
                        onClick={() => updateElementOverride(k, { hidden: false, deleted: false })}
                      >
                        Show
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="border-t border-[var(--border)] pt-3">
            <p className={labelCls}>Pinned notes ({pins.length})</p>
            {pins.length === 0 ? (
              <p className="mt-1 text-sm text-[var(--dim)]">
                No pins yet. Pick the Pin a note tool and tap anywhere in the app.
              </p>
            ) : (
              <ul className="mt-1 space-y-3">
                {pins.map((pin, i) => (
                  <li key={pin.id} className="rounded-md bg-[var(--surface2)] p-2.5">
                    <div className="flex items-center gap-2">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--rust)] text-[10px] font-black text-white">
                        {i + 1}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs font-bold">
                        {screenLabel(pin.screen)} · {pin.elementName}
                      </span>
                      <button
                        type="button"
                        className={btnCls}
                        aria-label={`Go to pin ${i + 1} on ${screenLabel(pin.screen)}`}
                        onClick={() => {
                          setActivePinId(pin.id);
                          onNavigate(pin.screen);
                        }}
                      >
                        Go
                      </button>
                      <button
                        type="button"
                        className={btnCls}
                        aria-label={`Delete pin ${i + 1}`}
                        onClick={() => {
                          void api
                            .deleteEditPin({ profileId, pinId: pin.id })
                            .then(() => setPins((prev) => prev.filter((p) => p.id !== pin.id)))
                            .catch(() => setNotice("That pin could not be deleted. Try again."));
                        }}
                      >
                        Delete
                      </button>
                    </div>
                    <textarea
                      {...FIELDS.updateEditPin.note}
                      ref={(node) => {
                        if (node) pinNoteRefs.current.set(pin.id, node);
                        else pinNoteRefs.current.delete(pin.id);
                      }}
                      rows={2}
                      defaultValue={pin.note}
                      placeholder="What change do you want here?"
                      aria-label={`Note for pin ${i + 1}`}
                      className={`${inputCls} mt-2 ${activePinId === pin.id ? "outline outline-2 outline-[var(--accent)]" : ""}`}
                      onBlur={(e) => {
                        if (e.target.value === pin.note) return;
                        void api
                          .updateEditPin({ profileId, pinId: pin.id, note: e.target.value })
                          .then(() =>
                            setPins((prev) => prev.map((p) => (p.id === pin.id ? { ...p, note: e.target.value } : p))),
                          )
                          .catch(() => setNotice("That note could not be saved. Try again."));
                      }}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="border-t border-[var(--border)] pb-2 pt-3">
            <p className={labelCls}>Change list</p>
            <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
              Everything you moved, resized, restyled, added, and pinned — ready to hand
              back so the changes can be built into the app for real.
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button type="button" className={btnPrimaryCls} aria-label="Download the change list" onClick={downloadExport}>
                Download
              </button>
              <button type="button" className={btnCls} aria-label="Copy the change list" onClick={copyExport}>
                Copy
              </button>
            </div>
            {exportText && (
              <textarea
                readOnly
                rows={8}
                value={exportText}
                aria-label="The change list"
                className={`${inputCls} mt-2 font-mono text-[11px]`}
                onFocus={(e) => e.target.select()}
              />
            )}
          </div>
        </div>
      </aside>
      )}
    </>
  );
}
