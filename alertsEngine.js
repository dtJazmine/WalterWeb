/* ------------------------------------------------------------------
  alertsEngine.js — parking anomaly detection, shared by every page.

  Loaded through alertsBadge.js, so ANY dashboard page with the sidebar
  runs detection, not just the alerts page.

  - ONE detector runs across ALL browsers and devices. Each engine tries to
    hold a short "lease" in /alerts/leader (renewed every few seconds). Only
    the lease holder raises or resolves alerts; every other engine stands by
    and just shows the leader's numbers. If the holder closes, another takes
    over within seconds (the lease is released on disconnect).
  - Inside one browser, only one tab competes for the lease (Web Locks API).
  - The leader broadcasts its status (BroadcastChannel) so the alerts page
    shows live numbers even when it is open in a follower tab.
  - "How long has this slot been in this state" is saved in Realtime
    Database (/alerts/state), so it survives page changes and reloads.
  - Signing out stops detection and releases the lease.
  - Alerts are stored in Realtime Database:
      /alerts/active/{type}_{slotId}
      /alerts/history/{createdAt}_{type}_{slotId}
      /alerts/state/{section}-{slotId}     { occ, conf, at }
      /alerts/leader                       { id, at, stats }

  An alert is raised once per anomaly. It is only RESOLVED after its
  condition has been false for RESOLVE_GRACE_SECONDS, so a sensor flicker
  or a car briefly leaving does not close and re-open it.

  It still needs a browser open somewhere to DETECT. For 24/7 detection
  with no browser open, the same rules need to run in a Cloud Function.

  ASSUMPTION: "driver confirmed" = /slots/{section}/{slotId}/reservedBy
  is set (optional reservedAt = confirmation time). Change buildSlot()
  if your mobile app records confirmation differently.
------------------------------------------------------------------ */
import { auth, rtdb } from "./firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  ref, onValue, get, set, update, remove, runTransaction, onDisconnect, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

// ---- Tunable thresholds ----
export const CONFIG = {
  UNCONFIRMED_MIN: 5 / 60,      // car sensed, nobody confirmed in app: 5 seconds
  PWD_UNCONFIRMED_MIN: 5 / 60,  // same, but on a PWD slot (escalated): 5 seconds
  NO_SHOW_MIN: 5 / 60,          // driver confirmed, but no car sensed: 5 seconds
  OVERSTAY_HR: 5 / 60,          // car parked unusually long: 5 minutes
  TICK_SECONDS: 5,
  DEBOUNCE_SECONDS: 10,         // sensor must hold a new state this long before the timer restarts
  RESOLVE_GRACE_SECONDS: 15,    // condition must stay cleared this long before the alert is resolved
  RERAISE_COOLDOWN_SECONDS: 30, // after an alert resolves, the same alert is not raised again for this long
};

// Detection lease (one detector across all browsers/devices)
const LEASE_PATH = "alerts/leader";
const LEASE_TTL_MS = 30 * 1000;      // a lease not renewed for this long is considered dead
const LEASE_RENEW_MS = 5 * 1000;
const LEASE_SAFE_MS = LEASE_TTL_MS * 0.6; // never act on a lease that was not confirmed this recently
const ENGINE_ID = ((typeof crypto !== "undefined" && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random()).slice(2)).slice(0, 8);

const PWD_SLOT_IDS = new Set(["F9", "F10", "F11", "BC6", "BC7", "BC8", "BC9"]);
// Physical sensors: /parking/slots key -> slot id
const HARDWARE_SLOTS = {
  slot1: "BC1", slot2: "BC2", slot3: "BC3", slot4: "BC4", slot5: "BC5",
  slot6: "BC6", slot7: "BC7", slot8: "BC8", slot9: "S1", slot10: "S2",
};
const HARDWARE_ID_TO_KEY = Object.fromEntries(Object.entries(HARDWARE_SLOTS).map(([k, id]) => [id, k]));

