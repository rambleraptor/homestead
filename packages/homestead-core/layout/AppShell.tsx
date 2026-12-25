/**
 * AppShell Component
 *
 * Main application layout wrapper.
 * Combines sidebar, header, and content area. In chromeless mode
 * (`?chrome=none`, see `chromeMode.ts`) the sidebar and header are left out
 * so the active app fills the screen — the mode home-screen installs launch in.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { GlobalSearch } from './GlobalSearch';
import { ViewAsBanner } from './ViewAsBanner';
import { PullToRefresh } from './PullToRefresh';
import { AuthGuard } from '../auth/AuthGuard';
import { OfflineBanner } from '../shared/components/OfflineBanner';
import { useHomeScreenIcon } from '../shared/pwa';
import { InstallGuide } from '../shared/pwa/components/InstallGuide';
import { useSeasonalTheme } from '../seasonal';
import { useBuildReload } from '../shared/useBuildReload';
import { useChromeless } from './useChromeless';
import { PageFillContext } from './pageFill';
import { cn } from '../shared/lib/utils';

interface AppShellProps {
  children: React.ReactNode;
}

/** Persisted preference: is the sidebar hidden on desktop (lg and up)? */
const DESKTOP_HIDDEN_STORAGE_KEY = 'homestead.sidebar.desktopHidden';

function readDesktopHidden(): boolean {
  try {
    return localStorage.getItem(DESKTOP_HIDDEN_STORAGE_KEY) === 'true';
  } catch {
    // Storage unavailable (privacy mode): fall back to a visible sidebar.
    return false;
  }
}

export function AppShell({ children }: AppShellProps) {
  // Mobile drawer state — always starts closed.
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Desktop preference — read synchronously so the sidebar doesn't flash in.
  const [desktopHidden, setDesktopHidden] = useState(readDesktopHidden);
  // Global Cmd+K search palette state.
  const [searchOpen, setSearchOpen] = useState(false);

  // Swap the home-screen (PWA) icon to the active app's, when it has one.
  useHomeScreenIcon();
  // On a holiday: the accent, favicon and theme-color take the day's colour.
  useSeasonalTheme();

  // `?chrome=none` hides the sidebar + header for the session.
  const chromeless = useChromeless();

  // A page that fills the main area (`useFillPage`) gets it unpadded and
  // owns its scrolling.
  const [fill, setFill] = useState(false);
  // The scroll region pull-to-refresh reads from, for the pages that don't.
  const mainRef = useRef<HTMLElement>(null);

  // Reload the tab when the launcher swaps in a new SPA build (config change).
  useBuildReload();

  useEffect(() => {
    try {
      localStorage.setItem(DESKTOP_HIDDEN_STORAGE_KEY, String(desktopHidden));
    } catch {
      // Ignore storage errors (e.g., quota, privacy mode).
    }
  }, [desktopHidden]);

  const toggleSidebar = () => setSidebarOpen((prev) => !prev);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);
  const toggleDesktopSidebar = () => setDesktopHidden((prev) => !prev);

  return (
    <AuthGuard>
      <div
        // `dvh`, not `vh`: on a phone, 100vh is the height with the browser's
        // toolbars hidden, so a 100vh shell runs under them and the page has
        // to scroll to reach whatever sits at the bottom (the chat's text bar).
        className="flex h-dvh overflow-hidden bg-bg-pearl"
        data-testid="app-shell"
        data-chromeless={chromeless ? 'true' : undefined}
      >
        {/* Sidebar */}
        {!chromeless && (
          <Sidebar
            isOpen={sidebarOpen}
            onClose={closeSidebar}
            desktopHidden={desktopHidden}
          />
        )}

        {/* Main content area */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* "View as user" preview banner — pinned above the (scrolling) main
              region, so it stays visible for the whole preview session. */}
          <ViewAsBanner />

          {/* Header */}
          {!chromeless && (
            <Header
              onMenuClick={toggleSidebar}
              onDesktopSidebarToggle={toggleDesktopSidebar}
              desktopSidebarHidden={desktopHidden}
              onSearchClick={() => setSearchOpen(true)}
            />
          )}

          {/* Page content */}
          <main
            ref={mainRef}
            // `overscroll-y-contain` on the scroller stops a pull at the top
            // chaining to the viewport, where mobile Chrome would run its own
            // page-reload gesture over ours.
            className={cn(
              'flex-1',
              fill ? 'flex min-h-0 flex-col overflow-hidden' : 'relative overflow-y-auto overscroll-y-contain',
            )}
            data-fill={fill ? 'true' : undefined}
          >
            {/* Touch only, scrolling pages only; see layout/PullToRefresh.tsx. */}
            {!fill && <PullToRefresh scrollRef={mainRef} />}
            <div
              className={
                fill
                  ? // Clear of the home indicator: the viewport extends under it
                    // (`viewport-fit=cover`), and a filling page docks things at the bottom.
                    'flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom)]'
                  : 'container mx-auto px-4 py-6 lg:px-6 lg:py-8 max-w-7xl'
              }
            >
              <PageFillContext.Provider value={setFill}>{children}</PageFillContext.Provider>
            </div>
          </main>
          {/* Its own row under the page, so it never covers a docked composer. */}
          <OfflineBanner />
        </div>

        {/* Global Cmd+K household search palette. */}
        {!chromeless && <GlobalSearch open={searchOpen} onOpenChange={setSearchOpen} />}

        {/* `?install`, from All apps → Add to Home Screen. */}
        <InstallGuide />
      </div>
    </AuthGuard>
  );
}
