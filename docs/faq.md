# AIbert FAQ

[简体中文](faq.zh-CN.md)

Answers to common questions, including how AIbert compares with other tools. The
comparison was last checked **2026-11-29** against each product's public README and
official docs (sources at the end). These products change quickly. If something here
is out of date, please open an issue or pull request.

## What is AIbert?

A free, open-source (Apache-2.0) AI agent for your computers and phone. Start a
task on your computer and keep going from your phone, with built-in remote desktop
when you need the whole screen. Switch from Claude Code to Codex or Pi halfway through
a task, on your existing subscriptions, your own API keys, local models or AIbert's
model service. She also leads parallel agent teams, follows pull requests, operates
your computer and browser, takes work from chat apps, runs automations and keeps
memory. See
[At a glance](../README.md#at-a-glance).

## How is AIbert different from Codex or Claude Code?

Codex and Claude Code are agent harnesses. AIbert is the AI agent that runs them, so
choosing AIbert doesn't mean giving them up. Sign in with the plan you already have and
keep their native agent loop. Around them you get parallel teams, PR follow-up, phone
access, chat channels, automations, and memory and Skills shared across every harness.
Use both in the same project, or switch harness mid-task: the new one gets a handoff.

## How is AIbert different from T3 Code?

Both are open-source apps that drive coding agents from desktop and phone, with
worktrees and PR follow-up. AIbert also:

- works without an existing subscription, through AIbert's model service or local models;
- does work beyond code: desktop apps, your own Chrome, Office documents, images and video;
- takes tasks from WeChat, Feishu, DingTalk, WeCom, Slack, Telegram or Discord;
- gives you full remote desktop of your computer on your phone.

## How is AIbert different from Orca?

Both support parallel agents under a coordinating lead, separate worktrees, and PR
follow-up. AIbert adds:

- full remote desktop from your phone;
- using a model provider set up on another of your computers;
- Chinese work chat (WeChat, Feishu, DingTalk, WeCom) alongside Slack, Telegram and Discord;
- a built-in model service;
- a China edition.

> Name clash: AIbert's own multi-agent component is code-named **Orca** in this
> repository (for example `docs/dev-rules/orca-team-architecture.md` and the
> `aibert_orca` tools). It is part of AIbert and unrelated to Stably's Orca.

## Can several agents code in parallel and follow up on pull requests?

Yes. A lead agent plans the work, splits it among parallel Workers, and sends the
result to an independent reviewer. Local Workers use the lead task's working directory
by default. To keep their changes separate, ask AIbert to give each local Worker a
Git worktree, or select **Create a worktree for this Worker** when adding one in the
desktop app.

Each role can use a different harness and model. Workers can also run on your other
computers or SSH hosts. Once a pull request is open, AIbert can follow it in the
background on GitHub or GitLab. She fixes failing checks, addresses review comments
and resolves merge conflicts.

## Can I hand AIbert work from chat apps?

Yes: WeChat, Feishu/Lark, DingTalk, WeCom, Slack, Telegram and Discord. The task runs on
your computer and the result comes back to the same conversation.

## Do I need a subscription?

Your organization determines what is available. Depending on the deployment, you can use
Claude or ChatGPT/Codex subscriptions, your own API keys, local models, or the model
service provided by your organization. Provider limits and billing apply.

## Does AIbert use the Claude Code and Codex I already installed?

AIbert runs its own bundled copies of Claude Code, Codex and Pi, so it doesn't depend
on the versions on your PATH. It still picks up your setup:

- **Claude Code** reads your `~/.claude` settings, `CLAUDE.md`, hooks, commands and MCP
  servers, and keeps using your existing Claude subscription login.
- **Codex** brings in your skills, global `AGENTS.md` and plugins from `~/.codex`, and
  you can sign in with your local Codex account.
- **Relays and custom base URLs** set through environment variables (for example by
  cc-switch) aren't picked up automatically. Import them from **Settings → Providers**, under
  **Detected on this computer** in the add-provider wizard (cc-switch, Claude Code,
  Codex, OpenCode and more), or add a custom endpoint.
- **Existing sessions** from Claude Code and Codex can be imported from **Settings →
  Session Import** and continued in AIbert.

## Why can't my phone see my computer?

If your organization provides a mobile client, sign in to the same deployment with the
same account on both devices. Allow device control on the computer. Remote desktop also
requires its own setting and Screen Recording and Accessibility permissions on macOS.

## Is AIbert only for developers?

No. The agent that writes code also researches, edits documents, operates apps and
runs routines. Companions can take on roles such as reviewer, researcher or project
partner.

## Side-by-side comparison

"Not documented" means we didn't find it in that product's public docs. It doesn't
prove the feature is missing.

| | AIbert | T3 Code | Orca (Stably) | Codex (OpenAI) |
| --- | --- | --- | --- | --- |
| **Open source** | Desktop and mobile clients, Apache-2.0 | MIT | MIT | CLI is Apache-2.0; the desktop app ships inside the ChatGPT app |
| **Agent harnesses** | Claude Code, Codex and Pi installed for you, plus ACP plugin engines; switch engines mid-task with a handoff | Claude Code, Codex, Cursor, OpenCode, Pi and others; ACP agents | 30+ CLI agents | Codex |
| **Models without your own subscription** | When enabled: organization model service or local models (AIbert can set up Ollama or llama.cpp; LM Studio works too) | Uses the accounts of the agents you install | Bring your own | ChatGPT plan or API key; CLI can use local models |
| **Use a model provider from another of your computers** | Yes | Not documented | Not documented | Not documented |
| **Parallel agents in Git worktrees** | Yes. A lead with Workers and optional separate worktrees for local Workers; mixed engines; reviewer and tester roles; Workers on other computers or SSH hosts | Yes. Per-thread worktrees; `delegate_task` subagents | Yes. A coordinator with workers in their own workspaces | Yes. Parallel threads, worktrees, subagents |
| **PR follow-up** (CI, review comments, conflicts) | Yes, GitHub and GitLab | Yes ("watch PR") | Yes | `@codex` review and fix on GitHub; CI autofix action |
| **Phone** | iOS and Android: continue tasks, browse files, start goals, **full remote desktop** of your computer | iOS and Android: threads and approvals | Companion app: notifications and replies | In the ChatGPT mobile app (preview): threads, approvals, diffs |
| **Computer use** | Desktop apps, built-in browser or your own Chrome, Android devices | Built-in browser, simulators | Desktop apps and browsers | macOS and Windows |
| **Chat channels** | WeChat, Feishu/Lark, DingTalk, WeCom, Slack, Telegram, Discord | Not documented | Slack, Linear, GitHub | Slack, Linear, GitHub |
| **Automations** | Cron, interval and webhook schedules; long-running goals | Schedules and webhooks (Labs) | Schedules and triggers | Scheduled tasks |
| **Memory and companions** | Persistent memory; companions with their own role, skills and routines | Not documented | Bot memory files | Memories |
| **Price** | Depends on the deployment and model providers | Free | Free | Included in ChatGPT plans |

## What else AIbert does

- **Documents and media:** create Word, PowerPoint and Excel files, generate images
  and video, and use voice input and real-time voice conversation.
- **Answers:** charts, tables and interactive controls rendered in the conversation,
  on desktop and mobile.
- **Extensions:** Enterprise and personal skills, sandboxed `.aibert` plugins, custom MCP servers
  and an MCP Apps host.
- **Coming from other tools:** import companions from Hermes and OpenClaw.

## Which should I pick?

- **Pick AIbert** for coding and everyday work on desktop, with chat or mobile
  access where your organization has enabled it.
- **Codex or Claude Code on its own** is enough if all you want is a single terminal
  agent. Inside AIbert you keep the same agent and gain the rest.
- **T3 Code or Orca** may suit you if you need a CLI agent that AIbert doesn't run
  yet. Both support a longer list of third-party coding agents.

## Sources

- T3 Code: <https://github.com/pingdotgg/t3code>, <https://t3.codes>,
  [source control](https://github.com/pingdotgg/t3code/blob/main/docs/user/source-control.md),
  [subagents](https://github.com/pingdotgg/t3code/blob/main/docs/user/subagents.md),
  [workflows](https://github.com/pingdotgg/t3code/blob/main/docs/user/workflows.md)
- Orca: <https://github.com/stablyai/orca>,
  [App Store](https://apps.apple.com/us/app/orca-ide/id6766130217)
- Codex: <https://github.com/openai/codex>, <https://learn.chatgpt.com/docs/features>,
  <https://learn.chatgpt.com/docs/pricing>,
  [mobile](https://openai.com/index/work-with-codex-from-anywhere/),
  [GitHub integration](https://developers.openai.com/codex/integrations/github)
- AIbert: this repository; see the [README](../README.md) and
  [team architecture](dev-rules/orca-team-architecture.md).
