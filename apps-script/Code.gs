const SHARED_SECRET = "change-this-to-a-random-family-secret";

const DEFAULT_STATE = {
  defaultBudget: 50,
  periodStart: "2026-05-27",
  periodEnd: "2026-06-30",
  children: []
};

function doGet(e) {
  const params = e && e.parameter ? e.parameter : {};
  const result = handleRequest_(params);
  return output_(params, result);
}

function handleRequest_(params) {
  try {
    requireSecret_(params.secret || "");

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);

    try {
      const action = String(params.action || "read");
      let state = readState_();

      if (action === "updateSettings") {
        const budget = Number(params.defaultBudget);
        state.defaultBudget = Number.isFinite(budget) && budget >= 0 ? roundMoney_(budget) : state.defaultBudget;
        state.periodStart = validDate_(params.periodStart) ? params.periodStart : state.periodStart;
        state.periodEnd = validDate_(params.periodEnd) ? params.periodEnd : state.periodEnd;
        state.children = state.children.map((child) => {
          if (!child.budgetWasCustomized) child.budget = state.defaultBudget;
          return child;
        });
        writeState_(state);
      }

      if (action === "addChild") {
        const name = String(params.name || "").trim();
        if (!name) throw new Error("Child name is required.");
        state.children.push({
          id: String(params.childId || createId_()),
          name,
          budget: state.defaultBudget,
          budgetWasCustomized: false,
          transactions: []
        });
        writeState_(state);
      }

      if (action === "removeChild") {
        const childId = String(params.childId || "");
        state.children = state.children.filter((child) => child.id !== childId);
        writeState_(state);
      }

      if (action === "addTransaction") {
        const child = findChild_(state, params.childId);
        const amount = Number(params.amount);
        if (!Number.isFinite(amount) || amount <= 0) throw new Error("Amount must be greater than zero.");
        child.transactions.push({
          id: String(params.transactionId || createId_()),
          amount: roundMoney_(amount),
          note: String(params.note || "").trim(),
          createdAt: params.createdAt ? String(params.createdAt) : new Date().toISOString()
        });
        writeState_(state);
      }

      if (action === "deleteTransaction") {
        const child = findChild_(state, params.childId);
        const transactionId = String(params.transactionId || "");
        child.transactions = child.transactions.filter((transaction) => transaction.id !== transactionId);
        writeState_(state);
      }

      if (action === "resetAll") {
        state.children = [];
        writeState_(state);
      }

      if (action === "replaceState") {
        state = normalizeState_(decodePayload_(params.payload || ""));
        writeState_(state);
      }

      if (![
        "read",
        "updateSettings",
        "addChild",
        "removeChild",
        "addTransaction",
        "deleteTransaction",
        "resetAll",
        "replaceState"
      ].includes(action)) {
        throw new Error("Unknown action: " + action);
      }

      return {
        ok: true,
        state,
        syncedAt: new Date().toISOString()
      };
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    return {
      ok: false,
      error: error && error.message ? error.message : String(error)
    };
  }
}

function output_(params, result) {
  const callbackName = String(params.callbackName || params.prefix || "");
  const json = JSON.stringify(result);

  if (callbackName) {
    if (!/^[A-Za-z_$][0-9A-Za-z_$]*(\.[A-Za-z_$][0-9A-Za-z_$]*)*$/.test(callbackName)) {
      return ContentService.createTextOutput("throw new Error('Invalid callbackName')")
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }

    return ContentService.createTextOutput(callbackName + "(" + json + ");")
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }

  return ContentService.createTextOutput(json)
    .setMimeType(ContentService.MimeType.JSON);
}

function requireSecret_(secret) {
  if (!SHARED_SECRET || SHARED_SECRET === "change-this-to-a-random-family-secret") {
    throw new Error("Set SHARED_SECRET in Apps Script before deploying.");
  }

  if (secret !== SHARED_SECRET) {
    throw new Error("Shared secret is incorrect.");
  }
}

function readState_() {
  const sheet = getStateSheet_();
  const raw = String(sheet.getRange("A1").getValue() || "").trim();
  if (!raw) {
    const initialState = normalizeState_(DEFAULT_STATE);
    writeState_(initialState);
    return initialState;
  }

  return normalizeState_(JSON.parse(raw));
}

function writeState_(state) {
  const sheet = getStateSheet_();
  sheet.getRange("A1").setValue(JSON.stringify(normalizeState_(state)));
  sheet.getRange("A2").setValue(new Date().toISOString());
}

function getStateSheet_() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error("Open this script from a Google Sheet: Extensions > Apps Script.");

  let sheet = spreadsheet.getSheetByName("State");
  if (!sheet) {
    sheet = spreadsheet.insertSheet("State");
    sheet.getRange("A1").setNote("Farmers Market Fund JSON state. Edit through the web app when possible.");
    sheet.getRange("A2").setNote("Last updated timestamp.");
  }

  return sheet;
}

function normalizeState_(value) {
  const input = value && typeof value === "object" ? value : {};
  const budget = Number(input.defaultBudget);
  const state = {
    defaultBudget: Number.isFinite(budget) && budget >= 0 ? roundMoney_(budget) : DEFAULT_STATE.defaultBudget,
    periodStart: validDate_(input.periodStart) ? input.periodStart : DEFAULT_STATE.periodStart,
    periodEnd: validDate_(input.periodEnd) ? input.periodEnd : DEFAULT_STATE.periodEnd,
    children: []
  };

  if (Array.isArray(input.children)) {
    state.children = input.children.map((child) => {
      const childBudget = Number(child.budget);
      return {
        id: String(child.id || createId_()),
        name: String(child.name || "Kid"),
        budget: Number.isFinite(childBudget) && childBudget >= 0 ? roundMoney_(childBudget) : state.defaultBudget,
        budgetWasCustomized: Boolean(child.budgetWasCustomized),
        transactions: Array.isArray(child.transactions)
          ? child.transactions.map((transaction) => ({
              id: String(transaction.id || createId_()),
              amount: roundMoney_(Number(transaction.amount || 0)),
              note: String(transaction.note || ""),
              createdAt: transaction.createdAt ? String(transaction.createdAt) : new Date().toISOString()
            }))
          : []
      };
    });
  }

  return state;
}

function findChild_(state, childId) {
  const id = String(childId || "");
  const child = state.children.find((candidate) => candidate.id === id);
  if (!child) throw new Error("Child was not found.");
  return child;
}

function decodePayload_(payload) {
  if (!payload) throw new Error("Missing payload.");
  return JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(payload)).getDataAsString());
}

function validDate_(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
}

function roundMoney_(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function createId_() {
  return Utilities.getUuid();
}
