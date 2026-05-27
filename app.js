const STORAGE_KEY = "farmers-market-fund-v1";
const SYNC_CONFIG_KEY = "farmers-market-sync-v1";

const DEFAULT_STATE = {
  defaultBudget: 50,
  periodStart: "2026-05-27",
  periodEnd: "2026-06-30",
  children: []
};

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD"
});

const dateLabel = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric"
});

const fullDateLabel = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  year: "numeric"
});

const timeLabel = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit"
});

let state = loadState();
let syncConfig = loadSyncConfig();
let syncQueue = Promise.resolve();

const dom = {
  householdRemaining: document.querySelector("#householdRemaining"),
  householdSpent: document.querySelector("#householdSpent"),
  marketDayCount: document.querySelector("#marketDayCount"),
  defaultBudget: document.querySelector("#defaultBudget"),
  periodStart: document.querySelector("#periodStart"),
  periodEnd: document.querySelector("#periodEnd"),
  periodLabel: document.querySelector("#periodLabel"),
  settingsForm: document.querySelector("#settingsForm"),
  addChildForm: document.querySelector("#addChildForm"),
  childName: document.querySelector("#childName"),
  syncForm: document.querySelector("#syncForm"),
  syncUrl: document.querySelector("#syncUrl"),
  syncSecret: document.querySelector("#syncSecret"),
  syncStatus: document.querySelector("#syncStatus"),
  refreshSync: document.querySelector("#refreshSync"),
  uploadLocal: document.querySelector("#uploadLocal"),
  disableSync: document.querySelector("#disableSync"),
  storageModeLabel: document.querySelector("#storageModeLabel"),
  marketTimeline: document.querySelector("#marketTimeline"),
  childrenGrid: document.querySelector("#childrenGrid"),
  emptyState: document.querySelector("#emptyState"),
  resetAll: document.querySelector("#resetAll"),
  childTemplate: document.querySelector("#childCardTemplate")
};

dom.settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const budget = Number.parseFloat(dom.defaultBudget.value);

  if (!Number.isFinite(budget) || budget < 0) {
    dom.defaultBudget.focus();
    return;
  }

  state.defaultBudget = roundMoney(budget);
  state.periodStart = dom.periodStart.value || DEFAULT_STATE.periodStart;
  state.periodEnd = dom.periodEnd.value || DEFAULT_STATE.periodEnd;
  state.children = state.children.map((child) => ({
    ...child,
    budget: child.budgetWasCustomized ? child.budget : state.defaultBudget
  }));

  await persistAndRender("updateSettings", {
    defaultBudget: state.defaultBudget,
    periodStart: state.periodStart,
    periodEnd: state.periodEnd
  });
});

dom.addChildForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = dom.childName.value.trim();

  if (!name) {
    dom.childName.focus();
    return;
  }

  const child = {
    id: createId(),
    name,
    budget: state.defaultBudget,
    budgetWasCustomized: false,
    transactions: []
  };

  state.children.push(child);

  dom.childName.value = "";
  await persistAndRender("addChild", { childId: child.id, name });
});

dom.resetAll.addEventListener("click", async () => {
  const confirmed = window.confirm("Reset every child and all spending history?");
  if (!confirmed) return;

  state.children = [];
  await persistAndRender("resetAll");
});

dom.syncForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const url = dom.syncUrl.value.trim();
  const secret = dom.syncSecret.value.trim();

  if (!url) {
    dom.syncUrl.focus();
    return;
  }

  if (!secret) {
    dom.syncSecret.focus();
    return;
  }

  try {
    new URL(url);
  } catch {
    dom.syncUrl.focus();
    setSyncStatus("That Apps Script URL does not look valid.", "bad");
    return;
  }

  syncConfig = { url, secret };
  saveSyncConfig();
  renderSyncControls();
  setSyncStatus("Sync settings saved. Checking the Google Sheet...", "neutral");
  await refreshFromRemote({ offerUploadWhenEmpty: true });
});

dom.refreshSync.addEventListener("click", async () => {
  await refreshFromRemote();
});

dom.uploadLocal.addEventListener("click", async () => {
  if (!isSyncEnabled()) {
    setSyncStatus("Save an Apps Script URL and shared secret first.", "bad");
    return;
  }

  const confirmed = window.confirm("Replace the shared Google Sheet state with this device's current data?");
  if (!confirmed) return;
  await replaceRemoteState(cloneState(state));
});

