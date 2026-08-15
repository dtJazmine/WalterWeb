import { auth, db, rtdb } from "./firebase.js";
import { signOut, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { collection, doc, getDoc, getDocs, updateDoc, deleteDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { ref, onValue } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

const DEFAULT_PASSWORD = "Waltermart@1234";

const addUserBtn = document.getElementById("add-user-btn");
const tableBody = document.getElementById("user-table-body");
const searchInput = document.getElementById("search-input");
const sortSelect = document.getElementById("sort-select");
const pillBtns = document.querySelectorAll(".pill-btn");
const modal = document.getElementById("add-user-modal");
const cancelModalBtn = document.getElementById("cancel-modal-btn");
const confirmAddBtn = document.getElementById("confirm-add-btn");
const modalError = document.getElementById("modal-error");

// Confirm modal elements (replaces native confirm() popups)
const confirmModal = document.getElementById("confirm-modal");
const confirmModalTitle = document.getElementById("confirm-modal-title");
const confirmModalMessage = document.getElementById("confirm-modal-message");
const confirmModalCancelBtn = document.getElementById("confirm-modal-cancel-btn");
const confirmModalOkBtn = document.getElementById("confirm-modal-ok-btn");

let allUsers = [];
let activeRole = "all";
let managerEmail = "";
let managerPassword = "";
let currentUid = "";

/* ------------------------------------------------------------------
   Live "online" status now comes from Realtime Database presence
   (/presence/{uid}, written by presence.js using onDisconnect), NOT
   from staff/{uid}.status in Firestore. That Firestore field is only
   ever set to "offline" by the SIGN OUT button, so anyone who closed
   a tab, lost connection, or crashed without clicking Sign Out stayed
   "online" forever — which is why every account looked active.
   presence.js is server-enforced (Firebase flips it on disconnect
   even if the client never runs another line of code), so this is
   accurate in real time.

   NOTE: this only works once the Realtime Database rules actually
   grant read/write on the "presence" node.
------------------------------------------------------------------ */
let presenceMap = {}; // uid -> boolean (true only while actually connected)
let presenceListenerAttached = false;

function isUserOnline(uid) {
  return presenceMap[uid] === true;
}

function startPresenceListener() {
  if (presenceListenerAttached) return;
  presenceListenerAttached = true;

  onValue(ref(rtdb, "presence"), (snapshot) => {
    const val = snapshot.val() || {};
    presenceMap = {};
    Object.entries(val).forEach(([uid, data]) => {
      presenceMap[uid] = data?.online === true;
    });
    recomputeActiveStat();
    applyFilters(); // re-render rows so status dots reflect the update
  });
}

function recomputeActiveStat() {
  document.getElementById("stat-active").textContent =
    allUsers.filter(u => isUserOnline(u.id)).length;
}

/* ------------------------------------------------------------------
   Custom confirm modal — drop-in replacement for window.confirm().
   Usage: const ok = await showConfirmModal({ title, message, danger });
   Resolves true if the user clicked Confirm, false on Cancel or
   backdrop click.
------------------------------------------------------------------ */
function showConfirmModal({ title = "Are you sure?", message = "", danger = false } = {}) {
  return new Promise((resolve) => {
    confirmModalTitle.textContent = title;
    confirmModalMessage.textContent = message;

    confirmModalOkBtn.textContent = danger ? "Remove" : "Confirm";
    confirmModalOkBtn.style.background = danger ? "#e53935" : "#1a73e8";

    confirmModal.style.display = "flex";

    const cleanup = (result) => {
      confirmModal.style.display = "none";
      confirmModalOkBtn.removeEventListener("click", onOk);
      confirmModalCancelBtn.removeEventListener("click", onCancel);
      confirmModal.removeEventListener("click", onBackdrop);
      resolve(result);
    };

    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const onBackdrop = (e) => {
      if (e.target === confirmModal) cleanup(false);
    };

    confirmModalOkBtn.addEventListener("click", onOk);
    confirmModalCancelBtn.addEventListener("click", onCancel);
    confirmModal.addEventListener("click", onBackdrop);
  });
}

// Auth check
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = "LogInScreen.html";
    return;
  }

  currentUid = user.uid;

  const staffDoc = await getDoc(doc(db, "staff", user.uid));
  if (staffDoc.exists() && staffDoc.data().role === "manager") {
    addUserBtn.style.display = "block";
    managerEmail = staffDoc.data().email;
    managerPassword = sessionStorage.getItem("managerPassword") ?? "";
  }

  startPresenceListener();
  await loadUsers();
});

