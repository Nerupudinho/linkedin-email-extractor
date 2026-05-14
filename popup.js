const btn = document.getElementById("extract-btn");
const statusEl = document.getElementById("status");

function setStatus(msg, type = "info") {
  statusEl.className = type;
  if (type === "info") {
    statusEl.innerHTML = `<span class="spinner"></span>${msg}`;
  } else {
    statusEl.textContent = msg;
  }
}

function clearStatus() {
  statusEl.className = "";
  statusEl.textContent = "";
}

btn.addEventListener("click", async () => {
  clearStatus();
  btn.disabled = true;

  // Get the active tab
  let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab) {
    setStatus("No active tab found.", "error");
    btn.disabled = false;
    return;
  }

  const url = tab.url || "";
  const isLinkedIn =
    url.includes("linkedin.com/posts/") ||
    url.includes("linkedin.com/feed/update/");

  if (!isLinkedIn) {
    setStatus("Navigate to a LinkedIn post first.", "error");
    btn.disabled = false;
    return;
  }

  // Inject content script dynamically in case the user navigated
  // to a LinkedIn post after the extension was installed (SPA navigation
  // means the static content_scripts declaration may have missed the page).
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"],
    });
  } catch (_) {
    // Script may already be injected — ignore the error and proceed.
  }

  // Phase 1 — expand all comments
  setStatus("Expanding comments...");

  chrome.tabs.sendMessage(
    tab.id,
    { action: "expandComments" },
    (response) => {
      if (chrome.runtime.lastError) {
        setStatus(
          "Could not reach the page. Please refresh and try again.",
          "error"
        );
        btn.disabled = false;
        return;
      }

      if (!response || !response.ok) {
        setStatus(response?.error || "Failed to expand comments.", "error");
        btn.disabled = false;
        return;
      }

      // Phase 2 — extract emails
      setStatus("Extracting emails...");

      chrome.tabs.sendMessage(
        tab.id,
        { action: "extractEmails" },
        (response2) => {
          btn.disabled = false;

          if (chrome.runtime.lastError) {
            setStatus("Extraction failed. Please try again.", "error");
            return;
          }

          if (!response2 || !response2.ok) {
            setStatus(response2?.error || "Extraction failed.", "error");
            return;
          }

          const count = response2.count || 0;
          if (count === 0) {
            setStatus("Done. No emails found in comments.", "success");
          } else {
            setStatus(`Done! Found ${count} email${count === 1 ? "" : "s"}. CSV downloaded.`, "success");
          }
        }
      );
    }
  );
});
