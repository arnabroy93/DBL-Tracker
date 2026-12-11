import { useEffect, useState } from 'react';
import {
  AuthStatusResponse,
  AuthUser,
  FilterOptions,
  GlobalFilters,
  NavSection,
} from './types/index.ts';
import { apiFetch, setAuthToken } from './lib/api.ts';
import { LoginView } from './components/LoginView.tsx';
import { DblLensLogo } from './components/DblLensLogo.tsx';
import { EMPTY_FILTERS, Layout } from './components/Layout.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { UploadDataPage } from './pages/UploadDataPage.tsx';
import { ObservationsPage } from './pages/ObservationsPage.tsx';
import { TaskManagementPage } from './pages/TaskManagementPage.tsx';
import { AePerformancePage } from './pages/AePerformancePage.tsx';
import { TrainerReportPage } from './pages/TrainerReportPage.tsx';
import { SessionMonitoringPage } from './pages/SessionMonitoringPage.tsx';
import { CentreStateAnalyticsPage } from './pages/CentreStateAnalyticsPage.tsx';
import { ExceptionsPage } from './pages/ExceptionsPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { UserManagementPage } from './pages/UserManagementPage.tsx';
import { SystemSettingsPage } from './pages/SystemSettingsPage.tsx';

const EMPTY_OPTIONS: FilterOptions = {
  states: [],
  centres: [],
  aeMembers: [],
  trainers: [],
  programs: [],
  observationTypes: [],
};

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [dashboardFilters, setDashboardFilters] = useState<GlobalFilters>(EMPTY_FILTERS);
  const [aeFilters, setAeFilters] = useState<GlobalFilters>(EMPTY_FILTERS);
  const [trainerFilters, setTrainerFilters] = useState<GlobalFilters>(EMPTY_FILTERS);
  const [drillCentreCode, setDrillCentreCode] = useState<string>('');
  const [filterOptions, setFilterOptions] = useState<FilterOptions>(EMPTY_OPTIONS);
  const [initializing, setInitializing] = useState(true);

  const checkAuthStatus = async () => {
    const retryDelays = [0, 800, 1600];
    let lastError: unknown = null;

    try {
      for (let attempt = 0; attempt < retryDelays.length; attempt++) {
        if (retryDelays[attempt] > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
        }
        try {
          const status = await apiFetch<AuthStatusResponse>('/api/auth/status');
          setAuthStatus(status);
          return;
        } catch (err) {
          lastError = err;
        }
      }

      const detail = lastError instanceof Error ? lastError.message : '';
      setAuthStatus({
        mysqlConfigured: false,
        mysqlConnected: false,
        mysqlError: detail
          ? `Unable to reach backend API server (${detail}).`
          : 'Unable to reach backend API server.',
        hasAdminUser: false,
        bootstrapPasscodeConfigured: false,
      });
    } finally {
      setInitializing(false);
    }
  };

  const loadFilterOptions = async () => {
    try {
      const opts = await apiFetch<FilterOptions>('/api/filters/options');
      setFilterOptions(opts);
    } catch {
      // ignore if empty
    }
  };

  useEffect(() => {
    checkAuthStatus();
  }, []);

  useEffect(() => {
    if (user) {
      loadFilterOptions();
    }
  }, [user]);

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setActiveSection('dashboard');
    setDashboardFilters(EMPTY_FILTERS);
    setAeFilters(EMPTY_FILTERS);
    setTrainerFilters(EMPTY_FILTERS);
    setDrillCentreCode('');
    await checkAuthStatus();
  };

  if (initializing) {
    return (
      <div className="min-h-screen bg-[#F5F7F8] flex flex-col items-center justify-center gap-4 px-4">
        <DblLensLogo variant="light" size="lg" subtitle="DBL & Task Management · Anudip Foundation" />
        <p className="text-xs font-medium text-slate-500">Loading DBL Lens workspace...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        authStatus={authStatus}
        onRefreshStatus={checkAuthStatus}
        onAuthenticated={(u) => setUser(u)}
      />
    );
  }

  const isAeMember = user.role === 'AE_MEMBER';
  const aeAllowedSections: NavSection[] = ['dashboard', 'task-management', 'ae-members', 'trainers'];
  const effectiveSection: NavSection =
    isAeMember && !aeAllowedSections.includes(activeSection) ? 'dashboard' : activeSection;

  return (
    <Layout
      user={user}
      activeSection={effectiveSection}
      onSelectSection={(next) => {
        if (isAeMember && !aeAllowedSections.includes(next)) return;
        if (next !== 'observations') setDrillCentreCode('');
        setActiveSection(next);
      }}
      onLogout={handleLogout}
    >
      {effectiveSection === 'dashboard' && (
        <DashboardPage
          user={user}
          filters={dashboardFilters}
          onUpdateFilters={setDashboardFilters}
          onNavigate={setActiveSection}
          canUpload={!isAeMember}
        />
      )}
      {!isAeMember && effectiveSection === 'uploads' && (
        <UploadDataPage user={user} onDataMutated={loadFilterOptions} />
      )}
      {!isAeMember && effectiveSection === 'observations' && (
        <ObservationsPage
          user={user}
          filters={drillCentreCode ? { ...EMPTY_FILTERS, centreCode: drillCentreCode } : EMPTY_FILTERS}
          onClearCentreFilter={() => setDrillCentreCode('')}
        />
      )}
      {effectiveSection === 'task-management' && <TaskManagementPage user={user} />}
      {effectiveSection === 'ae-members' && (
        <AePerformancePage
          user={user}
          filters={aeFilters}
          filterOptions={filterOptions}
          onUpdateFilters={setAeFilters}
        />
      )}
      {effectiveSection === 'trainers' && (
        <TrainerReportPage
          user={user}
          filters={trainerFilters}
          filterOptions={filterOptions}
          onUpdateFilters={setTrainerFilters}
        />
      )}
      {!isAeMember && effectiveSection === 'sessions' && <SessionMonitoringPage filters={EMPTY_FILTERS} />}
      {!isAeMember && effectiveSection === 'centre-state' && (
        <CentreStateAnalyticsPage
          filters={EMPTY_FILTERS}
          onDrillToCentreObservations={(centreCode) => {
            setDrillCentreCode(centreCode);
            setActiveSection('observations');
          }}
        />
      )}
      {!isAeMember && effectiveSection === 'exceptions' && (
        <ExceptionsPage user={user} onDataMutated={loadFilterOptions} />
      )}
      {!isAeMember && effectiveSection === 'reports' && <ReportsPage filters={EMPTY_FILTERS} />}
      {effectiveSection === 'users' && user.role === 'ADMIN' && <UserManagementPage />}
      {!isAeMember && effectiveSection === 'settings' && (
        <SystemSettingsPage user={user} onDataMutated={loadFilterOptions} />
      )}
    </Layout>
  );
}