export function fmtDur(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "less than a minute";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

// ---- Rules (add new anomaly types here) ----
// applies(s): is the underlying condition true right now? An alert stays open
//             for as long as this holds, and is resolved when it stops.
// check(s, ageMs): has the condition lasted long enough to raise an alert?
export const RULES = [
  {
    type: "unconfirmed_occupied",
    label: "Occupied, not confirmed",
    applies: (s) => s.occupied && !s.confirmed,
    check(s, ageMs) {
      const limit = (s.pwd ? CONFIG.PWD_UNCONFIRMED_MIN : CONFIG.UNCONFIRMED_MIN) * 60000;
      if (ageMs < limit) return null;
      return {
        severity: s.pwd ? "critical" : "warning",
        message: `Sensor has detected a vehicle for ${fmtDur(ageMs)}, but no driver confirmed the slot in the mobile app.`,
      };
    },
  },
  {
    type: "no_show",
    label: "Confirmed, no vehicle",
    applies: (s) => s.confirmed && !s.occupied,
    check(s, ageMs) {
      if (ageMs < CONFIG.NO_SHOW_MIN * 60000) return null;
      return { severity: "info", message: `A driver confirmed this slot ${fmtDur(ageMs)} ago, but the sensor has not detected a vehicle.` };
    },
  },
  {
    type: "overstay",
    label: "Long stay",
    applies: (s) => s.occupied && s.confirmed,
    check(s, ageMs) {
      if (ageMs < CONFIG.OVERSTAY_HR * 3600000) return null;
      return { severity: "info", message: `Vehicle has been parked for ${fmtDur(ageMs)}.` };
    },
  },
];
export const RULE_LABEL = Object.fromEntries(RULES.map((r) => [r.type, r.label]));

// ---- Status broadcast (the alerts page listens to "alerts-engine-status") ----
export const status = { role: "starting", ready: false, watching: 0, occupied: 0, waiting: 0, oldestSec: 0, lastCheck: null, error: null };

const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("walter-alerts-status") : null;

function emit() {
  window.dispatchEvent(new CustomEvent("alerts-engine-status", { detail: { ...status } }));
}
function publish(patch) {
  Object.assign(status, patch);
  emit();
  // Only the leader has real data; it shares it with the other tabs.
  if (channel && status.role === "leader") channel.postMessage({ type: "status", status: { ...status } });
}
if (channel) {
  channel.onmessage = (ev) => {
    const m = ev.data || {};
    if (m.type === "status" && status.role !== "leader") {
      const { role, ...rest } = m.status || {}; // keep our own role
      Object.assign(status, rest);
      emit();
    } else if (m.type === "hello" && status.role === "leader") {
      channel.postMessage({ type: "status", status: { ...status } });
    }
  };
}

// ---- Engine (returns a stop function) ----
function runEngine() {
  let latestSlots = null, latestHardware = null, activeAlerts = {};
  let sigSince = {};          // key -> { occ, conf, at }   (saved in /alerts/state)
  const pending = {};         // key -> { occ, since }      (debounce, memory only)
  const dirty = new Set();    // keys of sigSince changed since the last save
  const clearedSince = new Map(); // alert id -> when its condition first cleared
  let stopped = false;
  let active = false;         // true only while THIS engine holds the detection lease
  let lastStats = { watching: 0, occupied: 0, waiting: 0, oldestSec: 0 };
  let serverOffset = 0;       // server clock minus this device's clock, so devices with different clocks agree
  const serverNow = () => Date.now() + serverOffset;
  let leaseOkAt = 0;          // last time this engine confirmed it holds the lease
  let renewing = false;
  const lastResolved = new Map(); // alert id -> when it was last resolved (re-raise cooldown)
  const loaded = { slots: false, hw: false, alerts: false, state: false };
  const resolving = new Set(); // alert ids currently being moved to history
  const leaseRef = ref(rtdb, LEASE_PATH);

  const fail = (msg) => { console.error("[alertsEngine]", msg); publish({ error: msg }); };
  const onErr = (e) => fail(`${e.path || "read"}: ${e.code || e.message}`);

  function buildSlot(section, id, d) {
    const hwKey = HARDWARE_ID_TO_KEY[id];
    const hw = hwKey ? latestHardware?.[hwKey] : null;
    const toMs = (n) => (n < 1e12 ? n * 1000 : n);
    return {
      section, id,
      pwd: PWD_SLOT_IDS.has(id),
      hasSensor: hwKey ? typeof hw?.status === "string" : typeof d?.sensor === "string", // is a sensor reporting for this slot?
      occupied: hwKey ? hw?.status === "occupied" : d?.sensor === "occupied", // hardware slots: sensor only
      confirmed: !!d?.reservedBy,
      hwSince: hw?.updatedAt ? toMs(hw.updatedAt) : null,
      reservedAt: typeof d?.reservedAt === "number" ? toMs(d.reservedAt) : null,
    };
  }

  // The watched slots come from the sensors in /parking/slots (see HARDWARE_SLOTS).
  // A sensor counts as active when its node has a "status". /slots is only used
  // to look up the driver confirmation (reservedBy) and the section name.
  function snapshotSlots() {
    const info = {}; // slot id -> [section, data] from /slots
    Object.entries(latestSlots || {}).forEach(([section, slots]) => {
      Object.entries(slots || {}).forEach(([id, d]) => { info[id] = [section, d]; });
    });
    const out = [];
    Object.keys(HARDWARE_ID_TO_KEY).forEach((id) => {
      const [section, d] = info[id] || ["back", {}];
      const s = buildSlot(section, id, d);
      if (s.hasSensor) out.push(s);
    });
    return out;
  }

  const startAt = (s, now) => (s.occupied && s.hwSince) || (s.confirmed && !s.occupied && s.reservedAt) || now;

  // Returns how long the slot has been in its (debounced) state, plus that state.
  // A flickering sensor must hold a new reading for DEBOUNCE_SECONDS before the
  // timer restarts; until then the previous state keeps counting.
  function track(s) {
    const key = `${s.section}-${s.id}`, now = Date.now();
    let t = sigSince[key];
    if (!t || t.occ === undefined) {
      t = sigSince[key] = { occ: s.occupied, conf: s.confirmed, at: startAt(s, now) };
      dirty.add(key);
    } else if (s.confirmed !== t.conf) {
      // driver confirmed / released: take effect immediately
      t.conf = s.confirmed; t.occ = s.occupied; t.at = startAt(s, now);
      delete pending[key]; dirty.add(key);
    } else if (s.occupied !== t.occ) {
      const p = pending[key];
      if (!p || p.occ !== s.occupied) {
        pending[key] = { occ: s.occupied, since: now };
      } else if (now - p.since >= CONFIG.DEBOUNCE_SECONDS * 1000) {
        t.occ = s.occupied; t.at = startAt(s, now);
        delete pending[key]; dirty.add(key);
      }
    } else {
      delete pending[key]; // reading went back to the old state: it was a flicker
    }
    return { age: now - t.at, occupied: t.occ, confirmed: t.conf };
  }

  // Save only the timers that changed (a handful of writes, not one per tick).
  function flushState() {
    if (!dirty.size) return;
    const patch = {};
    dirty.forEach((k) => { const t = sigSince[k]; patch[k] = { occ: t.occ, conf: t.conf, at: t.at }; });
    dirty.clear();
    update(ref(rtdb, "alerts/state"), patch)
      .catch((e) => console.warn("[alertsEngine] could not save timers:", e.code || e.message));
  }

  function evaluate() {
    if (stopped || !active || !(loaded.slots && loaded.hw && loaded.alerts && loaded.state)) return;
    // Timers can be throttled in background tabs, so renew from here too, and
    // never act on a lease that may already have been taken over.
    if (Date.now() - leaseOkAt > LEASE_RENEW_MS * 2) renewLease();
    if (Date.now() - leaseOkAt > LEASE_SAFE_MS) return;
    const all = snapshotSlots();
    const found = new Map();   // conditions that have lasted long enough to alert
    const holding = new Set(); // conditions that are still true (old enough or not)
    let occupied = 0, waiting = 0, oldest = 0;

    all.forEach((raw) => {
      const tr = track(raw);
      const s = { ...raw, occupied: tr.occupied, confirmed: tr.confirmed }; // debounced state
      if (s.occupied) { occupied++; if (!s.confirmed) { waiting++; oldest = Math.max(oldest, tr.age); } }
      RULES.forEach((rule) => {
        if (!rule.applies(s)) return;
        const id = `${rule.type}_${s.id}`;
        holding.add(id);
        const r = rule.check(s, tr.age);
        if (r) found.set(id, { type: rule.type, slotId: s.id, section: s.section, pwd: s.pwd, severity: r.severity, message: r.message });
      });
    });
    flushState();

    found.forEach((a, id) => {
      const cur = activeAlerts[id];
      if (cur) {
        // Keep the "for X min" text fresh (changes about once a minute).
        if (cur.message !== a.message && !resolving.has(id)) {
          update(ref(rtdb, `alerts/active/${id}`), { message: a.message })
            .catch((e) => console.warn("[alertsEngine] could not refresh alert text:", e.code || e.message));
        }
        return;
      }
      // Skip ones still being moved to history, and ones that only just resolved.
      if (resolving.has(id)) return;
      const lr = lastResolved.get(id);
      if (lr && Date.now() - lr < CONFIG.RERAISE_COOLDOWN_SECONDS * 1000) return;
      set(ref(rtdb, `alerts/active/${id}`), { ...a, by: ENGINE_ID, createdAt: serverTimestamp(), acknowledged: false })
        .catch((e) => fail(`could not save alert (${e.code || e.message})`));
    });

    // Resolve alerts whose CONDITION has stayed cleared for RESOLVE_GRACE_SECONDS.
    // (A flicker, or a car leaving and returning, must not close and re-open it.)
    const nowMs = Date.now();
    Object.entries(activeAlerts).forEach(([id, a]) => {
      if (holding.has(id)) { clearedSince.delete(id); return; }
      if (resolving.has(id)) return;
      if (!clearedSince.has(id)) clearedSince.set(id, nowMs);
      if (nowMs - clearedSince.get(id) < CONFIG.RESOLVE_GRACE_SECONDS * 1000) return;
      clearedSince.delete(id);
      resolving.add(id);
      lastResolved.set(id, Date.now());
      // Deterministic history key makes this safe to repeat.
      set(ref(rtdb, `alerts/history/${a.createdAt || Date.now()}_${id}`), { ...a, by: a.by || "legacy", resolvedAt: serverTimestamp(), resolvedBy: ENGINE_ID })
        .then(() => remove(ref(rtdb, `alerts/active/${id}`)))
        .catch((e) => fail(`could not resolve alert (${e.code || e.message})`))
        .finally(() => resolving.delete(id));
    });
    clearedSince.forEach((_, id) => { if (!activeAlerts[id]) clearedSince.delete(id); });

    lastStats = { watching: all.length, occupied, waiting, oldestSec: Math.round(oldest / 1000) };
    publish({ ready: true, error: null, ...lastStats, lastCheck: Date.now() });
  }

  // Load the saved timers; if that fails (e.g. rules not updated yet) carry on
  // with fresh timers instead of blocking detection.
  function loadState() {
    loaded.state = false;
    return get(ref(rtdb, "alerts/state"))
      .then((s) => { sigSince = s.val() || {}; Object.keys(pending).forEach((k) => delete pending[k]); dirty.clear(); })
      .catch((e) => console.warn("[alertsEngine] could not load saved timers:", e.code || e.message))
      .finally(() => { loaded.state = true; evaluate(); });
  }

  // ---- Detection lease: only one engine in the whole world may detect ----
  async function renewLease() {
    if (stopped || renewing) return;
    renewing = true;
    let committed = active; // if the check itself fails, keep the current role
    try {
      const now = serverNow();
      const res = await runTransaction(leaseRef, (cur) => {
        if (!cur || cur.id === ENGINE_ID || now - (cur.at || 0) > LEASE_TTL_MS) {
          return { id: ENGINE_ID, at: now, stats: lastStats };
        }
        return undefined; // someone else holds a fresh lease: leave it alone
      }, { applyLocally: false });
      committed = res.committed;
      if (committed) leaseOkAt = Date.now();
    } catch (e) {
      if (e?.code === "PERMISSION_DENIED" || /permission/i.test(e?.message || "")) {
        committed = true; // rules don't allow /alerts/leader: run without the lease rather than not at all
        leaseOkAt = Date.now();
        console.warn("[alertsEngine] /alerts/leader not allowed by database rules; running without the single-detector lease.");
      } else {
        console.warn("[alertsEngine] lease check failed:", e?.code || e?.message);
      }
    } finally {
      renewing = false;
    }
    if (stopped) return;
    if (committed && !active) {
      active = true;
      console.info(`[alertsEngine] this tab is now the detector (${ENGINE_ID})`);
      onDisconnect(leaseRef).remove().catch(() => {}); // free the lease if this page goes away
      loadState();
    } else if (!committed && active) {
      active = false;
      console.info(`[alertsEngine] another tab/device is the detector; ${ENGINE_ID} is standing by`);
      onDisconnect(leaseRef).cancel().catch(() => {});
    }
  }

  function formatTime12h(ms) {
    return new Date(ms).toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  }

  function syncSlotHistory(logsObj) {
    if (!active || stopped || !logsObj) return;
    const nowMs = Date.now() + serverOffset;
    const nowStr = formatTime12h(nowMs);
    const nowEpoch = Math.floor(nowMs / 1000);

    Object.entries(logsObj).forEach(([logId, log]) => {
      if (!log || typeof log !== "object") return;
      const currentSlot = typeof log.parkingSlot === "string" ? log.parkingSlot.trim() : "";
      const rawHistory = log.slotHistory ?? log.slotChanges ?? null;
      const history = Array.isArray(rawHistory)
        ? rawHistory.filter(Boolean).map((x) => ({ ...x }))
        : rawHistory && typeof rawHistory === "object"
          ? Object.values(rawHistory).filter(Boolean).map((x) => ({ ...x }))
          : [];

      let changed = false;

      if (log.status === "PARKED" && currentSlot && currentSlot.toLowerCase() !== "pending") {
        const last = history[history.length - 1];
        if (!last) {
          history.push({
            slot: currentSlot,
            timeIn: log.timeIn && log.timeIn !== "--" ? log.timeIn : nowStr,
            timeOut: "--",
            timeInEpoch: Number(log.entryEpoch) || nowEpoch,
          });
          changed = true;
        } else if (last.slot !== currentSlot) {
          if (!last.timeOut || last.timeOut === "--") {
            last.timeOut = nowStr;
          }
          history.push({
            slot: currentSlot,
            timeIn: nowStr,
            timeOut: "--",
            timeInEpoch: nowEpoch,
          });
          changed = true;
        }
      } else if (log.status === "COMPLETED" && history.length > 0) {
        const last = history[history.length - 1];
        if (!last.timeOut || last.timeOut === "--") {
          last.timeOut = log.timeOut && log.timeOut !== "--" ? log.timeOut : nowStr;
          changed = true;
        }
      }

      if (changed) {
        set(ref(rtdb, `parkingLogs/${logId}/slotHistory`), history).catch((err) => {
          console.warn("[alertsEngine] slotHistory write skipped:", err?.code || err?.message);
        });
      }
    });
  }

  const unsubs = [
    onValue(ref(rtdb, ".info/serverTimeOffset"), (s) => { serverOffset = s.val() || 0; }, () => {}),
    onValue(ref(rtdb, "slots"), (s) => { latestSlots = s.val(); loaded.slots = true; evaluate(); }, onErr),
    onValue(ref(rtdb, "parking/slots"), (s) => { latestHardware = s.val(); loaded.hw = true; evaluate(); }, onErr),
    onValue(ref(rtdb, "alerts/active"), (s) => { activeAlerts = s.val() || {}; loaded.alerts = true; evaluate(); }, onErr),
    onValue(ref(rtdb, "parkingLogs"), (s) => { syncSlotHistory(s.val()); }, () => {}),
    // Standby engines show the leader's live numbers.
    onValue(leaseRef, (s) => {
      const leader = s.val();
      if (!active && leader?.stats) publish({ ready: true, error: null, ...leader.stats, lastCheck: leader.at });
    }, () => { /* lease read blocked: ignore */ }),
  ];
  // Re-check on a timer so time-based rules fire even when no data changes.
  const timer = setInterval(evaluate, CONFIG.TICK_SECONDS * 1000);
  const leaseTimer = setInterval(renewLease, LEASE_RENEW_MS);
  const onVisible = () => { if (document.visibilityState === "visible") { renewLease(); evaluate(); } };
  document.addEventListener("visibilitychange", onVisible);
  renewLease();

  return function stop() {
    document.removeEventListener("visibilitychange", onVisible);
    flushState();
    stopped = true;
    clearInterval(timer);
    clearInterval(leaseTimer);
    unsubs.forEach((u) => { try { u(); } catch { /* already detached */ } });
    if (active) {
      onDisconnect(leaseRef).cancel().catch(() => {});
      runTransaction(leaseRef, (cur) => (cur && cur.id === ENGINE_ID ? null : cur), { applyLocally: false }).catch(() => {});
    }
    active = false;
  };
}

// ---- Start (once per page; one leader tab per browser) ----
const LOCK_NAME = "walter-alerts-engine";
let started = false;

export function startAlertsEngine() {
  if (started) return;
  started = true;

  let stopEngine = null;   // set while this tab is the leader
  let abortWait = null;    // cancels waiting in the lock queue
  let releaseLock = null;  // lets go of the leader lock

  function begin() {
    if (!navigator.locks) { // old browser: every tab runs its own copy
      publish({ role: "leader" });
      stopEngine = runEngine();
      return;
    }
    abortWait = new AbortController();
    publish({ role: "follower" });
    if (channel) channel.postMessage({ type: "hello" }); // ask the leader for its status
    // Queues until no other tab leads; holding the lock = being the leader.
    navigator.locks
      .request(LOCK_NAME, { signal: abortWait.signal }, () => new Promise((release) => {
        releaseLock = release;
        publish({ role: "leader" });
        stopEngine = runEngine();
      }))
      .catch((e) => { if (e?.name !== "AbortError") console.error("[alertsEngine] lock error:", e); });
  }

  function end() {
    if (abortWait) abortWait.abort();
    if (stopEngine) stopEngine();
    if (releaseLock) releaseLock();
    abortWait = stopEngine = releaseLock = null;
    publish({ role: "starting", ready: false, watching: 0, occupied: 0, waiting: 0, oldestSec: 0, lastCheck: null });
  }

  onAuthStateChanged(auth, (user) => {
    if (user) {
      if (!abortWait && !stopEngine) begin();
    } else {
      end(); // signed out: stop listeners, timers and give up the lock
    }
  });
}
