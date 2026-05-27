# Farmers Market Fund

A small static app for tracking each kid's farmers market budget. It works locally with browser localStorage and can optionally sync through a Google Sheet + Apps Script backend.

## Use locally

Open `index.html` directly in a browser, or serve the folder:

```sh
python3 -m http.server 4173
```

Then visit `http://127.0.0.1:4173/`.

## GitHub Pages without sync

This can be published as-is with GitHub Pages because it has no build step or dependencies.

Data is stored in each browser's localStorage. That means the same GitHub Pages URL will not automatically sync balances between phones, computers, or different people.

## Google Sheet sync

1. Create a new Google Sheet.
2. Open `Extensions > Apps Script`.
3. Paste the contents of `apps-script/Code.gs` into the Apps Script editor.
4. Change `SHARED_SECRET` at the top of the file to a random family passcode.
5. Click `Deploy > New deployment`.
6. Select `Web app`.
7. Set `Execute as` to `Me`.
8. Set access to `Anyone`.
9. Deploy, authorize it, and copy the `/exec` web app URL.
10. Open this app, paste the Apps Script URL and shared secret into the sync section, then click `Save Sync`.

Repeat step 10 on each device. The URL and secret are stored only in that browser's localStorage, not in this repo.

Use `Upload This Device` once if you already entered children/spending locally and want that local state to become the shared Google Sheet state.
