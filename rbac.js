/* ------------------------------------------------------------------
   rbac.js — Role-Based Access Control (RBAC) for WalterMart Parking Web

   Roles:
   - manager:    Full visibility + account creation & user management.
   - supervisor: Full visibility across all pages, NO account creation
                 or user management actions.
   - staff / other personnel:
                 Operational data only (Dashboard Overview, Live Parking
                 Map, Parking Slot Alerts, and own Settings). Sensitive
                 pages containing names/contact numbers (User List,
                 Customer List, Record Logs) are hidden from the sidebar
                 and blocked on direct navigation.
------------------------------------------------------------------ */
import { auth, db } from "./firebase.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const RESTRICTED_MENU_SELECTORS = [
  'a.menu-item[href*="customerlist" i]',
];

export function normalizeRole(rawRole) {
  const role = String(rawRole || "staff").trim().toLowerCase();
  if (role === "manager" || role === "supervisor") return role;
  return "staff";
}

export function getPermissions(rawRole) {
  const role = normalizeRole(rawRole);
  const isManager = role === "manager";
  const isSupervisor = role === "supervisor";
  const isPrivileged = isManager || isSupervisor;
  return {
    role,
    isManager,
    isSupervisor,
    canViewAll: isPrivileged,
    canViewCustomers: isPrivileged,
    canViewRecordCustomerNames: isPrivileged,
    canCreateAccount: isManager,
    canManageAccounts: isManager,
  };
}

export function applySidebarPermissions(rawRole) {
  const { role, canViewAll } = getPermissions(rawRole);
  document.documentElement.dataset.role = role;
  RESTRICTED_MENU_SELECTORS.forEach((selector) => {
    document.querySelectorAll(selector).forEach((el) => {
      el.style.display = canViewAll ? "" : "none";
    });
  });
}

// Immediately apply cached role to avoid sidebar link flicker before Firestore responds.
const cachedRole = sessionStorage.getItem("role");
if (cachedRole) {
  applySidebarPermissions(cachedRole);
}

let activeInitPromise = null;

/**
 * Waits for Firebase Auth + Firestore staff/{uid} role verification,
 * applies sidebar permissions, and redirects if the user is unauthenticated
 * or lacks access to a restricted page.
 *
 * @param {{ requireFullAccess?: boolean }} [options]
 * @returns {Promise<{ user: any, staffData: any, role: string, isManager: boolean, isSupervisor: boolean, canViewAll: boolean, canCreateAccount: boolean, canManageAccounts: boolean } | null>}
 */
export function initRbac({ requireFullAccess = false, requireCustomerAccess = false } = {}) {
  const needsCustomerAccess = requireFullAccess || requireCustomerAccess;
  if (activeInitPromise && !needsCustomerAccess) {
    return activeInitPromise;
  }

  const promise = new Promise((resolve) => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      // Ignore transient auth switches while a manager creates a new account.
      if (window.__creatingAccount) return;

      if (!user) {
        unsubscribe();
        window.location.replace("LogInScreen.html");
        resolve(null);
        return;
      }

      let staffData = {};
      let staffRecordMissing = false;
      try {
        const staffDoc = await getDoc(doc(db, "staff", user.uid));
        if (staffDoc.exists()) {
          staffData = staffDoc.data() || {};
        } else {
          staffRecordMissing = true;
        }
      } catch (err) {
        console.error("[RBAC] Failed to load staff role:", err);
      }

      if (staffRecordMissing || staffData.disabled === true) {
        unsubscribe();
        try {
          await signOut(auth);
        } catch (_) {}
        sessionStorage.clear();
        window.location.replace("LogInScreen.html");
        resolve(null);
        return;
      }

      const perms = getPermissions(staffData.role);
      sessionStorage.setItem("role", perms.role);
      sessionStorage.setItem("uid", user.uid);
      applySidebarPermissions(perms.role);

      if (needsCustomerAccess && !perms.canViewCustomers) {
        unsubscribe();
        window.location.replace("Dashboard.html");
        resolve(null);
        return;
      }

      unsubscribe();
      resolve({
        user,
        staffData,
        ...perms,
      });
    });
  });

  if (!activeInitPromise) {
    activeInitPromise = promise;
  }
  return promise;
}

// Auto-run on pages that include <script type="module" src="rbac.js"></script>
// without calling initRbac() explicitly.
queueMicrotask(() => {
  if (!activeInitPromise) {
    initRbac();
  }
});
