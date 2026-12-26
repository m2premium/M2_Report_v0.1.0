import { useEffect, useRef } from 'react';

export type M2HistoryState =
  | { __m2Kind: 'root_base' }
  | { __m2Kind: 'root_guard' }
  | {
      __m2Kind: 'auth';
      route: 'landing' | 'login' | 'super_admin_login' | 'register';
    }
  | { __m2Kind: 'view'; view: string }
  | { __m2Kind: 'overlay'; id: string };

interface OverlayEntry {
  id: string;
  onBack: () => void;
  handledByPop: boolean;
  replacedByNav: boolean;
}

const EXIT_DOUBLE_PRESS_MS = 2500;

let nextOverlaySeq = 1;
const overlayStack: OverlayEntry[] = [];
const pushedOverlayOrder: string[] = [];
const pendingRemovalIds = new Set<string>();
let flushScheduled = false;
let pendingSyntheticPops = 0;
let controllerInstalled = false;
let routePopListener: ((state: M2HistoryState | null) => void) | null = null;
let exitHintListener: ((visible: boolean) => void) | null = null;
let exitGuardActive = false;
let lastRootBackTimestamp = 0;
let exitHintTimer: number | null = null;
let exitGuardPath = '/overview';

function readHistoryState(): M2HistoryState | null {
  const s = window.history.state;
  if (s && typeof s === 'object' && '__m2Kind' in s) {
    return s as M2HistoryState;
  }
  return null;
}

function showExitHint(visible: boolean) {
  if (exitHintTimer !== null) {
    window.clearTimeout(exitHintTimer);
    exitHintTimer = null;
  }
  exitHintListener?.(visible);
  if (visible) {
    exitHintTimer = window.setTimeout(() => {
      exitHintTimer = null;
      exitHintListener?.(false);
    }, EXIT_DOUBLE_PRESS_MS);
  }
}

function scheduleOverlayHistoryFlush() {
  if (flushScheduled) return;
  flushScheduled = true;
  queueMicrotask(() => {
    flushScheduled = false;
    if (pendingRemovalIds.size === 0) return;

    // Count how many contiguous overlay entries at the top of the history stack
    // were unmounted in this commit (e.g. closing a nested modal + step together).
    let stepsToGoBack = 0;
    while (
      pushedOverlayOrder.length > 0 &&
      pendingRemovalIds.has(pushedOverlayOrder[pushedOverlayOrder.length - 1])
    ) {
      const id = pushedOverlayOrder.pop()!;
      pendingRemovalIds.delete(id);
      stepsToGoBack += 1;
    }

    // Clear any non-tail IDs that unmounted out-of-order.
    if (pendingRemovalIds.size > 0) {
      for (let i = pushedOverlayOrder.length - 1; i >= 0; i -= 1) {
        if (pendingRemovalIds.has(pushedOverlayOrder[i])) {
          pushedOverlayOrder.splice(i, 1);
        }
      }
      pendingRemovalIds.clear();
    }

    if (stepsToGoBack > 0 && readHistoryState()?.__m2Kind === 'overlay') {
      pendingSyntheticPops += 1;
      window.history.go(-stepsToGoBack);
    }
  });
}

export function setExitHintListener(
  listener: ((visible: boolean) => void) | null,
) {
  exitHintListener = listener;
}

export function setRootExitGuard(enabled: boolean, path = '/overview') {
  exitGuardActive = enabled;
  exitGuardPath = path;
  if (!enabled) {
    lastRootBackTimestamp = 0;
    showExitHint(false);
  }
}

export function isTopHistoryOverlay(): boolean {
  return readHistoryState()?.__m2Kind === 'overlay' || overlayStack.length > 0;
}

/**
 * When navigating to a new view while a drawer/popover/modal overlay is open
 * (e.g., tapping a menu item inside the mobile drawer), replace the overlay's
 * history entry instead of stacking on top of it so Back returns to the
 * previous screen rather than reopening the closed drawer.
 */
export function commitViewHistory(
  view: string,
  nextPath: string,
  options?: { replace?: boolean },
) {
  showExitHint(false);
  lastRootBackTimestamp = 0;

  const samePath = window.location.pathname === nextPath;
  const topState = readHistoryState();
  const hasActiveOverlay =
    topState?.__m2Kind === 'overlay' && overlayStack.length > 0;

  if (hasActiveOverlay) {
    while (overlayStack.length > 0) {
      const entry = overlayStack.pop();
      if (entry) entry.replacedByNav = true;
    }
    pushedOverlayOrder.length = 0;
    pendingRemovalIds.clear();

    window.history.replaceState(
      { __m2Kind: 'view', view } satisfies M2HistoryState,
      '',
      nextPath,
    );
    return;
  }

  if (options?.replace || samePath) {
    window.history.replaceState(
      { __m2Kind: 'view', view } satisfies M2HistoryState,
      '',
      nextPath,
    );
    return;
  }

  window.history.pushState(
    { __m2Kind: 'view', view } satisfies M2HistoryState,
    '',
    nextPath,
  );
}

