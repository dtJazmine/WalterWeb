import { auth, db } from "./firebase.js";
import { onAuthStateChanged, updatePassword, reauthenticateWithCredential, EmailAuthProvider, signOut } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { doc, getDoc, updateDoc } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const passwordError = document.getElementById("password-error");
const passwordSuccess = document.getElementById("password-success");
const savePasswordBtn = document.getElementById("save-password-btn");
const firstLoginBanner = document.getElementById("first-login-banner");
const profileName = document.getElementById("profile-name");

const isFirstLogin = new URLSearchParams(window.location.search).get("firstLogin") === "true";

let currentUser = null;

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = "LogInScreen.html";
    return;
  }

  currentUser = user;

  const staffDoc = await getDoc(doc(db, "staff", user.uid));
  if (staffDoc.exists()) {
    const data = staffDoc.data();
    profileName.textContent = data.name ?? "User";

    if (isFirstLogin || data.firstLogin === true) {
      firstLoginBanner.style.display = "block";
    }

    // Show whatever profile photo is already on file, if any.
    if (data.photoURL) {
      applyProfilePhoto(data.photoURL);
    }
  }
});

// Save password
savePasswordBtn.addEventListener("click", async () => {
  const currentPassword = document.getElementById("current-password").value.trim();
  const newPassword = document.getElementById("new-password").value.trim();
  const confirmPassword = document.getElementById("confirm-password").value.trim();

  passwordError.style.display = "none";
  passwordSuccess.style.display = "none";

  if (!currentPassword || !newPassword || !confirmPassword) {
    passwordError.textContent = "Please fill in all password fields.";
    passwordError.style.display = "block";
    return;
  }

  if (newPassword.length < 6) {
    passwordError.textContent = "New password must be at least 6 characters.";
    passwordError.style.display = "block";
    return;
  }

  if (newPassword !== confirmPassword) {
    passwordError.textContent = "New passwords do not match.";
    passwordError.style.display = "block";
    return;
  }

  if (newPassword === "Waltermart@1234") {
    passwordError.textContent = "Please choose a different password from the default.";
    passwordError.style.display = "block";
    return;
  }

  try {
    // Re-authenticate with current password first
    const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
    await reauthenticateWithCredential(currentUser, credential);

    // Update password
    await updatePassword(currentUser, newPassword);

    // Mark firstLogin as false
    await updateDoc(doc(db, "staff", currentUser.uid), {
      firstLogin: false
    });

    // Update sessionStorage password in case manager needs it
    sessionStorage.setItem("managerPassword", newPassword);

    passwordSuccess.textContent = "✅ Password updated successfully!";
    passwordSuccess.style.display = "block";
    firstLoginBanner.style.display = "none";

    document.getElementById("current-password").value = "";
    document.getElementById("new-password").value = "";
    document.getElementById("confirm-password").value = "";

    // If first login, redirect to dashboard after short delay
    if (isFirstLogin) {
      setTimeout(() => {
        window.location.href = "Dashboard.html";
      }, 1500);
    }

  } catch (error) {
    console.error(error);
    if (error.code === "auth/wrong-password" || error.code === "auth/invalid-credential") {
      passwordError.textContent = "Current password is incorrect.";
    } else {
      passwordError.textContent = "Failed to update password. Try again.";
    }
    passwordError.style.display = "block";
  }
});

// Password visibility toggles
// Each toggle holds two SVGs (closed/open); we just flip which one is
// shown rather than swapping text/emoji. Inputs are type="password" by
// default, so the closed-eye icon is what's visible on page load.
document.querySelectorAll(".visibility-eye").forEach(eye => {
  const closedIcon = eye.querySelector(".icon-eye-closed");
  const openIcon = eye.querySelector(".icon-eye-open");

  eye.addEventListener("click", () => {
    const input = eye.previousElementSibling;
    const willShow = input.type === "password";
    input.type = willShow ? "text" : "password";
    eye.dataset.visible = String(willShow);
    closedIcon.style.display = willShow ? "none" : "block";
    openIcon.style.display = willShow ? "block" : "none";
  });
});