dom.disableSync.addEventListener("click", () => {
  const confirmed = window.confirm("Turn off Google Sheet sync on this browser? Local data will stay here.");
  if (!confirmed) return;

  syncConfig = { url: "", secret: "" };
  localStorage.removeItem(SYNC_CONFIG_KEY);
  renderSyncControls();
  setSyncStatus("Local-only mode. Data is saved in this browser.", "neutral");
  render();
});

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return normalizeState(raw ? JSON.parse(raw) : DEFAULT_STATE);
  } catch {
    return normalizeState(DEFAULT_STATE);
  }
}

function loadSyncConfig() {
  try {
    const raw = localStorage.getItem(SYNC_CONFIG_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      url: typeof parsed.url === "string" ? parsed.url : "",
      secret: typeof parsed.secret === "string" ? parsed.secret : ""
    };
  } catch {
    return { url: "", secret: "" };
  }
}

function saveSyncConfig() {
  localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(syncConfig));
}

async function persistAndRender(remoteAction, remoteParams = {}) {
  saveLocalState();
  render();

  if (isSyncEnabled() && remoteAction) {
    await queueRemoteAction(remoteAction, remoteParams);
  }
}

function saveLocalState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function queueRemoteAction(action, params) {
  syncQueue = syncQueue
    .then(() => syncRemoteAction(action, params))
    .catch((error) => {
      setSyncStatus(`Saved locally, but Google Sheet sync failed: ${error.message}`, "bad");
    });

  return syncQueue;
}

async function syncRemoteAction(action, params) {
  setSyncStatus("Saving to Google Sheet...", "neutral");
  const result = await syncRequest({ action, ...params });
  applyRemoteState(result.state);
  setSyncStatus(`Synced with Google Sheet at ${timeLabel.format(new Date())}.`, "good");
}

async function refreshFromRemote(options = {}) {
  if (!isSyncEnabled()) {
    setSyncStatus("Local-only mode. Save sync settings before refreshing.", "bad");
    return;
  }

  const localSnapshot = cloneState(state);
  setSyncStatus("Loading from Google Sheet...", "neutral");

  try {
    const result = await syncRequest({ action: "read" });
    const remoteState = normalizeState(result.state);

    if (
      options.offerUploadWhenEmpty &&
      remoteState.children.length === 0 &&
      localSnapshot.children.length > 0
    ) {
      const shouldUpload = window.confirm(
        "The Google Sheet is empty. Upload this device's current children and spending as the shared starting point?"
      );

      if (shouldUpload) {
        await replaceRemoteState(localSnapshot);
        return;
      }
    }

    applyRemoteState(remoteState);
    setSyncStatus(`Loaded from Google Sheet at ${timeLabel.format(new Date())}.`, "good");
  } catch (error) {
    setSyncStatus(`Could not load from Google Sheet: ${error.message}`, "bad");
  }
}

async function replaceRemoteState(nextState) {
  if (!isSyncEnabled()) return;

  setSyncStatus("Uploading this device's data to Google Sheet...", "neutral");

  try {
    const result = await syncRequest({
      action: "replaceState",
      payload: encodePayload(normalizeState(nextState))
    });
    applyRemoteState(result.state);
    setSyncStatus(`Uploaded and synced at ${timeLabel.format(new Date())}.`, "good");
  } catch (error) {
    setSyncStatus(`Upload failed: ${error.message}`, "bad");
  }
}

function syncRequest(params) {
  return new Promise((resolve, reject) => {
    let requestUrl;
    try {
      requestUrl = new URL(syncConfig.url);
    } catch {
      reject(new Error("The Apps Script URL is invalid."));
      return;
    }

    const callbackName = `__farmersMarketSync${Date.now()}${Math.random()
      .toString(36)
      .slice(2)}`;

    const cleanup = () => {
      window.clearTimeout(timeoutId);
      delete window[callbackName];
      script.remove();
    };

    const fail = (message) => {
      cleanup();
      reject(new Error(message));
    };

    requestUrl.searchParams.set("callbackName", callbackName);
    requestUrl.searchParams.set("secret", syncConfig.secret);

    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        requestUrl.searchParams.set(key, String(value));
      }
    });

    const script = document.createElement("script");
    const timeoutId = window.setTimeout(() => {
      fail("The request timed out.");
    }, 15000);

    window[callbackName] = (payload) => {
      cleanup();
      if (!payload || payload.ok !== true) {
        reject(new Error((payload && payload.error) || "Google Sheet returned an error."));
        return;
      }
      resolve(payload);
    };

    script.onerror = () => {
      fail("Could not reach the Apps Script web app.");
    };

    script.src = requestUrl.toString();
    document.head.append(script);
  });
}

