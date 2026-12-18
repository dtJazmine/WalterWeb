import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

export const firebaseConfig = {
  apiKey: "AIzaSyDOqcoWfzB6vL0En3AdK_yj-uClKPwzJPI",
  authDomain: "qr-based-real-time-monitoring.firebaseapp.com",
  projectId: "qr-based-real-time-monitoring",
  storageBucket: "qr-based-real-time-monitoring.firebasestorage.app",
  messagingSenderId: "347301362281",
  appId: "1:347301362281:web:32218ece8c91c088e200f8",
  // TODO: fill this in after you create the Realtime Database (Firebase
  // Console → Realtime Database → Create Database). It'll look like
  // "https://qr-based-real-time-monitoring-default-rtdb.<region>.firebasedatabase.app"
  // and is shown right above the Data tab once the database exists.
  databaseURL: "https://qr-based-real-time-monitoring-default-rtdb.asia-southeast1.firebasedatabase.app/"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const rtdb = getDatabase(
    app,
    "https://qr-based-real-time-monitoring-default-rtdb.asia-southeast1.firebasedatabase.app"
); 
