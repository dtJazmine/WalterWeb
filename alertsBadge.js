/* ------------------------------------------------------------------
  alertsBadge.js — shared by every dashboard page.

  1) Starts the alerts engine (alertsEngine.js) so detection runs from
     ANY dashboard page, not just the alerts page.
  2) Finds the sidebar link to ParkingAlerts.html, adds a bell icon and a
     red count of NEW (unseen) alerts. No per-page markup or CSS needed:
     just include this on each page:

    <script type="module" src="alertsBadge.js"></script>

  "New" = an active alert in /alerts/active whose createdAt is later
  than this user's last visit to the alerts page, stored at
  /alerts/seen/{uid}. ParkingAlerts.html updates that value when opened.
------------------------------------------------------------------ */
import { auth, rtdb } from "./firebase.js";
import { startAlertsEngine } from "./alertsEngine.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { ref, onValue } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

// Runs detection on this page (only one tab across the browser is the leader).
// Outside the `if (link)` block on purpose: it must start even if the
// sidebar link is missing on a page.
startAlertsEngine();

const link = document.querySelector('a.menu-item[href*="parkingalerts" i]'); // case-insensitive: works for ParkingAlerts.html or parkingalerts.html

if (link) {
  const style = document.createElement("style");
  style.textContent = `
    a.menu-item.has-alert-badge{display:flex;align-items:center;gap:8px}
    .alert-badge{margin-left:auto;background:#e53e3e;color:#fff;border-radius:999px;
      font-size:.68rem;font-weight:700;line-height:1;min-width:18px;padding:3px 6px;
      text-align:center;display:none}
    .alert-badge.show{display:inline-block;animation:alertPop .35s ease}
    @keyframes alertPop{0%{transform:scale(.6)}60%{transform:scale(1.2)}100%{transform:scale(1)}}
  `;
  document.head.appendChild(style);

  link.classList.add("has-alert-badge");
  const label = link.textContent.trim();
  link.innerHTML = `
    <span></span>
    <span class="alert-badge" id="alert-badge" aria-live="polite"></span>`;
  link.children[0].textContent = label;
  const badge = link.querySelector("#alert-badge");

  let lastSeen = 0;
  let active = {};

  function update() {
    const n = Object.values(active).filter((a) => (a.createdAt || 0) > lastSeen).length;
    badge.textContent = n > 99 ? "99+" : String(n);
    badge.classList.toggle("show", n > 0);
    link.title = n ? `${n} new alert${n === 1 ? "" : "s"}` : "No new alerts";
  }

  let started = false;
  onAuthStateChanged(auth, (user) => {
    if (!user || started) return;
    started = true;
    const onErr = (e) => console.error("[alertsBadge] listener error:", e);
    onValue(ref(rtdb, `alerts/seen/${user.uid}`), (s) => { lastSeen = s.val() || 0; update(); }, onErr);
    onValue(ref(rtdb, "alerts/active"), (s) => { active = s.val() || {}; update(); }, onErr);
  });
}