/* ----------------------------------------------------------------------
   Dark / Light mode — now persisted to localStorage and applied via a
   class on <html> instead of inline styles, so darkmode.css (linked on
   every page) can style the WHOLE app consistently, not just this page's
   .settings-card elements. The inline script in each page's <head>
   reads this same localStorage key on load so the preference carries
   across Dashboard, Live Parking Map, User List, Customer List, Record
   Logs, and Settings.
---------------------------------------------------------------------- */
const DARK_MODE_KEY = "waltermart-dark-mode";
const modeRadios = document.querySelectorAll('input[name="preferenceMode"]');
const lightRadio = modeRadios[0];
const darkRadio = modeRadios[1];

function setDarkMode(enabled) {
  document.documentElement.classList.toggle("dark-mode", enabled);
  localStorage.setItem(DARK_MODE_KEY, enabled ? "true" : "false");
}

// Reflect the saved preference in the radio buttons on load — without
// this, the toggle could visually show "Light mode" selected even
// though dark mode is actually active (set by the <head> snippet).
const savedDarkMode = localStorage.getItem(DARK_MODE_KEY) === "true";
if (savedDarkMode) {
  darkRadio.checked = true;
} else {
  lightRadio.checked = true;
}

modeRadios.forEach((radio, index) => {
  radio.addEventListener("change", () => {
    setDarkMode(index === 1); // index 1 = the dark mode radio
  });
});

/* ----------------------------------------------------------------------
   Profile photo
   - "Gallery" icon  -> pick an image file from the device and use it.
   - Middle circle   -> always mirrors whatever the current saved photo is
                        (falls back to a silhouette placeholder).
   - Camera icon     -> opens the device camera, lets the user snap a
                        photo, and uses that as the profile picture.

   Photos are stored as a resized, compressed base64 data URL on the
   staff document (field: photoURL). Resizing client-side keeps the
   payload small (well under Firestore's 1MB doc limit) without needing
   a separate Firebase Storage bucket/config.
---------------------------------------------------------------------- */
const photoError = document.getElementById("photo-error");
const photoSuccess = document.getElementById("photo-success");
const activeAvatarImg = document.getElementById("active-avatar-img");
const activeAvatarPlaceholder = document.getElementById("active-avatar-placeholder");
const headerAvatarImg = document.getElementById("header-avatar-img");
const headerAvatarPlaceholder = document.getElementById("header-avatar-placeholder");

const galleryIcon = document.getElementById("select-gallery-icon");
const cameraIcon = document.getElementById("select-camera-icon");
const photoUploadInput = document.getElementById("photo-upload-input");
const updatePhotoLabelBtn = document.getElementById("update-photo-label-btn");

const MAX_PHOTO_DIMENSION = 300; // px, keeps the stored base64 small
const PHOTO_JPEG_QUALITY = 0.85;

function showPhotoMessage(message, isError) {
  photoError.style.display = "none";
  photoSuccess.style.display = "none";
  const target = isError ? photoError : photoSuccess;
  target.textContent = message;
  target.style.display = "block";
  setTimeout(() => { target.style.display = "none"; }, 3000);
}

// Puts a data URL into every place the profile photo is shown.
function applyProfilePhoto(dataUrl) {
  activeAvatarImg.src = dataUrl;
  activeAvatarImg.style.display = "block";
  activeAvatarPlaceholder.style.display = "none";

  headerAvatarImg.src = dataUrl;
  headerAvatarImg.style.display = "block";
  headerAvatarPlaceholder.style.display = "none";
}

// Draws any image-like source (HTMLImageElement or HTMLVideoElement)
// onto a canvas, scaled down to MAX_PHOTO_DIMENSION, and returns a
// compressed JPEG data URL.
function drawSourceToDataUrl(source, sourceWidth, sourceHeight, mirror = false) {
  const scale = Math.min(1, MAX_PHOTO_DIMENSION / Math.max(sourceWidth, sourceHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sourceWidth * scale);
  canvas.height = Math.round(sourceHeight * scale);

  const ctx = canvas.getContext("2d");
  if (mirror) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);

  return canvas.toDataURL("image/jpeg", PHOTO_JPEG_QUALITY);
}

async function savePhotoToProfile(dataUrl) {
  if (!currentUser) return;
  await updateDoc(doc(db, "staff", currentUser.uid), { photoURL: dataUrl });
  applyProfilePhoto(dataUrl);
  showPhotoMessage("✅ Profile photo updated!", false);
}