function applyRemoteState(remoteState) {
  state = normalizeState(remoteState);
  saveLocalState();
  render();
}

function render() {
  dom.defaultBudget.value = state.defaultBudget;
  dom.periodStart.value = state.periodStart;
  dom.periodEnd.value = state.periodEnd;
  dom.storageModeLabel.textContent = isSyncEnabled() ? "Google Sheet sync" : "Local to this browser";

  renderTimeline();
  renderSummary();
  renderChildren();
  renderSyncControls();
}

function renderSyncControls() {
  dom.syncUrl.value = syncConfig.url;
  dom.syncSecret.value = syncConfig.secret;
  dom.refreshSync.disabled = !isSyncEnabled();
  dom.uploadLocal.disabled = !isSyncEnabled();
  dom.disableSync.disabled = !isSyncEnabled();
}

function renderTimeline() {
  const days = getMarketWednesdays(state.periodStart, state.periodEnd);
  const start = parseLocalDate(state.periodStart);
  const end = parseLocalDate(state.periodEnd);

  dom.periodLabel.textContent =
    start && end ? `${fullDateLabel.format(start)} to ${fullDateLabel.format(end)}` : "Market stretch";
  dom.marketDayCount.textContent = String(days.length);
  dom.marketTimeline.replaceChildren(
    ...days.map((date) => {
      const element = document.createElement("div");
      element.className = "market-day";
      if (isSameLocalDay(date, new Date())) element.classList.add("is-today");

      const status = document.createElement("span");
      status.textContent = isPastMarketDay(date) ? "Market day" : "Upcoming";

      const label = document.createElement("strong");
      label.textContent = dateLabel.format(date);

      const fullLabel = document.createElement("span");
      fullLabel.textContent = fullDateLabel.format(date);

      element.append(status, label, fullLabel);
      return element;
    })
  );
}

function renderSummary() {
  const totals = state.children.reduce(
    (acc, child) => {
      acc.budget += child.budget;
      acc.spent += getSpent(child);
      return acc;
    },
    { budget: 0, spent: 0 }
  );

  dom.householdRemaining.textContent = money.format(totals.budget - totals.spent);
  dom.householdSpent.textContent = money.format(totals.spent);
}

function renderChildren() {
  dom.childrenGrid.replaceChildren();
  dom.emptyState.classList.toggle("is-visible", state.children.length === 0);

  for (const child of state.children) {
    const card = dom.childTemplate.content.firstElementChild.cloneNode(true);
    const spent = getSpent(child);
    const remaining = roundMoney(child.budget - spent);
    const remainingRatio = child.budget > 0 ? Math.max(0, remaining / child.budget) : 0;

    card.querySelector(".child-name").textContent = child.name;
    card.querySelector(".child-meta").textContent = `${money.format(child.budget)} for the market stretch`;
    card.querySelector(".remaining").textContent = money.format(remaining);
    card.querySelector(".spent").textContent = money.format(spent);
    card.querySelector(".meter-fill").style.transform = `scaleX(${remainingRatio})`;
    card.classList.toggle("is-over", remaining < 0);

    card.querySelector(".remove-child").addEventListener("click", async () => {
      const confirmed = window.confirm(`Remove ${child.name} and their history?`);
      if (!confirmed) return;
      state.children = state.children.filter((item) => item.id !== child.id);
      await persistAndRender("removeChild", { childId: child.id });
    });

    const spendForm = card.querySelector(".spend-form");
    spendForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const amountInput = spendForm.querySelector(".spend-amount");
      const noteInput = spendForm.querySelector(".spend-note");
      const didAdd = await addTransaction(child.id, amountInput.value, noteInput.value);
      if (didAdd) {
        amountInput.value = "";
        noteInput.value = "";
      }
    });

    card.querySelectorAll(".quick-row button").forEach((button) => {
      button.addEventListener("click", async () => {
        await addTransaction(child.id, button.dataset.amount, "Quick subtract");
      });
    });

    renderHistory(card.querySelector(".history-list"), child);
    dom.childrenGrid.append(card);
  }
}