// Load users from Firestore
async function loadUsers() {
  try {
    const querySnapshot = await getDocs(collection(db, "staff"));

    allUsers = [];
    let supervisorCount = 0;

    querySnapshot.forEach((docSnap) => {
      const u = docSnap.data();
      if (u.role === "supervisor") supervisorCount++;

      allUsers.push({
        id: docSnap.id,
        name: u.name ?? "—",
        employeeId: u.employeeId ?? "—",
        role: u.role ?? "staff",
        lastLogin: u.lastLogin ?? "—"
      });
    });

    document.getElementById("stat-total").textContent = allUsers.length;
    document.getElementById("stat-supervisors").textContent = supervisorCount;
    recomputeActiveStat();

    renderTable(allUsers);

  } catch (error) {
    console.error("Error loading users:", error);
    tableBody.innerHTML = `<tr><td colspan="6">Failed to load users.</td></tr>`;
  }
}

// Render table rows
function renderTable(users) {
  document.getElementById("user-count").textContent = `${users.length} Active Users`;

  if (users.length === 0) {
    tableBody.innerHTML = `<tr><td colspan="6">No users found.</td></tr>`;
    return;
  }

  tableBody.innerHTML = "";
  users.forEach((u) => {
    const isOnline = isUserOnline(u.id);
    const isManager = u.role === "manager";
    const isSelf = u.id === currentUid;
    const row = document.createElement("tr");
    row.dataset.id = u.id;
    row.innerHTML = `
      <td>${u.name}</td>
      <td>${u.employeeId}</td>
      <td>${u.role.charAt(0).toUpperCase() + u.role.slice(1)}</td>
      <td><span class="status-dot ${isOnline ? 'online' : 'offline'}" style="${isOnline ? 'background-color:#22c55e;' : ''}"></span> ${isOnline ? 'Online' : 'Offline'}</td>
      <td>${u.lastLogin}</td>
      <td class="actions-cell" style="text-align:center;">
        ${isManager
          ? `<span style="color:#9ca3af;">—</span>`
          : `
        <button class="btn-action-role" style="background:#1a73e8; color:#fff; border:none;" ${isSelf ? `disabled title="You can't change your own role"` : ""}>CHANGE ROLE</button>
        <button class="btn-action-remove" style="background:#1a73e8; color:#fff; border:none;" ${isSelf ? `disabled title="You can't remove yourself"` : ""}>REMOVE</button>
        `}
      </td>
    `;
    tableBody.appendChild(row);
  });
}

// Filters
function applyFilters() {
  const search = searchInput.value.toLowerCase();
  const sort = sortSelect.value;

  let filtered = allUsers.filter(u => {
    const matchesSearch = u.name.toLowerCase().includes(search) ||
                          u.employeeId.toLowerCase().includes(search);
    const matchesRole = activeRole === "all" || u.role === activeRole;
    return matchesSearch && matchesRole;
  });

  if (sort === "name-asc") filtered.sort((a, b) => a.name.localeCompare(b.name));
  else if (sort === "name-desc") filtered.sort((a, b) => b.name.localeCompare(a.name));

  renderTable(filtered);
}

pillBtns.forEach(btn => {
  btn.addEventListener("click", () => {
    pillBtns.forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    activeRole = btn.dataset.role;
    applyFilters();
  });
});

searchInput.addEventListener("input", applyFilters);
sortSelect.addEventListener("change", applyFilters);

// Row action buttons (Change Role / Remove) — delegated, survives re-renders
tableBody.addEventListener("click", async (e) => {
  const row = e.target.closest("tr");
  if (!row) return;
  const userId = row.dataset.id;
  const user = allUsers.find(u => u.id === userId);
  if (!user) return;

  if (e.target.classList.contains("btn-action-role")) {
    await handleChangeRole(user, e.target);
  } else if (e.target.classList.contains("btn-action-remove")) {
    await handleRemoveUser(user, e.target);
  }
});