// --- Upload from device ---
function openGalleryPicker() {
  photoUploadInput.click();
}
galleryIcon.addEventListener("click", openGalleryPicker);
updatePhotoLabelBtn.addEventListener("click", openGalleryPicker);

photoUploadInput.addEventListener("change", () => {
  const file = photoUploadInput.files[0];
  photoUploadInput.value = ""; // allow re-selecting the same file later
  if (!file) return;

  if (!file.type.startsWith("image/")) {
    showPhotoMessage("Please select an image file.", true);
    return;
  }

  const img = new Image();
  const objectUrl = URL.createObjectURL(file);
  img.onload = async () => {
    try {
      const dataUrl = drawSourceToDataUrl(img, img.naturalWidth, img.naturalHeight);
      await savePhotoToProfile(dataUrl);
    } catch (err) {
      console.error(err);
      showPhotoMessage("Failed to save photo. Try again.", true);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };
  img.onerror = () => {
    URL.revokeObjectURL(objectUrl);
    showPhotoMessage("Couldn't read that image. Try a different file.", true);
  };
  img.src = objectUrl;
});

// --- Take a photo with the camera ---
const cameraModalOverlay = document.getElementById("camera-modal-overlay");
const cameraVideo = document.getElementById("camera-video");
const cameraCanvasPreview = document.getElementById("camera-canvas-preview");
const cameraError = document.getElementById("camera-error");
const cameraCaptureBtn = document.getElementById("camera-capture-btn");
const cameraRetakeBtn = document.getElementById("camera-retake-btn");
const cameraSaveBtn = document.getElementById("camera-save-btn");
const cameraCancelBtn = document.getElementById("camera-cancel-btn");

let cameraStream = null;
let capturedDataUrl = null;

async function openCameraModal() {
  cameraError.style.display = "none";
  capturedDataUrl = null;
  cameraModalOverlay.classList.add("open");

  cameraVideo.style.display = "block";
  cameraCanvasPreview.style.display = "none";
  cameraCaptureBtn.style.display = "block";
  cameraRetakeBtn.style.display = "none";
  cameraSaveBtn.style.display = "none";

  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user" },
      audio: false
    });
    cameraVideo.srcObject = cameraStream;
  } catch (err) {
    console.error(err);
    cameraError.textContent = "Couldn't access the camera. Check permissions and try again.";
    cameraError.style.display = "block";
    cameraCaptureBtn.style.display = "none";
  }
}

function stopCameraStream() {
  if (cameraStream) {
    cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null;
  }
  cameraVideo.srcObject = null;
}

function closeCameraModal() {
  stopCameraStream();
  cameraModalOverlay.classList.remove("open");
}

cameraIcon.addEventListener("click", openCameraModal);
cameraCancelBtn.addEventListener("click", closeCameraModal);

cameraCaptureBtn.addEventListener("click", () => {
  if (!cameraVideo.videoWidth) return;

  // Mirror the capture so the saved photo matches what the user saw
  // in the (mirrored) preview, rather than coming out flipped.
  capturedDataUrl = drawSourceToDataUrl(cameraVideo, cameraVideo.videoWidth, cameraVideo.videoHeight, true);

  const previewCtx = cameraCanvasPreview.getContext("2d");
  const previewImg = new Image();
  previewImg.onload = () => {
    cameraCanvasPreview.width = previewImg.width;
    cameraCanvasPreview.height = previewImg.height;
    previewCtx.drawImage(previewImg, 0, 0);
  };
  previewImg.src = capturedDataUrl;

  cameraVideo.style.display = "none";
  cameraCanvasPreview.style.display = "block";
  cameraCaptureBtn.style.display = "none";
  cameraRetakeBtn.style.display = "block";
  cameraSaveBtn.style.display = "block";
});

cameraRetakeBtn.addEventListener("click", () => {
  capturedDataUrl = null;
  cameraVideo.style.display = "block";
  cameraCanvasPreview.style.display = "none";
  cameraCaptureBtn.style.display = "block";
  cameraRetakeBtn.style.display = "none";
  cameraSaveBtn.style.display = "none";
});

cameraSaveBtn.addEventListener("click", async () => {
  if (!capturedDataUrl) return;
  try {
    await savePhotoToProfile(capturedDataUrl);
    closeCameraModal();
  } catch (err) {
    console.error(err);
    cameraError.textContent = "Failed to save photo. Try again.";
    cameraError.style.display = "block";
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
