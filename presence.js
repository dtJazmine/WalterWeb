/* ----------------------------------------------------------------------
   presence.js — tracks whether the signed-in user is actually connected,
   using Realtime Database's server-side onDisconnect().

   WHY THIS EXISTS
   The "online/offline" status shown in User List currently comes from
   staff/{uid}.status in Firestore, which is only ever set to "offline"
   by the SIGN OUT button's click handler. If a user just closes the
   tab, loses wifi, or the browser crashes, that click never happens —
   so their status stays "online" in Firestore forever, which is why
   every account that has ever logged in shows up as active.

   Firestore has no equivalent of "run this when the client disappears."
   Realtime Database does: onDisconnect() registers a write with the
   Firebase server itself, so it fires even if the client never gets to
   run another line of code.

   HOW IT'S USED
   Import this once per page — see the <script type="module" src=
   "presence.js"> tag added right after firebase.js on each page — so
   presence stays accurate no matter where the user is in the app, not
   just while User List happens to be open. It writes to
   /presence/{uid} in Realtime Database; UserList.js reads that node
   live (instead of Firestore's status field) to know who's actually
   online right now.
---------------------------------------------------------------------- */
import { auth, rtdb } from "./firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { ref, onValue, onDisconnect, set, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

onAuthStateChanged(auth, (user) => {
  if (!user) return;

  const presenceRef = ref(rtdb, `presence/${user.uid}`);
  const connectedRef = ref(rtdb, ".info/connected");

  onValue(connectedRef, (snapshot) => {
    // .info/connected fires "false" once before the socket is actually
    // up — ignore that, we only care once we're truly connected.
    if (snapshot.val() !== true) return;

    // Tell the Realtime Database SERVER what to write if this specific
    // connection ever drops. This is registered per-connection, so
    // closing one tab while another stays open correctly leaves the
    // user marked online until the last connection disconnects.
    onDisconnect(presenceRef)
      .set({ online: false, lastChanged: serverTimestamp() })
      .then(() => {
        // Only mark online once the disconnect handler is safely
        // registered with the server — otherwise a disconnect between
        // "connected" and here would never get cleaned up.
        set(presenceRef, { online: true, lastChanged: serverTimestamp() });
      });
  });
});
