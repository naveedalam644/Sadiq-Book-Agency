import React, { useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { MobileNav } from './MobileNav';
import { Footer } from './Footer';

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'sba_sidebar_collapsed';

export const AppLayout: React.FC = () => {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const location = useLocation();
  const isPos = location.pathname === '/pos';

  const handleSetSidebarCollapsed = (collapsed: boolean) => {
    setIsSidebarCollapsed(collapsed);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(collapsed));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F7FB] flex overflow-x-hidden">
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
        className={`flex-1 flex flex-col min-w-0 transition-[padding-left] duration-300 ease-in-out ${
          isSidebarCollapsed ? 'lg:pl-0' : 'lg:pl-64'
        }`}
      >
        <Header
          onToggleMobileNav={() => setMobileNavOpen(true)}
          isSidebarCollapsed={isSidebarCollapsed}
          onExpandSidebar={() => handleSetSidebarCollapsed(false)}
        />

        <main
          className={
            isPos
              ? 'flex-1 w-full p-1 sm:p-2 lg:p-3 flex flex-col overflow-hidden'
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
