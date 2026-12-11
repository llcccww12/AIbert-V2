import assert from 'node:assert/strict';

const data = 'window.__uiPage.ctx';
const now = Date.now();
const defaultCompanionImport = "import { DEFAULT_COMPANION_ID } from '@aibert/maker-shared/bot-template-preset';";

/** 伙伴近况浮层（docs/product-rules/bot-runtime.md 6.3.4）。 */
export default {
  name: 'teammate-glance',
  entry: './glance-fixture.tsx',
  viewport: { width: 1040, height: 760 },
  real: 'BotSessionContentHeader, BotGlancePopover (computers, tasks, outputs), Radix popover/menu, theme and translations',
  notCovered:
    'Stored background-task data, cloud companion home switching, remote teammates over device-link, opening files',
  stubs: {
    'src/renderer/features/device-link/refreshRemoteSessions': `export const refreshRemoteDeviceSessions=async()=> 'done';`,
    'src/renderer/hooks/useCCSessions': `const tasks=[{id:'task-1',title:'整理项目反馈',status:'active',updatedAt:'2026-10-28T10:00:00Z'}, {id:'task-2',title:'完善快捷键设置',status:'active',updatedAt:'2026-10-28T09:00:00Z'}];export const useCCSessions=()=>({sessions:${data}.case==='new'?[]:tasks});`,
    'src/renderer/features/bots/botFollowScopes': { partial: `export const useTaskCreatorIndex=()=>new Map(['task-1','task-2'].map(id=>[JSON.stringify([null,id]),new Set([JSON.stringify([null,'albert-qa'])])]));` },
    'src/renderer/contexts/PrRefsContext': { partial: `export const usePrRefsForSession=()=>[]; export const usePrRefsForSessions=ids=>ids.length?[{sessionId:'task-1',owner:'example',repo:'app',prNumber:42,lastSeenAt:${now + 1}}]:[]; export const usePrStatuses=()=>({statuses:new Map([['example/app#42',{ok:true,status:'merged',title:'修复伙伴任务的跨设备入口'}]]),successfulStatuses:new Map()}); const actions={registerPrConsumer:()=>()=>{}}; export const usePrActions=()=>actions;` },
    'src/renderer/lib/sessionService': { partial: `export const patchMeta=async (id, patch)=>{document.documentElement.dataset.snoozedTask=id; return patch;};` },
    'src/renderer/lib/sessionAttentionStore': { partial: `const attention=new Map([['task-1','done']]); export const useSessionAttentionKinds=()=>attention;` },
    'src/renderer/state/agentIslandActivity': { partial: `const activity=new Map([['task-2',{phase:'running'}]]); export const useAgentIslandActivityMap=()=>activity;` },
    'src/renderer/features/scheduler/lib/scheduleSessionBinding': { partial: `const tasks=new Set(); export const useActiveFollowUpSessions=()=>tasks;` },
    'src/renderer/features/bots/botStore': {
      partial: `${defaultCompanionImport} export const useBotProfiles=()=>${data}.case==='default'?[{id:DEFAULT_COMPANION_ID,name:'Albert',status:'active',sessionId:'chat-1'}]:[];export const useBotUnreadCounts=()=>({});`,
    },
    'src/renderer/features/bots/useRemoteBots': `${defaultCompanionImport} export const useRemoteCindyIds=()=>new Set(); export const useRemoteBots=()=>${data}.case!=='default'?[]:[
      {id:DEFAULT_COMPANION_ID,name:'Albert',deviceId:'mini',deviceName:'Mac-mini',online:true,sessionId:'r1',avatar:'',status:'active',lastReplyAt:20,readAt:10},
      {id:DEFAULT_COMPANION_ID,name:'Albert',deviceId:'mbp',deviceName:'Chris-MBP-M5',online:false,sessionId:'r2',avatar:'',status:'active'},
      {id:DEFAULT_COMPANION_ID,name:'Albert',deviceId:'imac',deviceName:'Office iMac',online:false,sessionId:'r3',avatar:'',status:'active'}];`,
    'src/renderer/features/device-link/useDeviceLinkDeviceList':
      "export const useDeviceLinkDeviceList=()=>[{deviceId:'self',name:'Mac-Studio',isSelf:true}];",
    'src/renderer/features/bots/botDelegationHistory': `${defaultCompanionImport} export const useBotDelegationRecords=()=>${data}.case==='new'?[]:[
      {id:'d1',requestingBotId:${data}.case==='default'?DEFAULT_COMPANION_ID:'albert-qa',status:'completed',title:'October growth report',childSessionId:'c1',completedAt:${now},updatedAt:${now},
       artifacts:[{path:'reports/October growth report.docx',absolutePath:'/w/reports/October growth report.docx',status:'added'},{path:'src/app.ts',status:'modified'}]},
      {id:'d2',requestingBotId:${data}.case==='default'?DEFAULT_COMPANION_ID:'albert-qa',status:'completed',title:'Studio local capabilities',childSessionId:'c2',completedAt:${now - 86_400_000},updatedAt:${now - 86_400_000},
       artifacts:[{path:'Studio capabilities.pdf',absolutePath:'/w/Studio capabilities.pdf',status:'added'},{path:'feedback.xlsx',absolutePath:'/w/feedback.xlsx',status:'added'},{path:'tray.png',absolutePath:'/w/tray.png',status:'added'}]}];`,
  },
  cases: {
    default: { about: 'Albert on several computers, finished deliverables' },
    new: { about: 'Empty teammate: only Computers; no outputs' },
    activity: { about: 'Attributed pending and running tasks, unread result and true PR title' },
    'inbox-actions': { about: 'Complete or defer a pending task without selecting another task', viewport: { width: 500, height: 680 } },
    workspace: { about: 'Search attributed tasks in the independent partner view and open a result' },
    'sidebar-workspace': { about: 'Expand the partner row, inspect pending and running tasks, then open the same full workspace' },
  },
  async ready(page) {
    await page.getByTestId('bot-glance-button').waitFor();
  },
  async check(page, ui) {
    if (ui.case === 'sidebar-workspace') {
      const name = await ui.t('bots.glance.workspaceTitle', { name: 'Albert' });
      const toggle = page.getByRole('button', { name, exact: true });
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await page.getByText('整理项目反馈', { exact: true }).count(), 0);
      await toggle.click();
      await page.getByText('整理项目反馈', { exact: true }).waitFor();
      await page.getByText('完善快捷键设置', { exact: true }).waitFor();
      await ui.capture('expanded');
      await page.getByRole('button', { name: await ui.t('bots.glance.openWorkspace'), exact: true }).click();
      const dialog = page.getByRole('dialog', { name });
      await dialog.waitFor();
      await dialog.getByRole('button', { name: /完善快捷键设置/ }).click();
      await page.locator('[data-fixture-route="/cc-agent/task-2"]').waitFor();
      await dialog.waitFor({ state: 'hidden' });
      return;
    }
    const button = page.getByTestId('bot-glance-button');
    await button.click();
    const popover = page.getByTestId('bot-glance-popover');
    await popover.waitFor();
    if (ui.case === 'default') {
      const unread = page.getByTestId('bot-glance-computer').getByLabel(await ui.t('bots.devicePicker.unread'));
      assert.equal(await unread.count(), 1, 'remote computer exposes one unread indicator');
      const colors = await unread.evaluate(node => {
        const probe = document.createElement('span');
        probe.style.backgroundColor = 'var(--bot-unread-bg)';
        node.append(probe);
        const result = [getComputedStyle(node).backgroundColor, getComputedStyle(probe).backgroundColor];
        probe.remove();
        return result;
      });
      assert.equal(colors[0], colors[1], 'computer unread retains the production blue');
    }
    if (ui.case === 'new') {
      assert.equal(await page.getByTestId('bot-glance-output').count(), 0, 'no outputs block');
      assert.equal(await page.getByTestId('bot-glance-computer').count(), 1, 'only this computer');
      await ui.capture('open');
      return;
    }
    if (ui.case === 'workspace') {
      const openLabel = await ui.t('bots.glance.openWorkspace');
      await popover.getByRole('button', { name: openLabel, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: await ui.t('bots.glance.workspaceTitle', { name: 'Albert' }) });
      await dialog.waitFor();
      await popover.waitFor({ state: 'hidden' });
      const task = (title) => dialog.getByRole('button', { name: new RegExp(title) });
      assert.equal(await task('整理项目反馈').count(), 1);
      assert.equal(await task('完善快捷键设置').count(), 1);
      await ui.capture('workspace');
      const search = dialog.getByRole('textbox', { name: await ui.t('ccAgent.search.open') });
      await search.fill('未命中的任务');
      await dialog.getByText(await ui.t('ccAgent.search.noResults'), { exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'bot-glance-button');
      await button.click();
      await popover.getByRole('button', { name: openLabel, exact: true }).click();
      await dialog.waitFor();
      await search.fill('完善');
      await task('完善快捷键设置').waitFor();
      assert.equal(await task('整理项目反馈').count(), 0);
      await task('完善快捷键设置').click();
      await dialog.waitFor({ state: 'hidden' });
      await page.locator('[data-fixture-route="/cc-agent/task-2"]').waitFor();
      return;
    }
    if (ui.case === 'inbox-actions') {
      const done = popover.getByRole('button', { name: await ui.t('ccAgent.sidebar.inbox.complete'), exact: true });
      const snooze = popover.getByRole('button', { name: await ui.t('ccAgent.sidebar.inbox.snooze'), exact: true });
      assert.equal(await done.count(), 1);
      assert.equal(await snooze.count(), 1);
      await ui.capture('pending-task-actions');
      await done.click();
      assert.equal(await page.locator('html').getAttribute('data-completed-task'), 'task-1');
      await snooze.click();
      const indefinite = page.getByRole('menuitem', { name: await ui.t('ccAgent.sidebar.inbox.indefinite'), exact: true });
      await indefinite.waitFor();
      await ui.capture('snooze-menu');
      await indefinite.click();
      assert.equal(await page.locator('html').getAttribute('data-snoozed-task'), 'task-1');
      assert.equal(await popover.isVisible(), true);
      await snooze.click();
      await page.getByRole('menuitem', { name: await ui.t('ccAgent.sidebar.inbox.custom'), exact: true }).click();
      const custom = page.getByRole('alertdialog', { name: await ui.t('ccAgent.sidebar.inbox.snooze'), exact: true });
      await custom.waitFor();
      await ui.capture('custom-snooze');
      await custom.getByRole('button', { name: await ui.t('ccAgent.sidebar.inbox.snooze'), exact: true }).click();
      await custom.waitFor({ state: 'hidden' });
      await page.locator('html').evaluate(node => { node.dataset.requiresArchiveConfirmation = 'true'; });
      await done.click();
      const confirmation = page.getByRole('alertdialog', { name: '确认归档任务' });
      await confirmation.waitFor();
      await popover.waitFor({ state: 'hidden' });
      await ui.capture('archive-confirmation');
      await confirmation.getByRole('button', { name: await ui.t('commonUi.confirmDialog.cancel'), exact: true }).click();
      await confirmation.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'bot-glance-button');
      return;
    }
    if (ui.case === 'activity') {
      assert.equal(await page.getByTestId('bot-glance-task').count(), 2);
      for (const [name, title] of [['inbox', '整理项目反馈'], ['working', '完善快捷键设置']]) {
        const heading = popover.getByRole('heading', { name: await ui.t(`ccAgent.sidebar.inbox.${name}`), exact: true });
        const section = heading.locator('xpath=ancestor::section');
        assert.equal(await section.getByRole('button', { name: new RegExp(title) }).count(), 1);
      }
      assert.equal(await popover.getByLabel(await ui.t('bots.glance.unread')).count(), 1);
      assert.equal(await page.getByTestId('bot-glance-pr').count(), 1);
      await ui.capture('open');
      return;
    }
    assert.equal(await popover.locator('[data-testid="bot-glance-output"], [data-testid="bot-glance-pr"]').count(), 3, 'three mixed outputs before Show more');
    assert.equal(await page.getByTestId('bot-glance-computer').count(), 2, 'offline computers folded');
    const box = await popover.boundingBox();
    assert.ok(box.width <= 360 && box.x + box.width <= ui.viewport.width, 'popover stays inside the window');
    assert.ok(box.y >= 0 && box.y + box.height <= ui.viewport.height + 1, 'popover uses available height without leaving the window');
    await ui.capture('open');
  },
};
