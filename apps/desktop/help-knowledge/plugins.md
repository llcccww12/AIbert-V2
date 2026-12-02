---
id: plugins
title: Plugins (extending what the agents can do)
summary: Where the Plugins page is, installing (marketplace, .aibert file, custom marketplaces), enabling / disabling globally or per project, updates, uninstalling, account / key setup, $commands, panels, and the permission model.
tab: ghosts
---
Plugins extend what the agents can do — they add tools the agent can call, panels that live as tabs in the right sidebar, full-page app views, integrations with outside services, task execution engines (ACP), and routing models for the model picker. Each plugin is a self-contained `.aibert` package that runs in its own isolated sandbox.

**The Plugins page:**

- Open it from **Plugins** in the left sidebar, or from **Settings > Plugins**. **Plugins** and **Skills** are the two tabs at the top of the same page (see the Skills topic for skills).
- **Installed** lists your plugins. **Plugin Marketplace** shows your company's published plugins under **Enterprise**. Plugins you create, import, or install from a custom marketplace are marked **Personal** and stay with your account on the selected computer.
- Use **Search plugins** to find one. Each card has a quick action — **Use** opens its panel, **Chat** starts a new task with the plugin, **Manage** (or clicking the card) opens its detail page.
- The detail page is where you enable / disable it, connect an account or enter an API key, see what it contains and its version, view **Your calls** (usage), and uninstall it.

**Available plugins** depend on what your organization and the connected marketplaces publish.

**Installing:**

- Click **Install** on a Recommended plugin, or open **Add plugin** and choose **Install from file…** to pick a `.aibert` file. You can also drag a `.aibert` file anywhere onto the AIbert window, or double-click it in your file manager.
- **Add plugin > Add Plugin Marketplace…** adds a custom marketplace from a GitHub repository, Git URL, or local folder; its plugins then show under **Custom**.
- Before anything is installed, a **confirmation dialog** lists everything the plugin will be able to do (network addresses, credentials, background tasks, skills, bundled code, panels…). Nothing is installed until you confirm; after that the plugin is enabled right away.
- When you ask an agent to install a plugin, the same confirmation appears as a card in that task — whatever the task's permission mode, including Full Access. This also works from your phone when you control this computer remotely. If you deny it, nothing is installed.
- Plugins installed for you by default (for example, ones your organization rolls out) are installed and updated without a confirmation.

**Updates:**

- Updates from the marketplace are applied automatically when the plugin is idle — **as long as the new version doesn't need more permissions**. If it does, the old version keeps working and the card shows "New permissions need confirmation"; click Update to review and confirm the added permissions.
- When updates are waiting, the page shows "N plugin updates available" with **Update all** (or **Ignore this round**). Failed updates retry later; you can retry right away from there.

**Enabling, disabling, and uninstalling:**

- **Enable / disable** with the switch on the plugin's detail page. Disabling puts its tools and panel to sleep but keeps the plugin installed (its card shows **Disabled**).
- **Off for one project only** — use the scope picker at the top of the Plugins page to choose a project (**Project Scope**), then turn the plugin off there. In that project's tasks it behaves as if it isn't installed (its tools and `$command` are unavailable); everywhere else it stays on. Its card shows **Off in this project**. A plugin disabled across all projects must be enabled in **All projects** first.
- **Uninstall** from the detail page (**Uninstall plugin**). Its panel and capabilities are removed; its layout spot is restored if you install it again.
- Enabling or disabling takes effect on the agent's **next** query, not in the current turn.

**Panels and app views:**

- A plugin's panel appears as a tab in the right sidebar and stays across tasks. If you close it, reopen it with **Open in the sidebar** on the plugin's detail page, or from the right sidebar's **+** menu.
- Plugins with a full-page view appear in the left sidebar (under **More** by default; use **Customize** to move one to the top). Right-click one to **Open as page**, **Open in the sidebar**, or **Open in a separate window**.

**Configuring a plugin's account / API key:**

- Do it on the plugin's **detail page**. Plugins that use a key or token (optional search keys for Web Search, GitHub / GitLab / Notion tokens, mail app passwords) have a field there; the value is stored encrypted on this computer and can't be read back.
- Plugins that use account authorization (for example the Google plugins) show a button to connect your account instead.
- If you try to use a plugin that isn't set up yet, AIbert asks you to open its settings first.

**Using a plugin with `$command`:**

- Type its command at the **start** of a message — e.g. `$my-plugin a poster for…`. Only enabled plugins that declare that command match; a matched command turns into a pill with the plugin's icon.
- You can also pick a plugin from the composer's **+** menu, which puts its command at the start for you.
- You don't have to use `$command`: the agents can also pick an enabled plugin's tools on their own when a task calls for it.

**Creating your own plugin:**

- Choose **Add plugin > Create with AIbert**. AIbert opens a new-task draft that uses the built-in plugin creator Skill (`/plugin-creator`); describe what you want and send it with your chosen agent and model.
- The Skill can create, edit, debug, and package a plugin into a `.aibert` file. Import it yourself to use it as a personal plugin.
- To distribute a plugin to the company, an administrator uploads the package in **Admin Console > Resource Management > Plugin Marketplace**, reviews the permissions, then publishes it. Company members can install the published version.

**The permission / sandbox model (why plugins are safe):**

- A plugin's sandbox has **no direct file, network, or system access**. AIbert carries out every operation on its behalf.
- Background behavior is limited to what the plugin declared and you approved at install. Whether a plugin tool call in a task runs follows that task's normal permission mode.
- Network access on its own is limited to the addresses the plugin declares. Credentials never enter the sandbox — AIbert adds them only to requests going to the declared address.
- So a plugin **can't see your files** on its own. A file reaches a plugin only when you or the agent explicitly hand one over (for example an image attachment, or a folder you approve).

**Notes:**

- You can manage the plugins installed on your other computers from the same page by switching the computer at the top (the target computer must be online and on a recent AIbert version).