/**
 * Ensures pressing Back from a directly opened deep-linked view returns to
 * the authenticated overview instead of leaving the app.
 */
export function seedRootHistoryForDeepLink(
  initialView: string,
  currentPath: string,
) {
  const s = readHistoryState();
  if (s?.__m2Kind) return;

  window.history.replaceState(
    { __m2Kind: 'root_base' } satisfies M2HistoryState,
    '',
    '/overview',
  );
  window.history.pushState(
    { __m2Kind: 'root_guard' } satisfies M2HistoryState,
    '',
    '/overview',
  );
  if (initialView !== 'overview') {
    window.history.pushState(
      { __m2Kind: 'view', view: initialView } satisfies M2HistoryState,
      '',
      currentPath,
    );
  }
}

export function ensureRootExitGuardOnOverview() {
  const s = readHistoryState();
  if (s?.__m2Kind === 'root_guard' || s?.__m2Kind === 'overlay') {
    return;
  }
  window.history.replaceState(
    { __m2Kind: 'root_base' } satisfies M2HistoryState,
    '',
    exitGuardPath,
  );
  window.history.pushState(
    { __m2Kind: 'root_guard' } satisfies M2HistoryState,
    '',
    exitGuardPath,
  );
}

export function navigateAuthHistory(
  route: 'landing' | 'login' | 'super_admin_login' | 'register',
  path: string,
  options?: { replace?: boolean },
) {
  const nextState: M2HistoryState = { __m2Kind: 'auth', route };
  if (options?.replace || window.location.pathname === path) {
    window.history.replaceState(nextState, '', path);
  } else {
    window.history.pushState(nextState, '', path);
  }
}

export function installBackNavigationController(
  onRoutePop: (state: M2HistoryState | null) => void,
): () => void {
  routePopListener = onRoutePop;

  if (controllerInstalled) {
    return () => {
      if (routePopListener === onRoutePop) {
        routePopListener = null;
      }
    };
  }

  controllerInstalled = true;

  const handlePopState = (event: PopStateEvent) => {
    if (pendingSyntheticPops > 0) {
      pendingSyntheticPops -= 1;
      return;
    }

    // 1. Close the topmost active overlay / drawer / modal / non-default tab first
    if (overlayStack.length > 0) {
      const top = overlayStack.pop();
      if (top) {
        const orderIdx = pushedOverlayOrder.lastIndexOf(top.id);
        if (orderIdx !== -1) {
          pushedOverlayOrder.splice(orderIdx, 1);
        }
        if (!top.replacedByNav) {
          top.handledByPop = true;
          top.onBack();
          return;
        }
      }
    }

    const state =
      event.state &&
      typeof event.state === 'object' &&
      '__m2Kind' in event.state
        ? (event.state as M2HistoryState)
        : null;

    // 2. Android-style double-back exit guard when standing at the root overview
    if (exitGuardActive && state?.__m2Kind === 'root_base') {
      const now = Date.now();
      if (now - lastRootBackTimestamp < EXIT_DOUBLE_PRESS_MS) {
        lastRootBackTimestamp = 0;
        showExitHint(false);
        window.history.back();
        return;
      }
      lastRootBackTimestamp = now;
      window.history.pushState(
        { __m2Kind: 'root_guard' } satisfies M2HistoryState,
        '',
        exitGuardPath,
      );
      showExitHint(true);
      return;
    }

    showExitHint(false);
    routePopListener?.(state);
  };

  window.addEventListener('popstate', handlePopState);
  return () => {
    if (routePopListener === onRoutePop) {
      routePopListener = null;
    }
  };
}

/**
 * Registers an active modal, drawer, popover, sub-step, editor, or non-default
 * tab with the phone/browser Back button stack.
 * Pressing Back while `active` is true invokes `onBack()` instead of leaving
 * the current screen.
 */
export function useBackHandler(active: boolean, onBack: () => void) {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!active) {
      return;
    }

    const id = `m2_ov_${nextOverlaySeq++}`;
    const entry: OverlayEntry = {
      id,
      onBack: () => onBackRef.current(),
      handledByPop: false,
      replacedByNav: false,
    };

    overlayStack.push(entry);
    pushedOverlayOrder.push(id);
    window.history.pushState(
      { __m2Kind: 'overlay', id } satisfies M2HistoryState,
      '',
      window.location.href,
    );

    return () => {
      const idx = overlayStack.indexOf(entry);
      if (idx !== -1) {
        overlayStack.splice(idx, 1);
      }

      if (entry.handledByPop || entry.replacedByNav) {
        const orderIdx = pushedOverlayOrder.lastIndexOf(id);
        if (orderIdx !== -1) {
          pushedOverlayOrder.splice(orderIdx, 1);
        }
        return;
      }

      pendingRemovalIds.add(id);
      scheduleOverlayHistoryFlush();
    };
  }, [active]);
}
