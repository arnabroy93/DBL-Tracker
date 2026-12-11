import React, { useEffect, useRef, useState } from 'react';
import { Database, Lock, RefreshCw, ShieldCheck, AlertCircle, Eye, EyeOff } from 'lucide-react';
import { AuthStatusResponse, AuthUser } from '../types/index.ts';
import { apiFetch, setAuthToken } from '../lib/api.ts';
import { DblLensLogo } from './DblLensLogo.tsx';

interface LoginViewProps {
  authStatus: AuthStatusResponse | null;
  onRefreshStatus: () => Promise<void>;
  onAuthenticated: (user: AuthUser) => void;
}

interface NetworkNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  isAccent: boolean;
}

function LiveAnimatedBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointerRef = useRef<{ x: number; y: number; active: boolean }>({
    x: 0,
    y: 0,
    active: false,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId = 0;
    let nodes: NetworkNode[] = [];

    const initNodes = () => {
      const area = width * height;
      const targetCount = Math.min(68, Math.max(28, Math.round(area / 24000)));
      nodes = Array.from({ length: targetCount }, (_, idx) => ({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.42,
        vy: (Math.random() - 0.5) * 0.42,
        r: idx % 7 === 0 ? 2.6 : 1.7,
        isAccent: idx % 7 === 0,
      }));
    };

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      initNodes();
    };

    const drawFrame = () => {
      ctx.clearRect(0, 0, width, height);

      // Subtle architectural grid lines
      ctx.strokeStyle = 'rgba(94, 234, 212, 0.04)';
      ctx.lineWidth = 1;
      const gridStep = 72;
      for (let gx = 0; gx < width; gx += gridStep) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, height);
        ctx.stroke();
      }
      for (let gy = 0; gy < height; gy += gridStep) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(width, gy);
        ctx.stroke();
      }

      const maxDist = 155;
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        if (!prefersReducedMotion) {
          a.x += a.vx;
          a.y += a.vy;
          if (a.x < -20) a.x = width + 20;
          if (a.x > width + 20) a.x = -20;
          if (a.y < -20) a.y = height + 20;
          if (a.y > height + 20) a.y = -20;

          if (pointerRef.current.active) {
            const dx = pointerRef.current.x - a.x;
            const dy = pointerRef.current.y - a.y;
            const distSq = dx * dx + dy * dy;
            if (distSq > 900 && distSq < 38000) {
              a.x += dx * 0.0022;
              a.y += dy * 0.0022;
            }
          }
        }

        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dist = Math.hypot(dx, dy);
          if (dist < maxDist) {
            const alpha = (1 - dist / maxDist) * 0.24;
            ctx.strokeStyle =
              a.isAccent || b.isAccent
                ? `rgba(251, 191, 36, ${alpha * 0.72})`
                : `rgba(94, 234, 212, ${alpha})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }

      for (const node of nodes) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.r, 0, Math.PI * 2);
        ctx.fillStyle = node.isAccent
          ? 'rgba(251, 191, 36, 0.72)'
          : 'rgba(153, 246, 228, 0.65)';
        ctx.fill();
      }

      if (!prefersReducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY, active: true };
    };
    const handleMouseLeave = () => {
      pointerRef.current.active = false;
    };

    resize();
    drawFrame();

    window.addEventListener('resize', resize);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseleave', handleMouseLeave);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseleave', handleMouseLeave);
    };
  }, []);

  return (
    <div className="fixed inset-0 overflow-hidden pointer-events-none bg-[#05161A]" aria-hidden="true">
      {/* Base deep teal atmospheric gradient */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(110% 90% at 15% 15%, #0D3A3E 0%, #072227 48%, #041317 100%)',
        }}
      />

      {/* Compositor-only drifting radial light fields */}
      <div
        className="absolute -top-32 -left-24 w-[42rem] h-[42rem] rounded-full animate-dbl-drift-a"
        style={{
          background:
            'radial-gradient(circle, rgba(20, 184, 166, 0.24) 0%, rgba(15, 118, 110, 0.08) 48%, transparent 72%)',
        }}
      />
      <div
        className="absolute -bottom-40 right-[-8rem] w-[46rem] h-[46rem] rounded-full animate-dbl-drift-b"
        style={{
          background:
            'radial-gradient(circle, rgba(13, 148, 136, 0.22) 0%, rgba(17, 94, 89, 0.08) 52%, transparent 74%)',
        }}
      />
      <div
        className="absolute top-1/3 left-1/2 -translate-x-1/2 w-[34rem] h-[34rem] rounded-full animate-dbl-drift-c"
        style={{
          background:
            'radial-gradient(circle, rgba(245, 158, 11, 0.11) 0%, rgba(217, 119, 6, 0.03) 45%, transparent 70%)',
        }}
      />

      {/* Live interactive Discovery Network canvas */}
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />
    </div>
  );
}

export function LoginView({ authStatus, onRefreshStatus, onAuthenticated }: LoginViewProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [bootstrapPasscode, setBootstrapPasscode] = useState('');
  const [loading, setLoading] = useState(false);
  const [retryingStatus, setRetryingStatus] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isBootstrapMode = Boolean(authStatus?.mysqlConnected && !authStatus?.hasAdminUser);
  const mysqlReady = Boolean(authStatus?.mysqlConfigured && authStatus?.mysqlConnected);
  const isApiUnreachable = Boolean(
    authStatus?.mysqlError?.startsWith('Unable to reach backend API server')
  );

  const handleRetryStatus = async () => {
    setRetryingStatus(true);
    try {
      await onRefreshStatus();
    } finally {
      setRetryingStatus(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      if (isBootstrapMode) {
        const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/bootstrap-admin', {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim() || 'arnab.roy',
            email,
            password,
            bootstrapPasscode: bootstrapPasscode || undefined,
          }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } else {
        const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen w-full flex items-center justify-center px-4 py-8 sm:px-8 lg:px-12 overflow-x-hidden">
      <LiveAnimatedBackdrop />

      <div className="relative z-10 w-full max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
        {/* Left Editorial Brand Showcase */}
        <section className="lg:col-span-7 text-white space-y-7 py-2 lg:pr-6">
          <DblLensLogo
            variant="dark"
            size="lg"
            subtitle="DBL & Task Management · Anudip Foundation"
          />

          <div className="space-y-3.5 max-w-xl">
            <h1 className="text-3xl sm:text-4xl lg:text-[2.65rem] font-bold tracking-tight leading-[1.15] text-balance text-white">
              DBL Lens: Observation Intelligence &amp; Daily Task Management
            </h1>
            <p className="text-sm sm:text-base text-slate-200/85 leading-relaxed">
              Unified workspace for Anudip Foundation&apos;s Academic Excellence team — bringing together Discovery-Based Learning classroom evaluations, scheduled class verification, and daily AE task planning with Gmail completion reporting.
            </p>
          </div>

          <div className="max-w-xl grid grid-cols-1 sm:grid-cols-2 gap-x-8 divide-y sm:divide-y-0 border-y border-white/10">
            <div className="py-4 flex items-baseline gap-3.5 sm:border-b sm:border-white/10">
              <span className="font-mono text-xs text-amber-300/90 tabular-nums shrink-0">01.</span>
              <div>
                <div className="text-sm font-semibold text-white">DBL Observation Performance</div>
                <div className="text-xs text-slate-300/80 mt-1 leading-relaxed">
                  Track Pilot, Control, and Other batch observations with date-range targets and holiday exemptions.
                </div>
              </div>
            </div>
            <div className="py-4 flex items-baseline gap-3.5 sm:border-b sm:border-white/10">
              <span className="font-mono text-xs text-teal-300/90 tabular-nums shrink-0">02.</span>
              <div>
                <div className="text-sm font-semibold text-white">Daily Task Management</div>
                <div className="text-xs text-slate-300/80 mt-1 leading-relaxed">
                  Plan Observations, Backup Observations, Meetings, Trainings, and Interviews with time-conflict alerts.
                </div>
              </div>
            </div>
            <div className="py-4 flex items-baseline gap-3.5">
              <span className="font-mono text-xs text-teal-300/90 tabular-nums shrink-0">03.</span>
              <div>
                <div className="text-sm font-semibold text-white">Session &amp; Class Monitoring</div>
                <div className="text-xs text-slate-300/80 mt-1 leading-relaxed">
                  Reconcile scheduled trainer sessions with recorded DBL rubric observations across centres and states.
                </div>
              </div>
            </div>
            <div className="py-4 flex items-baseline gap-3.5">
              <span className="font-mono text-xs text-amber-300/90 tabular-nums shrink-0">04.</span>
              <div>
                <div className="text-sm font-semibold text-white">Gmail Thread Task Reports</div>
                <div className="text-xs text-slate-300/80 mt-1 leading-relaxed">
                  Send morning plans and same-thread Completion Replies with separated Additional Activity tables.
                </div>
              </div>
            </div>
          </div>

          <p className="text-xs text-slate-300/70">
            Anudip Foundation · DBL &amp; Task Intelligence Portal
          </p>
        </section>

        {/* Right Sign-In Card */}
        <section className="lg:col-span-5 w-full max-w-md mx-auto lg:ml-auto">
          <div className="bg-white/95 backdrop-blur-md border border-white/25 rounded-2xl shadow-2xl p-6 sm:p-8">
            <div className="pb-5 mb-6 border-b border-slate-200/80 flex items-center justify-between gap-4">
              <DblLensLogo variant="light" size="sm" subtitle="Academic Excellence & Task Portal" />
            </div>

            <div className="mb-5">
              <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                {isBootstrapMode ? 'Initialize Administrator Account' : 'Sign in to DBL Lens'}
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                {isBootstrapMode
                  ? 'Create the initial system administrator account to configure the portal.'
                  : 'Enter your Anudip Foundation credentials to access DBL analytics and Task Management.'}
              </p>
            </div>

            {!mysqlReady && isApiUnreachable && (
              <div className="mb-5 p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-sm space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-xs">Backend API Server Unreachable</p>
                    <p className="text-xs text-amber-800 mt-1">
                      {authStatus?.mysqlError ||
                        'The application could not reach the backend API server. If the server is starting up, click Retry Connection.'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={retryingStatus}
                  onClick={handleRetryStatus}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-800 hover:text-teal-900 disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${retryingStatus ? 'animate-spin' : ''}`} />
                  <span>{retryingStatus ? 'Checking Connection...' : 'Retry Connection'}</span>
                </button>
              </div>
            )}

            {!mysqlReady && !isApiUnreachable && (
              <div className="mb-5 p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-sm space-y-3">
                <div className="flex items-start gap-2.5">
                  <Database className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-xs">MySQL 8+ Connection Required</p>
                    <p className="text-xs text-amber-800 mt-1">
                      {authStatus?.mysqlError ||
                        'Configure your MySQL server credentials in environment variables to enable authentication.'}
                    </p>
                  </div>
                </div>
                <div className="bg-white/90 border border-amber-200 rounded-lg p-2.5 font-mono text-[11px] text-slate-700 space-y-0.5">
                  <div>MYSQL_HOST=your-mysql-host</div>
                  <div>MYSQL_PORT=3306</div>
                  <div>MYSQL_USER=your-mysql-user</div>
                  <div>MYSQL_PASSWORD=your-mysql-password</div>
                  <div>MYSQL_DATABASE=dbl_tracker</div>
                </div>
                <button
                  type="button"
                  disabled={retryingStatus}
                  onClick={handleRetryStatus}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-800 hover:text-teal-900 disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${retryingStatus ? 'animate-spin' : ''}`} />
                  <span>{retryingStatus ? 'Checking MySQL...' : 'Retry MySQL Connection'}</span>
                </button>
              </div>
            )}

            {mysqlReady && isBootstrapMode && (
              <div className="mb-5 p-3.5 rounded-xl bg-teal-50 border border-teal-200 text-teal-950 text-xs flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">First-Run Administrator Setup</p>
                  <p className="text-teal-800 mt-0.5">
                    MySQL 8+ ({authStatus?.mysqlVersion}) is connected. Claim administrator access below.
                  </p>
                </div>
              </div>
            )}

            {error && (
              <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {isBootstrapMode && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Administrator Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. arnab.roy"
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Work Email Address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@anudip.org"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={isBootstrapMode ? 'Minimum 8 characters' : 'Enter your password'}
                    className="w-full pl-3.5 pr-10 py-2.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {isBootstrapMode && authStatus?.bootstrapPasscodeConfigured && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Bootstrap Passcode
                  </label>
                  <input
                    type="password"
                    required
                    value={bootstrapPasscode}
                    onChange={(e) => setBootstrapPasscode(e.target.value)}
                    placeholder="Enter ADMIN_BOOTSTRAP_PASSCODE"
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={loading || !mysqlReady}
                className="w-full mt-2 py-2.5 px-4 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <Lock className="w-4 h-4" />
                <span>
                  {loading
                    ? 'Authenticating...'
                    : isBootstrapMode
                      ? 'Create Administrator & Enter Platform'
                      : 'Sign In to DBL Lens'}
                </span>
              </button>
            </form>
          </div>
        </section>
      </div>
    </div>
  );
}
