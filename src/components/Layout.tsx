import React, { useState } from 'react';
import {
  LayoutDashboard,
  UploadCloud,
  ClipboardList,
  Users,
  UserCheck,
  CalendarClock,
  MapPin,
  AlertTriangle,
  FileSpreadsheet,
  UserCog,
  Settings,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { AuthUser, GlobalFilters, NavSection } from '../types/index.ts';

interface LayoutProps {
  user: AuthUser;
  activeSection: NavSection;
  onSelectSection: (s: NavSection) => void;
  onLogout: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }>; adminOnly?: boolean }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'uploads', label: 'Upload & Data Management', icon: UploadCloud },
  { id: 'observations', label: 'DBL Observation Records', icon: ClipboardList },
  { id: 'ae-members', label: 'AE Member Performance', icon: Users },
  { id: 'trainers', label: 'Trainer Observation Report', icon: UserCheck },
  { id: 'sessions', label: 'Session & Class Monitoring', icon: CalendarClock },
  { id: 'centre-state', label: 'Centre & State Analytics', icon: MapPin },
  { id: 'exceptions', label: 'Exception Management', icon: AlertTriangle },
  { id: 'reports', label: 'Reports & Downloads', icon: FileSpreadsheet },
  { id: 'users', label: 'User Management', icon: UserCog, adminOnly: true },
  { id: 'settings', label: 'System Settings', icon: Settings },
];

export const EMPTY_FILTERS: GlobalFilters = {
  startDate: '',
  endDate: '',
  month: '',
  year: '',
  state: '',
  centreCode: '',
  aeMember: '',
  trainer: '',
  batchCode: '',
  programName: '',
  observationType: '',
  matchingStatus: '',
};

const AE_MEMBER_SECTIONS = new Set<NavSection>(['dashboard', 'ae-members', 'sessions', 'centre-state']);

export function Layout({
  user,
  activeSection,
  onSelectSection,
  onLogout,
  children,
}: LayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const activeItem = NAV_ITEMS.find((item) => item.id === activeSection);

  const visibleNavItems = NAV_ITEMS.filter((item) => {
    if (user.role === 'AE_MEMBER') {
      return AE_MEMBER_SECTIONS.has(item.id);
    }
    if (item.adminOnly && user.role !== 'ADMIN') return false;
    return true;
  });

  const renderNavLinks = (onCloseMobile?: () => void) => (
    <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
      {visibleNavItems.map((item) => {
        const Icon = item.icon;
        const active = activeSection === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              onSelectSection(item.id);
              onCloseMobile?.();
            }}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors text-left cursor-pointer ${
              active
                ? 'bg-teal-700 text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-slate-500'}`} />
            <span className="truncate">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen bg-[#F5F7F8] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white border-r border-slate-200 z-30">
        <div className="px-5 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-teal-700 text-white flex items-center justify-center font-bold text-xs shrink-0">
              DT
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 tracking-tight truncate">DBL TRACKER</div>
              <div className="text-[11px] text-slate-500 truncate">Academic Excellence Intelligence</div>
            </div>
          </div>
        </div>

        {renderNavLinks()}

        <div className="p-4 border-t border-slate-200 bg-slate-50/70">
          <div className="text-xs font-semibold text-slate-900 truncate">{user.name}</div>
          <div className="text-[11px] text-slate-500 truncate mt-0.5">
            {user.role.replace('_', ' ')} · {user.email}
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="mt-3 w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-72 max-w-[85vw] bg-white h-full flex flex-col border-r border-slate-200 z-10">
            <div className="px-4 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <div className="text-sm font-bold text-slate-900">DBL TRACKER</div>
                <div className="text-[11px] text-slate-500">Anudip Foundation</div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {renderNavLinks(() => setMobileMenuOpen(false))}
            <div className="p-4 border-t border-slate-200">
              <div className="text-xs font-semibold text-slate-900 truncate">{user.name}</div>
              <div className="text-[11px] text-slate-500 truncate">{user.email}</div>
              <button
                type="button"
                onClick={onLogout}
                className="mt-3 w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-2 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50"
                aria-label="Open navigation menu"
              >
                <Menu className="w-4 h-4" />
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span>Anudip Foundation</span>
                  <span aria-hidden="true">/</span>
                  <span className="truncate">{activeItem?.label}</span>
                </div>
                <h1 className="text-base sm:text-lg font-bold text-slate-900 truncate">
                  {activeItem?.label}
                </h1>
              </div>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1600px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
