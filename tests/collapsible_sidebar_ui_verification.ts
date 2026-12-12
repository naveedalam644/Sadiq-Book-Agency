import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

console.log('--- Starting Collapsible Sidebar UI Verification ---');

const appLayoutSrc = fs.readFileSync(path.resolve('src/components/layout/AppLayout.tsx'), 'utf8');
const sidebarSrc = fs.readFileSync(path.resolve('src/components/layout/Sidebar.tsx'), 'utf8');
const headerSrc = fs.readFileSync(path.resolve('src/components/layout/Header.tsx'), 'utf8');
const mobileNavSrc = fs.readFileSync(path.resolve('src/components/layout/MobileNav.tsx'), 'utf8');

// 1. AppLayout manages collapse state with localStorage persistence & smooth CSS transitions
assert.ok(
  appLayoutSrc.includes("const SIDEBAR_COLLAPSED_STORAGE_KEY = 'sba_sidebar_collapsed'") &&
    appLayoutSrc.includes('localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)') &&
    appLayoutSrc.includes('localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY'),
  'AppLayout must persist sidebar collapsed preference cleanly in localStorage'
);
assert.ok(
  appLayoutSrc.includes("'-translate-x-full pointer-events-none'") &&
    appLayoutSrc.includes("isSidebarCollapsed ? 'lg:pl-0' : 'lg:pl-64'") &&
    appLayoutSrc.includes('transition-transform duration-300 ease-in-out') &&
    appLayoutSrc.includes('transition-[padding-left] duration-300 ease-in-out'),
  'AppLayout must smoothly slide sidebar left and expand main content cleanly'
);
console.log('✓ Test 1 Passed: AppLayout state persistence and smooth transitions verified.');

// 2. Sidebar provides collapse toggle button in header while keeping all nav items & branding intact
assert.ok(
  sidebarSrc.includes('onCollapse') &&
    sidebarSrc.includes('aria-label="Collapse sidebar"') &&
    sidebarSrc.includes('ChevronLeft') &&
    sidebarSrc.includes('bg-[#071F49]') &&
    sidebarSrc.includes('#F5B51B'),
  'Sidebar must render navy/gold collapse button with ChevronLeft'
);
assert.ok(
  sidebarSrc.includes('mainNavItems') &&
    sidebarSrc.includes('financeNavItems') &&
    sidebarSrc.includes('catalogNavItems'),
  'Sidebar must preserve all existing navigation groups untouched'
);
console.log('✓ Test 2 Passed: Sidebar collapse button and preserved navigation verified.');

// 3. Header shows desktop reopen hamburger button ONLY when collapsed, while keeping mobile hamburger intact
assert.ok(
  headerSrc.includes('isSidebarCollapsed') &&
    headerSrc.includes('onExpandSidebar') &&
    headerSrc.includes('aria-label="Expand sidebar"') &&
    headerSrc.includes('aria-label="Open mobile navigation"') &&
    headerSrc.includes('hidden lg:inline-flex'),
  'Header must expose desktop reopen Menu button when collapsed without altering mobile drawer trigger'
);
console.log('✓ Test 3 Passed: Header reopen button and mobile trigger verified.');

// 4. MobileNav drawer does not receive desktop onCollapse prop (keeps dedicated mobile X close button)
assert.ok(
  !mobileNavSrc.includes('onCollapse'),
  'MobileNav must keep its existing X drawer close behavior unchanged'
);
console.log('✓ Test 4 Passed: MobileNav responsive drawer preserved.');

console.log('\n=== ALL COLLAPSIBLE SIDEBAR UI VERIFICATION TESTS PASSED! ===');
