# TaskFlow Daily

An offline-first daily task management tool for your laptop with **Create Task**, **Under Process**, and **Finish** tabs, persistent **date-wise task storage**, **offline app download/install**, and a built-in **Update** center.

## Features
- **3-Stage Daily Workflow**:
  - **Create Task**: Add tasks with title, priority (`High`, `Medium`, `Low`), tag, and notes.
  - **Under Process**: Track active tasks with start time and elapsed duration.
  - **Finish**: Review completed tasks with completion time and CSV export.
- **Date-Wise Storage**:
  - Navigate day-by-day (`< Prev`, Date Picker, `Today`, `Next >`).
  - View **All Dates** history summary or search tasks across every stored date.
  - **Carry Forward** unfinished tasks from previous dates to Today with one click.
  - Stored locally on your laptop in IndexedDB (+ `localStorage` mirror) and exportable as `.json` or `.csv`.
- **Run 100% Offline**:
  - **Option 1 (Recommended): Install Offline Desktop App (PWA)** in Microsoft Edge or Google Chrome from your hosted Vercel URL (or local server). Once installed, it opens in its own desktop window even with no internet connection.
  - **Option 2: Download Portable Offline File (`TaskFlow-Offline.html`)** from the **Offline App** modal. Its **Update** URL automatically points to the Vercel/host URL you downloaded it from.
- **Built-in Feature Updates (`Update` button)**:
  - Whenever new features are committed to GitHub and deployed on Vercel, click **Update** → **Check for Updates** → **Update Features Now** inside your offline laptop app.
  - All your saved date-wise tasks stay safely intact.

## Deploy to Vercel via GitHub

1. Push this repository to GitHub.
2. Go to [Vercel](https://vercel.com/new) and import your GitHub repository.
3. Keep the detected defaults (`vercel.json` automatically sets `Build Command: npm run build` and `Output Directory: dist`).
4. Click **Deploy**. Your live app URL (e.g. `https://taskflow-daily.vercel.app`) is ready to install offline and receive future updates!

## Local Development (Optional)

Run `npm start` (or double-click `Start-Host.bat`) to preview locally at `http://localhost:4173`.
