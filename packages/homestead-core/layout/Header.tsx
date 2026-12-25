/**
 * Header Component
 *
 * Top navigation bar with menu toggle and icon buttons for every app
 * placed on the top bar (`AppConfig.placement: 'topbar'`).
 */

import { Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { Menu, PanelLeft, PanelLeftClose, Search } from 'lucide-react';
import { getTopBarApps } from '@rambleraptor/homestead-core/apps/registry';
import { AppIcon, getLazyComponent } from '@rambleraptor/homestead-core/apps/lazy';
import { useAppVisible } from '@rambleraptor/homestead-core/apps/useAppVisibility';

interface HeaderProps {
  /** Toggles the mobile drawer. */
  onMenuClick: () => void;
  /** Toggles whether the sidebar is hidden on desktop (lg and up). */
  onDesktopSidebarToggle?: () => void;
  desktopSidebarHidden?: boolean;
  /** Opens the global Cmd+K search palette. */
  onSearchClick?: () => void;
}

export function Header({
  onMenuClick,
  onDesktopSidebarToggle,
  desktopSidebarHidden = false,
  onSearchClick,
}: HeaderProps) {
  const navigate = useNavigate();

  // Top-bar apps use the same visibility rule as the sidebar.
  const isVisible = useAppVisible();
  const topBarApps = getTopBarApps().filter(isVisible);

  return (
    <header className="bg-surface-white border-b border-gray-100 sticky top-0 z-30">
      <div className="flex items-center justify-between px-4 py-3 lg:px-6">
        {/* Left side - Menu button */}
        <button
          onClick={onMenuClick}
          className="lg:hidden p-2 rounded-lg hover:bg-bg-pearl transition-colors"
          aria-label="Toggle menu"
        >
          <Menu className="w-6 h-6 text-brand-navy" />
        </button>

        {/* Desktop: sidebar show/hide toggle */}
        <div className="hidden lg:flex items-center">
          {onDesktopSidebarToggle && (
            <button
              onClick={onDesktopSidebarToggle}
              className="p-2 rounded-lg hover:bg-bg-pearl transition-colors"
              aria-label={desktopSidebarHidden ? 'Show sidebar' : 'Hide sidebar'}
              aria-expanded={!desktopSidebarHidden}
              aria-controls="app-sidebar"
              title={desktopSidebarHidden ? 'Show sidebar' : 'Hide sidebar'}
              data-testid="desktop-sidebar-toggle"
            >
              {desktopSidebarHidden ? (
                <PanelLeft className="w-5 h-5 text-brand-navy" />
              ) : (
                <PanelLeftClose className="w-5 h-5 text-brand-navy" />
              )}
            </button>
          )}
        </div>

        {/* Right side - Search trigger + Top-bar apps */}
        <div className="flex items-center gap-2 ml-auto">
          {onSearchClick && (
            <button
              type="button"
              onClick={onSearchClick}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-gray-200 bg-bg-pearl/60 hover:bg-bg-pearl text-text-muted hover:text-brand-navy transition-colors"
              aria-label="Search Homestead"
              title="Search Homestead (⌘K)"
              data-testid="topbar-search-button"
            >
              <Search className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline text-sm">Search</span>
              <kbd className="hidden md:inline rounded border border-gray-200 bg-surface-white px-1.5 py-0.5 text-[11px] font-sans text-text-muted">
                ⌘K
              </kbd>
            </button>
          )}
          {topBarApps.map((app) => {
            const web = app.web;
            if (!web) return null;
            const Badge = web.topBarBadge
              ? getLazyComponent(web.topBarBadge)
              : null;
            return (
              <button
                key={app.id}
                onClick={() => navigate(web.basePath)}
                className="p-2 rounded-lg hover:bg-bg-pearl transition-colors relative"
                aria-label={app.name}
                data-testid={`topbar-app-${app.id}`}
              >
                <AppIcon icon={web.icon} className="w-5 h-5 text-brand-navy" />
                {Badge && (
                  <Suspense fallback={null}>
                    <Badge />
                  </Suspense>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
}
