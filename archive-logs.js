/**
 * Weekly Log Rotation & Archiving for /parkingLogs (Spark-plan friendly)
 *
 * Archives COMPLETED parking logs older than the start of the current week
 * (Monday 00:00:00 local time) into:
 *   1. Google Cloud Firestore -> collection "archivedParkingLogs"
 *   2. Local backup file      -> ./archives/parkingLogs-<timestamp>.json
 * Then removes the archived entries from RTDB /parkingLogs.
 *
 * Usage:
 *   node archive-logs.js              # archive COMPLETED logs older than this week
 *   node archive-logs.js --dry-run    # preview without writing or deleting
 *   node archive-logs.js --days=0     # optional override: archive all COMPLETED logs
 */
const fs = require("fs");
const path = require("path");
const { initializeApp, cert } = require("firebase-admin/app");
const { getDatabase } = require("firebase-admin/database");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

const DATABASE_URL =
  "https://qr-based-real-time-monitoring-default-rtdb.asia-southeast1.firebasedatabase.app";
const KEY_PATH = path.join(__dirname, "serviceAccountKey.json");
const ARCHIVES_DIR = path.join(__dirname, "archives");

function getStartOfCurrentWeekSeconds() {
  const now = new Date();
  const day = now.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const diffToMonday = day === 0 ? 6 : day - 1;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMonday, 0, 0, 0, 0);
  return Math.floor(monday.getTime() / 1000);
}

function getLogEpochSeconds(log) {
  const epoch = Number(log.entryEpoch);
  if (Number.isFinite(epoch) && epoch > 0) return epoch;
  if (typeof log.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(log.date)) {
    const parsed = new Date(`${log.date}T00:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      return Math.floor(parsed.getTime() / 1000);
    }
  }
  return 0;
}

function parseArgs(argv) {
  let days = null;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg.startsWith("--days=")) {
      const parsed = Number(arg.slice("--days=".length));
      if (!Number.isNaN(parsed) && parsed >= 0) {
        days = parsed;
      }
    }
  }
  return { days, dryRun };
}

async function main() {
  if (!fs.existsSync(KEY_PATH)) {
    console.error(`[archive-logs] Missing serviceAccountKey.json at ${KEY_PATH}`);
    process.exit(1);
  }

  const { days, dryRun } = parseArgs(process.argv.slice(2));
  const serviceAccount = require(KEY_PATH);

  initializeApp({
    credential: cert(serviceAccount),
    databaseURL: DATABASE_URL,
  });

  const rtdb = getDatabase();
  const firestore = getFirestore();
  const logsRef = rtdb.ref("parkingLogs");

  const cutoffSeconds =
    days === null
      ? getStartOfCurrentWeekSeconds()
      : Math.floor(Date.now() / 1000) - days * 86400;

  const cutoffLabel = new Date(cutoffSeconds * 1000).toLocaleString();
  console.log(
    `[archive-logs] Checking /parkingLogs (archiving COMPLETED logs before ${cutoffLabel}, dryRun: ${dryRun})...`
  );

  const snapshot = await logsRef.once("value");
  const allLogs = snapshot.val() || {};
  const entries = Object.entries(allLogs);

  const toArchive = {};
  for (const [logId, log] of entries) {
    if (!log || log.status !== "COMPLETED") continue;
    const entryEpoch = getLogEpochSeconds(log);
    if (days === 0 || (entryEpoch > 0 && entryEpoch < cutoffSeconds)) {
      toArchive[logId] = log;
    }
  }

  const archiveIds = Object.keys(toArchive);
  if (archiveIds.length === 0) {
    console.log("[archive-logs] No COMPLETED logs older than this week. Nothing to rotate.");
    process.exit(0);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const docId = `parkingLogs-${stamp}`;

  console.log(
    `[archive-logs] Found ${archiveIds.length} log(s) to archive -> Firestore archivedParkingLogs/${docId}`
  );

  if (dryRun) {
    console.log("[archive-logs] Dry run enabled. No archive written or RTDB deletion performed.");
    process.exit(0);
  }

  const archiveRecord = {
    archivedAt: new Date().toISOString(),
    cutoff: new Date(cutoffSeconds * 1000).toISOString(),
    count: archiveIds.length,
    logs: toArchive,
  };

  // 1. Save to Firestore (Google Cloud, free on Spark plan)
  await firestore.collection("archivedParkingLogs").doc(docId).set({
    ...archiveRecord,
    createdAt: FieldValue.serverTimestamp(),
  });
  console.log(`[archive-logs] Saved archive to Firestore: archivedParkingLogs/${docId}`);

  // 2. Save local JSON backup in ./archives/
  fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
  const localFile = path.join(ARCHIVES_DIR, `${docId}.json`);
  fs.writeFileSync(localFile, JSON.stringify(archiveRecord, null, 2), "utf8");
  console.log(`[archive-logs] Saved local backup: ${localFile}`);

  // 3. Remove archived logs from RTDB /parkingLogs
  const updates = {};
  for (const id of archiveIds) {
    updates[id] = null;
  }
  await logsRef.update(updates);

  console.log(`[archive-logs] Removed ${archiveIds.length} archived log(s) from RTDB /parkingLogs.`);
  process.exit(0);
}

main().catch((err) => {
  console.error("[archive-logs] Failed:", err);
  process.exit(1);
});
