import type { BrowserWindow, Rectangle } from 'electron';
import {
  placeOntoLiveDisplay,
  rectInsideWorkArea,
  windowStateView,
  type WorkAreaScreen,
} from './mainWindowWorkAreaBounds';

interface ExpansionState {
  before: Rectangle;
  after: Rectangle;
  contained: boolean;
  expanding: boolean;
}

/** Per-window native geometry; panel proportions are saved by the renderer. */
export class SidebarWindowExpansion {
  private readonly expanded = new WeakMap<BrowserWindow, ExpansionState>();

  // The expanded width and the standalone rectangle are independent user states.
  // Keep this across sidebar toggles, but let destroyed windows release it.
  private readonly lastExpandedWidth = new WeakMap<BrowserWindow, number>();

  /**
   * Persist the standalone rectangle even while the combined window is open.
   * `getLiveBounds` stays the real window so Snap / work-area fill detection still
   * sees it; our own expansion (live equals what we set) reads as the baseline.
   */
  persistenceView(win: BrowserWindow, screenApi?: WorkAreaScreen) {
    const open = () => this.expanded.get(win);
    return {
      ...windowStateView(win, () => {
        const state = open();
        if (!state) return win.getBounds();
        if (state.expanding) return { ...state.before };
        const bounds = win.isMaximized() || win.isFullScreen() || win.isSimpleFullScreen() || win.isMinimized()
          ? win.getNormalBounds?.() ?? state.after
          : win.getBounds();
        return standaloneTarget(state, bounds, screenApi);
      }),
      getLiveBounds: () => {
        const live = win.getBounds();
        const state = open();
        const ours = state && (state.expanding
          || (['x', 'y', 'width', 'height'] as const).every((k) => live[k] === state.after[k]));
        return ours ? state.before : live;
      },
    };
  }

  update(win: BrowserWindow, requested: number, workArea: Rectangle, screenApi?: WorkAreaScreen): number {
    const previous = this.expanded.get(win);
    if (requested === 0) this.expanded.delete(win);
    if (win.isDestroyed() || win.isMaximized() || win.isFullScreen() || win.isSimpleFullScreen()) return 0;
    const bounds = win.getBounds();
    if (requested === 0) {
      if (previous) {
        // Remember a user resize, or the first successful expansion. A later
        // display-edge clamp must not replace the remembered expanded width.
        if (bounds.width !== previous.after.width
          || (!this.lastExpandedWidth.has(win) && previous.after.width > previous.before.width)) {
          this.lastExpandedWidth.set(win, bounds.width);
        }
        win.setBounds(standaloneTarget(previous, bounds, screenApi));
      }
      return win.getBounds().width - bounds.width;
    }
    if (previous) return 0;
    const room = Math.max(0, workArea.x + workArea.width - bounds.x - bounds.width);
    const targetWidth = this.lastExpandedWidth.get(win) ?? bounds.width + requested;
    const growth = Math.max(0, Math.min(Math.ceil(targetWidth - bounds.width), room));
    const target = { ...bounds, width: bounds.width + growth };
    // Synchronous resize listeners must persist the unexpanded baseline.
    const state = {
      before: bounds, after: target, contained: rectInsideWorkArea(bounds, workArea), expanding: growth > 0,
    };
    this.expanded.set(win, state);
    try {
      if (growth > 0) win.setBounds(target);
    } finally {
      state.expanding = false;
      state.after = win.getBounds();
    }
    return state.after.width - bounds.width;
  }
}

/**
 * Keep the standalone width and carry over the live height and position.
 */
function standaloneTarget(
  state: ExpansionState,
  live: Rectangle,
  screenApi?: WorkAreaScreen,
): Rectangle {
  const target = {
    x: state.before.x + live.x - state.after.x,
    y: state.before.y + live.y - state.after.y,
    width: state.before.width,
    height: live.height,
  };
  // Closing and saving must agree even after a drag, resize or display removal.
  // Preserve intentionally off-screen baselines; only repair formerly contained ones.
  const home = screenApi?.getDisplayMatching(target).workArea;
  return screenApi && home && state.contained && !rectInsideWorkArea(target, home)
    ? placeOntoLiveDisplay(target, target, screenApi)
    : target;
}

/** Shared by native IPC and the main-window state keeper. */
export const sidebarWindowExpansion = new SidebarWindowExpansion();
