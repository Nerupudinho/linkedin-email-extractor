/**
 * LinkedIn Email Extractor — Content Script
 *
 * Responsibilities:
 *  1. expandComments — repeatedly click "Load more comments", "View N more replies",
 *     and "Show more" buttons until none remain, giving LinkedIn's React renderer
 *     time to re-render between clicks.
 *  2. extractEmails  — walk every comment item in the DOM, pull the commenter's
 *     name, headline, and any email addresses found in the comment text, then
 *     trigger a CSV download.
 */

// ─── Helpers ────────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Return all visible, clickable buttons whose label matches any of the given
 *  substrings (case-insensitive). */
function findExpandButtons() {
  const keywords = [
    "load more comments",
    "more comments",
    "view more replies",
    "more replies",
    "show more replies",
    "show more",
    "more answers",
  ];

  const candidates = [];

  // <button> elements
  document.querySelectorAll("button").forEach((btn) => {
    const text = btn.innerText?.toLowerCase().trim() ?? "";
    if (keywords.some((kw) => text.includes(kw))) {
      candidates.push(btn);
    }
  });

  // Some LinkedIn "load more" controls are <span> or <a> acting as buttons
  document.querySelectorAll("[role='button']").forEach((el) => {
    if (el.tagName === "BUTTON") return; // already captured
    const text = el.innerText?.toLowerCase().trim() ?? "";
    if (keywords.some((kw) => text.includes(kw))) {
      candidates.push(el);
    }
  });

  return candidates;
}

/** Click every expand button found, then wait for React to re-render.
 *  Repeat until no buttons remain or we hit a safety cap. */
async function expandAllComments() {
  const MAX_ROUNDS = 60;       // up to 60 rounds of clicking
  const CLICK_DELAY_MS = 1500; // wait after each batch of clicks

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const buttons = findExpandButtons();
    if (buttons.length === 0) break;

    for (const btn of buttons) {
      try {
        btn.click();
        await sleep(200); // small gap between individual clicks
      } catch (_) {
        // stale element — skip
      }
    }

    // Give LinkedIn time to fetch + render new comment nodes
    await sleep(CLICK_DELAY_MS);
  }
}

// ─── Email extraction ────────────────────────────────────────────────────────

const EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;

/**
 * Try to read the commenter's display name from a comment item element.
 * LinkedIn has changed its DOM many times; we try several selector patterns
 * in priority order and fall back to an empty string.
 */
function extractName(commentEl) {
  const selectors = [
    ".comments-post-meta__name-text",
    ".comments-comment-meta__description-title",
    ".comments-comment-item__commenter-name",
    "[data-test-id='comment-actor-name']",
    ".comment-attribution__link span",
    ".update-components-actor__name",
    // Generic: first <span> or <a> with aria-label containing "profile"
  ];

  for (const sel of selectors) {
    const el = commentEl.querySelector(sel);
    if (el) {
      const text = el.innerText?.trim();
      if (text) return text;
    }
  }

  // Fallback: look for an <a> that links to a /in/ profile inside the comment header
  const profileLink = commentEl.querySelector("a[href*='/in/']");
  if (profileLink) {
    const text = profileLink.innerText?.trim();
    if (text) return text;
  }

  return "";
}

/**
 * Try to read the commenter's headline from a comment item element.
 */
function extractHeadline(commentEl) {
  const selectors = [
    ".comments-post-meta__headline",
    ".comments-comment-meta__description-subtitle",
    ".comments-comment-item__commenter-headline",
    "[data-test-id='comment-actor-headline']",
    ".comment-attribution__subtext",
    ".update-components-actor__description",
  ];

  for (const sel of selectors) {
    const el = commentEl.querySelector(sel);
    if (el) {
      const text = el.innerText?.trim();
      if (text) return text;
    }
  }

  return "";
}

/**
 * Return the full visible text of a comment body, trying multiple selectors.
 */
function extractCommentText(commentEl) {
  const selectors = [
    ".comments-comment-item__main-content",
    ".comments-comment-item-content-body",
    ".update-components-text",
    ".comments-comment-texteditor__content",
    "[data-test-id='comment-body']",
    ".comments-comment-item__inline-show-more-text",
  ];

  for (const sel of selectors) {
    const el = commentEl.querySelector(sel);
    if (el) {
      const text = el.innerText?.trim();
      if (text) return text;
    }
  }

  // Last resort: innerText of the whole comment element
  return commentEl.innerText?.trim() ?? "";
}

/**
 * Walk all comment item nodes in the page and return an array of
 * { name, headline, email } records (one row per unique email).
 */
function scrapeEmails() {
  const commentSelectors = [
    ".comments-comment-item",
    ".comments-comment-thread__comment",
    "[data-test-id='comment-item']",
    ".comment-item",
  ];

  let commentEls = [];
  for (const sel of commentSelectors) {
    const found = Array.from(document.querySelectorAll(sel));
    if (found.length > 0) {
      commentEls = found;
      break;
    }
  }

  // If none of the known selectors matched (LinkedIn may have updated its DOM),
  // fall back to scanning the full page body for emails.
  if (commentEls.length === 0) {
    const bodyText = document.body.innerText ?? "";
    const emails = [...new Set(bodyText.match(EMAIL_RE) ?? [])];
    return emails.map((email) => ({ name: "", headline: "", email }));
  }

  const seen = new Set();
  const rows = [];

  for (const el of commentEls) {
    const commentText = extractCommentText(el);
    const matches = commentText.match(EMAIL_RE);
    if (!matches) continue;

    const name = extractName(el);
    const headline = extractHeadline(el);

    for (const email of matches) {
      const key = email.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ name, headline, email });
    }
  }

  return rows;
}

// ─── CSV download ────────────────────────────────────────────────────────────

function escapeCSV(value) {
  const str = String(value ?? "");
  // Wrap in quotes if the value contains a comma, quote, or newline
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCSV(rows) {
  const header = "Name,Headline,Email\n";
  const body = rows
    .map((r) => `${escapeCSV(r.name)},${escapeCSV(r.headline)},${escapeCSV(r.email)}`)
    .join("\n");

  const csvContent = header + body;
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = "linkedin_emails.csv";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  // Revoke after a short delay to allow the download to start
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ─── Message listener ────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === "expandComments") {
    expandAllComments()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));

    // Return true to keep the message channel open for the async response
    return true;
  }

  if (message.action === "extractEmails") {
    try {
      const rows = scrapeEmails();
      if (rows.length > 0) {
        downloadCSV(rows);
      }
      sendResponse({ ok: true, count: rows.length });
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
    }

    return true;
  }
});
