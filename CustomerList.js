import { db } from "./firebase.js";
import { collection, getDocs } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { initRbac } from "./rbac.js";

const tableBody = document.getElementById("customer-table-body");
const searchInput = document.getElementById("search-input");
const sortSelect = document.getElementById("sort-select");

let allCustomers = [];

function extractPlateNumbers(user) {
  const plates = [];
  const addPlate = (val) => {
    if (!val) return;
    if (typeof val === "string") {
      val.split(",").forEach((part) => {
        const cleaned = part.trim();
        if (cleaned && !plates.includes(cleaned)) plates.push(cleaned);
      });
    } else if (Array.isArray(val)) {
      val.forEach(addPlate);
    } else if (typeof val === "object") {
      addPlate(val.plateNumber ?? val.plate ?? val.number ?? "");
    }
  };

  addPlate(user.plateNumber);
  addPlate(user.plateNumbers);
  addPlate(user.plates);
  addPlate(user.vehicles);

  return plates.length > 0 ? plates.join(", ") : "—";
}

async function loadCustomers() {
  try {
    const querySnapshot = await getDocs(collection(db, "users"));

    allCustomers = [];

    querySnapshot.forEach((doc) => {
      const user = doc.data();

      let dateRegistered = "—";
      let dateRaw = null;
      if (user.createdAt) {
        dateRaw = user.createdAt.toDate();
        dateRegistered = dateRaw.toLocaleDateString("en-PH", {
          year: "numeric",
          month: "long",
          day: "numeric"
        });
      }

      const cleanName = typeof user.name === "string" ? user.name.trim() : "";

      allCustomers.push({
        name: cleanName || "N/A",
        phoneNumber: user.phoneNumber ?? "—",
        plateNumber: extractPlateNumbers(user),
        dateRegistered,
        dateRaw
      });
    });

    document.querySelector(".header-title p").textContent =
      `${allCustomers.length} User accounts`;

    renderTable(allCustomers);

  } catch (error) {
    console.error("Error loading customers:", error);
    tableBody.innerHTML = `<tr><td colspan="4">Failed to load customers.</td></tr>`;
  }
}

function renderTable(customers) {
  if (customers.length === 0) {
    tableBody.innerHTML = `<tr><td colspan="4">No customers found.</td></tr>`;
    return;
  }

  tableBody.innerHTML = "";
  customers.forEach((user) => {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${user.name}</td>
      <td>${user.phoneNumber}</td>
      <td>${user.plateNumber}</td>
      <td>${user.dateRegistered}</td>
    `;
    tableBody.appendChild(row);
  });
}

function applyFilters() {
  const search = searchInput.value.toLowerCase();
  const sort = sortSelect.value;

  let filtered = allCustomers.filter(user =>
    user.name.toLowerCase().includes(search) ||
    user.plateNumber.toLowerCase().includes(search)
  );

  if (sort === "name-asc") filtered.sort((a, b) => a.name.localeCompare(b.name));
  else if (sort === "name-desc") filtered.sort((a, b) => b.name.localeCompare(a.name));
  else if (sort === "date-newest") filtered.sort((a, b) => (b.dateRaw ?? 0) - (a.dateRaw ?? 0));
  else if (sort === "date-oldest") filtered.sort((a, b) => (a.dateRaw ?? 0) - (b.dateRaw ?? 0));

  renderTable(filtered);
}

searchInput.addEventListener("input", applyFilters);
sortSelect.addEventListener("change", applyFilters);

const rbac = await initRbac({ requireCustomerAccess: true });
if (rbac) {
  loadCustomers();
}