function renderHistory(list, child) {
  if (!child.transactions.length) {
    const empty = document.createElement("li");
    empty.className = "history-item";
    empty.textContent = "No spending yet.";
    list.append(empty);
    return;
  }

  const entries = [...child.transactions].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  for (const transaction of entries) {
    const item = document.createElement("li");
    item.className = "history-item";

    const note = document.createElement("div");
    note.className = "history-note";

    const title = document.createElement("strong");
    title.textContent = transaction.note || "Farmers market";

    const timestamp = document.createElement("span");
    timestamp.textContent = fullDateLabel.format(new Date(transaction.createdAt));

    const amount = document.createElement("span");
    amount.className = "history-amount";
    amount.textContent = `-${money.format(transaction.amount)}`;

    const remove = document.createElement("button");
    remove.className = "delete-entry";
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", "Delete spending entry");
    remove.title = "Delete spending entry";
    remove.addEventListener("click", async () => {
      child.transactions = child.transactions.filter((itemToKeep) => itemToKeep.id !== transaction.id);
      await persistAndRender("deleteTransaction", {
        childId: child.id,
        transactionId: transaction.id
      });
    });

    note.append(title, timestamp);
    item.append(note, amount, remove);
    list.append(item);
  }
}

async function addTransaction(childId, amountValue, noteValue) {
  const amount = Number.parseFloat(amountValue);
  if (!Number.isFinite(amount) || amount <= 0) return false;

  const child = state.children.find((item) => item.id === childId);
  if (!child) return false;

  const transaction = {
    id: createId(),
    amount: roundMoney(amount),
    note: noteValue.trim(),
    createdAt: new Date().toISOString()
  };

  child.transactions.push(transaction);

  await persistAndRender("addTransaction", {
    childId,
    transactionId: transaction.id,
    amount: transaction.amount,
    note: transaction.note,
    createdAt: transaction.createdAt
  });
  return true;
}

function normalizeState(value) {
  const input = value && typeof value === "object" ? value : {};
  const defaultBudget = Number.isFinite(Number(input.defaultBudget))
    ? roundMoney(Number(input.defaultBudget))
    : DEFAULT_STATE.defaultBudget;

  return {
    ...cloneState(DEFAULT_STATE),
    ...input,
    defaultBudget,
    periodStart: isDateString(input.periodStart) ? input.periodStart : DEFAULT_STATE.periodStart,
    periodEnd: isDateString(input.periodEnd) ? input.periodEnd : DEFAULT_STATE.periodEnd,
    children: Array.isArray(input.children)
      ? input.children.map((child) => ({
          id: child.id || createId(),
          name: String(child.name || "Kid"),
          budget: Number.isFinite(Number(child.budget)) ? roundMoney(Number(child.budget)) : defaultBudget,
          budgetWasCustomized: Boolean(child.budgetWasCustomized),
          transactions: Array.isArray(child.transactions)
            ? child.transactions.map((transaction) => ({
                id: transaction.id || createId(),
                amount: roundMoney(Number(transaction.amount || 0)),
                note: String(transaction.note || ""),
                createdAt: transaction.createdAt || new Date().toISOString()
              }))
            : []
        }))
      : []
  };
}

function getSpent(child) {
  return roundMoney(
    child.transactions.reduce((sum, transaction) => sum + Number(transaction.amount || 0), 0)
  );
}

function getMarketWednesdays(startValue, endValue) {
  const start = parseLocalDate(startValue);
  const end = parseLocalDate(endValue);
  if (!start || !end || start > end) return [];

  const dates = [];
  const cursor = new Date(start);

  while (cursor.getDay() !== 3) {
    cursor.setDate(cursor.getDate() + 1);
  }

  while (cursor <= end) {
    dates.push(new Date(cursor));
    cursor.setDate(cursor.getDate() + 7);
  }

  return dates;
}

function parseLocalDate(value) {
  if (!value) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day);
}

function isDateString(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
}

function isSameLocalDay(left, right) {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function isPastMarketDay(date) {
  const today = new Date();
  return date <= new Date(today.getFullYear(), today.getMonth(), today.getDate());
}

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function cloneState(value) {
  return JSON.parse(JSON.stringify(value));
}

function encodePayload(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function createId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }

  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function isSyncEnabled() {
  return Boolean(syncConfig.url && syncConfig.secret);
}

function setSyncStatus(message, tone) {
  dom.syncStatus.textContent = message;
  dom.syncStatus.classList.toggle("is-good", tone === "good");
  dom.syncStatus.classList.toggle("is-bad", tone === "bad");
}

render();
renderSyncControls();
setSyncStatus(
  isSyncEnabled()
    ? "Google Sheet sync configured. Click Refresh to load the latest shared data."
    : "Local-only mode. Data is saved in this browser.",
  "neutral"
);

if (isSyncEnabled()) {
  refreshFromRemote();
}
