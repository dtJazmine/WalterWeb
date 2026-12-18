/* theme.js — shared dark-mode logic + styles for the whole WalterMart
   admin site. Include this as a plain (non-module) <script> as the
   VERY FIRST thing inside <head>, before any stylesheet or other
   script, on every page: Dashboard, Live Parking Map, User List,
   Customer List, Record Logs, and Settings.

   Color scheme:
     --wm-dark-gray : sidebar
     --wm-gray      : page background + cards
     --wm-ash-gray   : tables / columns / inputs
     All text forced to white while dark mode is active.
*/
(function () {
  const STORAGE_KEY = "waltermart-dark-mode";

  function isDarkModeEnabled() {
    return localStorage.getItem(STORAGE_KEY) === "true";
  }

  // Set the browser tab icon once, here, instead of adding a <link
  // rel="icon"> to every page. Runs immediately since <head> exists
  // by the time this synchronous IIFE executes.
  function injectFavicon() {
    if (document.querySelector('link[rel="icon"]')) return; // don't duplicate
    const link = document.createElement("link");
    link.rel = "icon";
    link.type = "image/png";
    link.href = "logo1.ico";
    document.head.appendChild(link);
  }
  injectFavicon();

  function applyClass(enabled) {
    document.documentElement.classList.toggle("dark-mode", enabled);
  }

  // Apply immediately, synchronously, before first paint — prevents a
  // flash of light mode on pages where dark mode is saved as on.
  applyClass(isDarkModeEnabled());

  // Apply cached role synchronously before first paint so restricted
  // sidebar links and table columns never flicker when switching pages.
  const cachedRole = (sessionStorage.getItem("role") || "").trim().toLowerCase();
  document.documentElement.dataset.role =
    cachedRole === "manager" || cachedRole === "supervisor" ? cachedRole : "staff";

  function injectStyles() {
    if (document.getElementById("waltermart-dark-mode-styles")) return;
    const style = document.createElement("style");
    style.id = "waltermart-dark-mode-styles";
    style.textContent = `
      html[data-role="staff"] a.menu-item[href*="customerlist" i],
      html[data-role="staff"] #th-employee-id,
      html[data-role="staff"] #th-customer,
      html:not([data-role="manager"]) .users-table thead th:last-child {
        display: none !important;
      }
      html.dark-mode {
        color-scheme: dark;
        --wm-dark-gray: #2b2b2b;
        --wm-gray: #454545;
        --wm-ash-gray: #5c5f61;
      }

      /* Page background */
      html.dark-mode body { background-color: var(--wm-gray) !important; }

      /* Force all text white by default, everywhere in dark mode */
      html.dark-mode,
      html.dark-mode * {
        color: #ffffff !important;
      }

      /* Sidebar — dark gray */
      html.dark-mode .sidebar {
        background-color: var(--wm-dark-gray) !important;
        border-color: #1e1e1e !important;
      }
      html.dark-mode .menu-item:hover,
      html.dark-mode .menu-item.active {
        background-color: var(--wm-ash-gray) !important;
      }
      html.dark-mode .btn-signout {
        background-color: var(--wm-ash-gray) !important;
        border-color: #1e1e1e !important;
      }

      /* Main content background per tab — gray */
      html.dark-mode .main-content { background-color: var(--wm-gray) !important; }

      /* Cards (dashboard cards, settings cards, table cards, stat cards) — gray */
      html.dark-mode .card,
      html.dark-mode .settings-card,
      html.dark-mode .table-card,
      html.dark-mode .stat-card,
      html.dark-mode .stat-box {
        background-color: var(--wm-gray) !important;
        border-color: var(--wm-ash-gray) !important;
      }

      /* Tables / columns — ash gray */
      html.dark-mode table,
      html.dark-mode th,
      html.dark-mode td {
        background-color: var(--wm-ash-gray) !important;
        border-color: #4a4d4f !important;
      }
      html.dark-mode tr:hover td { background-color: #6b6e70 !important; }

      /* Inputs, selects, search/filter boxes — ash gray */
      html.dark-mode input,
      html.dark-mode select,
      html.dark-mode textarea,
      html.dark-mode .search-box,
      html.dark-mode .dropdown-select,
      html.dark-mode .dropdown-select-users,
      html.dark-mode .dropdown-select-logs {
        background-color: var(--wm-ash-gray) !important;
        border-color: #4a4d4f !important;
      }
      html.dark-mode input::placeholder { color: #e0e0e0 !important; }

      /* Pills / tabs / badges — ash gray, blue when active */
      html.dark-mode .pill-btn,
      html.dark-mode .tab-btn,
      html.dark-mode .vehicle-tab-summary,
      html.dark-mode .section-badge,
      html.dark-mode .count-pill {
        background-color: var(--wm-ash-gray) !important;
        border-color: #4a4d4f !important;
      }
      html.dark-mode .pill-btn.active,
      html.dark-mode .tab-btn.active {
        background-color: #2563eb !important;
      }

      /* Modal (Add User) — inline-styled in HTML, override with gray/ash gray */
      html.dark-mode #add-user-modal > div { background-color: var(--wm-gray) !important; }
      html.dark-mode #add-user-modal input,
      html.dark-mode #add-user-modal select {
        background-color: var(--wm-ash-gray) !important;
        border-color: #4a4d4f !important;
      }

      /* Confirm modal (Change Role / Remove) — also inline-styled in HTML */
      html.dark-mode #confirm-modal > div { background-color: var(--wm-gray) !important; }
      html.dark-mode #confirm-modal-cancel-btn {
        background-color: var(--wm-ash-gray) !important;
        border-color: #4a4d4f !important;
      }

      /* User List action buttons — blue in light mode (inline default),
         ash gray in dark mode */
      html.dark-mode .btn-action-role,
      html.dark-mode .btn-action-remove {
        background-color: var(--wm-ash-gray) !important;
        color: #000000 !important;
      }

      /* Add User button — white background, black text in dark mode */
      html.dark-mode #add-user-btn {
        background-color: #ffffff !important;
        color: #000000 !important;
      }
    `;
    document.head.appendChild(style);
  }

  if (document.head) {
    injectStyles();
  } else {
    document.addEventListener("DOMContentLoaded", injectStyles);
  }

  // Exposed so Settings.js (or any page) can toggle + read the mode.
  window.WalterMartTheme = {
    setDarkMode(enabled) {
      localStorage.setItem(STORAGE_KEY, enabled ? "true" : "false");
      applyClass(enabled);
    },
    isDarkModeEnabled,
  };
})();