async function handleChangeRole(user, btn) {
  if (user.role === "manager" || user.id === currentUid) return;

  const newRole = user.role === "staff" ? "supervisor" : "staff";
  const confirmed = await showConfirmModal({
    title: "Change role?",
    message: `Change ${user.name}'s role from ${user.role} to ${newRole}?`
  });
  if (!confirmed) return;

  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "...";

  try {
    await updateDoc(doc(db, "staff", user.id), { role: newRole });
    await loadUsers(); // refreshes table + stat cards (supervisor count, etc.)
  } catch (error) {
    console.error("Change role error:", error);
    alert(`Failed to change role: ${error.message}`);
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

async function handleRemoveUser(user, btn) {
  if (user.role === "manager" || user.id === currentUid) return;

  const confirmed = await showConfirmModal({
    title: "Remove user?",
    message: `Remove ${user.name} (${user.employeeId})?\n\nThis deletes their record. Their login account isn't deleted (that needs an admin action) — they just won't appear in the system anymore.`,
    danger: true
  });
  if (!confirmed) return;

  btn.disabled = true;
  btn.textContent = "...";

  try {
    await deleteDoc(doc(db, "staff", user.id));
    await loadUsers();
  } catch (error) {
    console.error("Remove user error:", error);
    alert(`Failed to remove user: ${error.message}`);
    btn.disabled = false;
    btn.textContent = "REMOVE";
  }
}

// Open modal
addUserBtn.addEventListener("click", () => {
  modal.style.display = "flex";
  modalError.style.display = "none";
  document.getElementById("new-name").value = "";
  document.getElementById("new-empid").value = "";
  document.getElementById("new-email").value = "";
  document.getElementById("new-role").value = "staff";
});

// Close modal
cancelModalBtn.addEventListener("click", () => {
  modal.style.display = "none";
});

// Create new account
confirmAddBtn.addEventListener("click", async () => {
  const name = document.getElementById("new-name").value.trim();
  const empId = document.getElementById("new-empid").value.trim();
  const email = document.getElementById("new-email").value.trim();
  const role = document.getElementById("new-role").value;

  modalError.style.display = "none";

  if (!name || !empId || !email) {
    modalError.textContent = "Please fill in all fields.";
    modalError.style.display = "block";
    return;
  }

  if (!managerEmail || !managerPassword) {
    modalError.textContent = "Session expired. Please sign out and sign in again.";
    modalError.style.display = "block";
    return;
  }

  confirmAddBtn.textContent = "Creating...";
  confirmAddBtn.disabled = true;

  try {
    const newUserCredential = await createUserWithEmailAndPassword(auth, email, DEFAULT_PASSWORD);
    const newUid = newUserCredential.user.uid;

    await setDoc(doc(db, "staff", newUid), {
      name,
      employeeId: empId,
      email,
      role,
      status: "offline",
      lastLogin: "—",
      firstLogin: true,
      createdAt: serverTimestamp()
    });

    await signInWithEmailAndPassword(auth, managerEmail, managerPassword);

    modal.style.display = "none";
    await loadUsers();

    alert(`✅ Account created!\nEmployee ID: ${empId}\nDefault Password: ${DEFAULT_PASSWORD}\n\nShare these credentials with the staff member.`);

  } catch (error) {
    console.error("Create account error:", error.code, error.message);

    if (error.code === "auth/email-already-in-use") {
      modalError.textContent = "That email is already registered.";
    } else if (error.code === "auth/invalid-email") {
      modalError.textContent = "Invalid email address.";
    } else {
      modalError.textContent = `Failed to create account: ${error.message}`;
    }
    modalError.style.display = "block";

    try {
      await signInWithEmailAndPassword(auth, managerEmail, managerPassword);
    } catch (e) {
      console.error("Could not re-sign in manager:", e);
      window.location.href = "LogInScreen.html";
    }
  } finally {
    confirmAddBtn.textContent = "Create Account";
    confirmAddBtn.disabled = false;
  }
});

// Sign out
document.getElementById("signout-btn").addEventListener("click", async () => {
  const uid = sessionStorage.getItem("uid");
  if (uid) {
    await updateDoc(doc(db, "staff", uid), { status: "offline" });
  }
  await signOut(auth);
  sessionStorage.clear();
  window.location.href = "LogInScreen.html";
});
