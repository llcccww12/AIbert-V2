---
id: updates-and-about
title: App updates, version and logs
summary: How app updates download and apply (relaunch banner, idle install, Beta channel); where to find the app and agent versions, agent updates, debug logs, log upload, and the logs folder.
tab: about
---
AIbert checks for updates automatically and downloads them in the background. When an update is ready, a banner appears in the sidebar (**Updated to <version> · Relaunch to apply**) with a **Relaunch** button and **See What's New**.

In an enterprise workspace, your administrator can announce a version available for your device. The flame on your account card lights up, and a dialog shows the version and offers **Check for Updates**. Choose **Later** to close the dialog. The flame stays lit so you can reopen it.

**Applying an update:**

- Click **Relaunch** to install. If a task or other background work is still running, AIbert warns you first (**A task is still running**) and offers **Restart App Anyway** or **Cancel**.
- Click **Later** to hide the banner. The flame button on your account card at the bottom-left of the sidebar then shows **Update ready — click to review** and brings the banner back. Otherwise, the update is applied the next time you start AIbert.
- When no update is pending, the same flame button opens **View release notes**.
- You can also ask an AIbert agent to update AIbert or to turn idle installation on or off; AIbert always shows a confirmation card first.

**Settings > About:**

- **App version** — shown here in the China edition. In every edition, the app version also appears under your name on the account card at the bottom-left of the sidebar.
- **Install updates while idle** (off by default) — after an update finishes downloading, AIbert restarts to install it once the computer has been idle for 10 minutes and no tasks are running. On Linux this row only explains how updates work there: system `.deb` installs ask for your system password; other installs use their package manager.
- **Usage statistics** — turn launch and usage reporting on or off (on by default once you accept the Privacy Policy).
- **Claude Code version** / **Codex version** / **Pi version** — the agent runtimes AIbert manages. They update separately from the app: open the row's menu to **Check for updates** or update (AIbert restarts to apply it). For Pi you can also **Update from Pi GitHub** or **Restore AIbert release**.
- **Debug logs** — turn on more verbose logging while reproducing a problem. Leave it off for normal use.
- **Logs directory** → **Open** — opens the logs folder in your file manager.
- **Upload logs automatically on crash** (off by default) and **Upload logs** → **Upload** — sends recent run records to AIbert and gives you an upload code to quote when you report a problem.
- **Terms of Service**, **Privacy Policy**, and **Connect with AIbert** community links.

**Related settings:**

- **Beta channel** — **Settings > General > Experimental**. Gets upcoming updates early; takes effect after a restart. Shown on Linux x64; hidden on other Linux architectures.
- **Storage** — its own Settings tab (**Settings > Storage**): media and cache usage and cleanup, database cleanup, the Chat workspace folder, and **Worktree cleanup**.

**Notes:**

- A downloaded update never restarts AIbert unexpectedly unless you turn on **Install updates while idle**.
- The Claude Code / Codex / Pi versions shown here are what AIbert's managed agents run. They are independent of any Claude Code, Codex, or Pi CLI installed on your system.
