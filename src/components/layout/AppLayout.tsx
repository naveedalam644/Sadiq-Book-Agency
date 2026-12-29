import React, { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { AlertTriangle, X } from 'lucide-react';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { MobileNav } from './MobileNav';
import { Footer } from './Footer';
import { getClockSkewState, subscribeClockSkew, type ClockSkewState } from '../../utils/serverClock';
import { ensureServerClockSynced } from '../../services/serverClockSyncService';

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'sba_sidebar_collapsed';

export const AppLayout: React.FC = () => {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [skewState, setSkewState] = useState<ClockSkewState>(() => getClockSkewState());
  const [skewBannerDismissed, setSkewBannerDismissed] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const location = useLocation();
  const isPos = location.pathname === '/pos';

  useEffect(() => {
    const unsubscribe = subscribeClockSkew(setSkewState);
    ensureServerClockSynced({ maxWaitMs: 3000 }).catch(() => {});
    return unsubscribe;
  }, []);

  const handleSetSidebarCollapsed = (collapsed: boolean) => {
    setIsSidebarCollapsed(collapsed);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(collapsed));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  };

  return (
    <div
      className={
        isPos
          ? 'h-dvh lg:h-screen overflow-hidden bg-[#F4F7FB] flex overflow-x-hidden'
          : 'min-h-screen bg-[#F4F7FB] flex overflow-x-hidden'
      }
    >
      {/* Desktop Sidebar */}
      <div className="hidden lg:block lg:shrink-0">
        <Sidebar
          onCollapse={() => handleSetSidebarCollapsed(true)}
          isCollapsed={isSidebarCollapsed}
          className={`fixed inset-y-0 left-0 w-64 z-30 transition-transform duration-300 ease-in-out ${
            isSidebarCollapsed ? '-translate-x-full pointer-events-none' : 'translate-x-0'
          }`}
        />
      </div>

      {/* Mobile Drawer */}
      <MobileNav isOpen={mobileNavOpen} onClose={() => setMobileNavOpen(false)} />

      {/* Main Content Area */}
      <div
        className={`flex-1 flex flex-col min-w-0 ${isPos ? 'min-h-0 ' : ''}transition-[padding-left] duration-300 ease-in-out ${
          isSidebarCollapsed ? 'lg:pl-0' : 'lg:pl-64'
        }`}
      >
        <Header
          onToggleMobileNav={() => setMobileNavOpen(true)}
          isSidebarCollapsed={isSidebarCollapsed}
          onExpandSidebar={() => handleSetSidebarCollapsed(false)}
        />

        {skewState.isSkewed && !skewBannerDismissed && (
          <div className="bg-amber-50 border-b border-amber-300 text-amber-950 px-4 py-2 text-xs flex items-center justify-between gap-3 print:hidden">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                <strong>Device Clock / Timezone Notice:</strong> Your device reports{' '}
                <code className="px-1 py-0.5 bg-amber-100 rounded">{skewState.deviceTimeZone}</code> and differs from server UTC time by{' '}
                <strong>
                  {Math.floor(skewState.absOffsetMinutes / 60)}h {skewState.absOffsetMinutes % 60}m
                </strong>
                . New invoices are automatically saved using true server UTC time; please turn on automatic timezone/clock in device settings so local display matches.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSkewBannerDismissed(true)}
              className="p-1 rounded hover:bg-amber-200/70 text-amber-800 shrink-0"
              aria-label="Dismiss clock warning"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <main
          className={
            isPos
              ? 'flex-1 min-h-0 w-full p-0 flex flex-col overflow-hidden'
              : 'flex-1 p-3 sm:p-5 lg:p-8 max-w-7xl w-full mx-auto'
          }
        >
          <Outlet />
        </main>

        {!isPos && <Footer />}
      </div>
    </div>
  );
};
