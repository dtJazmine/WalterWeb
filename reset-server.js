/**
 * Local helper server for manager-approved password resets.
 *
 * Setup:
 * 1. Firebase Console -> Project Settings -> Service accounts -> Generate new private key
 * 2. Save the downloaded JSON file as: serviceAccountKey.json (in this folder)
 * 3. Run: node reset-server.js
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { initializeApp, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

const PORT = process.env.PORT || 3001;
const KEY_PATH = path.join(__dirname, "serviceAccountKey.json");

if (!fs.existsSync(KEY_PATH)) {
  console.error(
    "\n[reset-server] Missing serviceAccountKey.json!\n" +
    "Download it from Firebase Console -> Project Settings -> Service accounts -> Generate new private key,\n" +
    `and save it to: ${KEY_PATH}\n`
  );
  process.exit(1);
}

const serviceAccount = require(KEY_PATH);

initializeApp({
  credential: cert(serviceAccount),
});

const firestore = getFirestore();
const auth = getAuth();

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(payload));
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  if (req.method === "POST" && req.url === "/reset-password") {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1e5) req.destroy();
    });

    req.on("end", async () => {
      try {
        const { requestId, newPassword } = JSON.parse(body || "{}");

        if (!requestId || typeof requestId !== "string") {
          return sendJson(res, 400, { error: "Missing requestId." });
        }
        if (!newPassword || typeof newPassword !== "string" || newPassword.length < 6) {
          return sendJson(res, 400, { error: "Password must be at least 6 characters." });
        }

        const reqRef = firestore.collection("passwordResetRequests").doc(requestId);
        const reqSnap = await reqRef.get();

        if (!reqSnap.exists) {
          return sendJson(res, 404, { error: "Reset request not found." });
        }

        const reqData = reqSnap.data();
        if (reqData.status !== "approved") {
          return sendJson(res, 403, { error: "Reset request is not approved." });
        }
        if (!reqData.uid) {
          return sendJson(res, 400, { error: "Reset request is missing user UID." });
        }

        await auth.updateUser(reqData.uid, { password: newPassword });

        await reqRef.update({
          status: "completed",
          updatedAt: FieldValue.serverTimestamp(),
        });

        await firestore.collection("staff").doc(reqData.uid).update({
          firstLogin: false,
        }).catch(() => {});

        return sendJson(res, 200, { ok: true });
      } catch (err) {
        console.error("[reset-server] Error:", err);
        return sendJson(res, 500, { error: err.message || "Internal server error." });
      }
    });
    return;
  }

  sendJson(res, 404, { error: "Not found." });
});

server.listen(PORT, () => {
  console.log(`[reset-server] Listening on http://localhost:${PORT}`);
});
