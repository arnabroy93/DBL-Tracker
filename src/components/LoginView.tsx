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

interface LatticeVertex {
  baseX: number;
  baseY: number;
  x: number;
  y: number;
  phase: number;
  speed: number;
  ampX: number;
  ampY: number;
  isAmber: boolean;
}

interface FloatingPolygon {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  sides: 3 | 4 | 6 | 8;
  angle: number;
  spin: number;
  isAmber: boolean;
  depth: number;
  innerRing: boolean;
}

function drawRegularPolygon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  sides: number,
  rotation: number
) {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const theta = rotation + (i * Math.PI * 2) / sides;
    const px = cx + Math.cos(theta) * radius;
    const py = cy + Math.sin(theta) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function LiveAnimatedBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointerRef = useRef<{
    x: number;
    y: number;
    smoothX: number;
    smoothY: number;
    active: boolean;
  }>({
    x: 0,
    y: 0,
    smoothX: 0,
    smoothY: 0,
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
    let cols = 0;
    let rows = 0;
    let grid: LatticeVertex[] = [];
    let polygons: FloatingPolygon[] = [];
    const startTime = performance.now();

    const initScene = () => {
      // Structured staggered triangular geometric lattice
      const spacingX = width < 640 ? 96 : 124;
      const spacingY = Math.round(spacingX * 0.866);
      cols = Math.ceil(width / spacingX) + 3;
      rows = Math.ceil(height / spacingY) + 3;
      grid = [];

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const offsetX = r % 2 === 1 ? spacingX * 0.5 : 0;
          const baseX = (c - 1) * spacingX + offsetX;
          const baseY = (r - 1) * spacingY;
          const idx = r * cols + c;
          grid.push({
            baseX,
            baseY,
            x: baseX,
            y: baseY,
            phase: (c * 0.65 + r * 0.92) % (Math.PI * 2),
            speed: 0.45 + ((idx % 5) * 0.08),
            ampX: 12 + (idx % 4) * 3.5,
            ampY: 10 + ((idx + 2) % 4) * 3.5,
            isAmber: (c * 7 + r * 11) % 13 === 0,
          });
        }
      }

      // Elegant floating wireframe polygons across depth layers
      const polyCount = width < 640 ? 8 : 14;
      const sideChoices: Array<3 | 4 | 6 | 8> = [6, 4, 3, 6, 8, 4];
      polygons = Array.from({ length: polyCount }, (_, i) => ({
        x: ((i + 0.35) / polyCount) * width + (Math.random() - 0.5) * 120,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.22,
        vy: -0.1 - Math.random() * 0.16,
        radius: 22 + (i % 5) * 16,
        sides: sideChoices[i % sideChoices.length],
        angle: Math.random() * Math.PI * 2,
        spin: (i % 2 === 0 ? 1 : -1) * (0.0014 + (i % 4) * 0.0005),
        isAmber: i % 4 === 1,
        depth: 0.45 + (i % 4) * 0.22,
        innerRing: i % 3 === 0,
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
      pointerRef.current.smoothX = width * 0.5;
      pointerRef.current.smoothY = height * 0.5;
      initScene();
    };

    const drawTriangleFacet = (a: LatticeVertex, b: LatticeVertex, c: LatticeVertex, tSec: number, px: number, py: number, pointerActive: boolean) => {
      const cx = (a.x + b.x + c.x) / 3;
      const cy = (a.y + b.y + c.y) / 3;

      // Diagonal architectural light wave across the lattice
      const wave = Math.sin(cx * 0.0045 + cy * 0.0038 - tSec * 0.65);
      let highlight = Math.max(0, wave) * 0.036;
      let pointerBoost = 0;

      if (pointerActive) {
        const dist = Math.hypot(cx - px, cy - py);
        if (dist < 260) {
          pointerBoost = (1 - dist / 260) * 0.085;
        }
      }

      const fillAlpha = highlight + pointerBoost;
      const isWarmFacet = (a.isAmber || b.isAmber) && (wave > 0.35 || pointerBoost > 0.02);

      if (fillAlpha > 0.008) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineTo(c.x, c.y);
        ctx.closePath();
        ctx.fillStyle = isWarmFacet
          ? `rgba(251, 191, 36, ${fillAlpha * 0.55})`
          : `rgba(45, 212, 191, ${fillAlpha})`;
        ctx.fill();
      }

      const edgeAlpha = 0.045 + Math.max(0, wave) * 0.045 + pointerBoost * 1.6;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      ctx.closePath();
      ctx.strokeStyle = isWarmFacet
        ? `rgba(251, 191, 36, ${Math.min(0.32, edgeAlpha * 0.9)})`
        : `rgba(94, 234, 212, ${Math.min(0.28, edgeAlpha)})`;
      ctx.lineWidth = pointerBoost > 0.02 ? 1.05 : 0.75;
      ctx.stroke();
    };

    const drawFrame = (now: number) => {
      const tSec = prefersReducedMotion ? 0 : (now - startTime) * 0.001;
      ctx.clearRect(0, 0, width, height);

      // Smooth pointer tracking
      const ptr = pointerRef.current;
      const targetPx = ptr.active ? ptr.x : width * 0.5;
      const targetPy = ptr.active ? ptr.y : height * 0.5;
      ptr.smoothX += (targetPx - ptr.smoothX) * 0.06;
      ptr.smoothY += (targetPy - ptr.smoothY) * 0.06;

      const normOffsetX = (ptr.smoothX / Math.max(1, width) - 0.5) * 18;
      const normOffsetY = (ptr.smoothY / Math.max(1, height) - 0.5) * 18;

      // Update lattice vertex positions with harmonic geometric drift
      for (let i = 0; i < grid.length; i++) {
        const v = grid[i];
        if (!prefersReducedMotion) {
          const t = tSec * v.speed + v.phase;
          let vx = v.baseX + Math.sin(t) * v.ampX - normOffsetX * 0.5;
          let vy = v.baseY + Math.cos(t * 0.85) * v.ampY - normOffsetY * 0.5;

          if (ptr.active) {
            const dx = vx - ptr.smoothX;
            const dy = vy - ptr.smoothY;
            const d = Math.hypot(dx, dy);
            if (d > 1 && d < 210) {
              const push = (1 - d / 210) * 14;
              vx += (dx / d) * push;
              vy += (dy / d) * push;
            }
          }
          v.x = vx;
          v.y = vy;
        } else {
          v.x = v.baseX;
          v.y = v.baseY;
        }
      }

      // Draw faceted triangular geometric mesh
      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
          const i00 = r * cols + c;
          const i10 = r * cols + (c + 1);
          const i01 = (r + 1) * cols + c;
          const i11 = (r + 1) * cols + (c + 1);
          const v00 = grid[i00];
          const v10 = grid[i10];
          const v01 = grid[i01];
          const v11 = grid[i11];

          if (r % 2 === 0) {
            drawTriangleFacet(v00, v10, v01, tSec, ptr.smoothX, ptr.smoothY, ptr.active);
            drawTriangleFacet(v10, v11, v01, tSec, ptr.smoothX, ptr.smoothY, ptr.active);
          } else {
            drawTriangleFacet(v00, v10, v11, tSec, ptr.smoothX, ptr.smoothY, ptr.active);
            drawTriangleFacet(v00, v11, v01, tSec, ptr.smoothX, ptr.smoothY, ptr.active);
          }
        }
      }

      // Draw crisp diamond/circle geometric vertices on lattice intersections
      for (let i = 0; i < grid.length; i++) {
        const v = grid[i];
        const pulse = 0.3 + 0.25 * Math.sin(tSec * 1.4 + v.phase);
        if (v.isAmber) {
          ctx.save();
          ctx.translate(v.x, v.y);
          ctx.rotate(Math.PI / 4 + tSec * 0.25);
          ctx.fillStyle = `rgba(251, 191, 36, ${pulse + 0.15})`;
          ctx.fillRect(-2.1, -2.1, 4.2, 4.2);
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.arc(v.x, v.y, 1.5, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(153, 246, 228, ${pulse})`;
          ctx.fill();
        }
      }

      // Draw floating wireframe geometric prisms & aperture rings
      for (let i = 0; i < polygons.length; i++) {
        const p = polygons[i];
        if (!prefersReducedMotion) {
          p.x += p.vx;
          p.y += p.vy;
          p.angle += p.spin;
          if (p.y < -p.radius * 2) {
            p.y = height + p.radius * 2;
            p.x = Math.random() * width;
          }
          if (p.x < -p.radius * 2) p.x = width + p.radius * 2;
          if (p.x > width + p.radius * 2) p.x = -p.radius * 2;
        }

        const drawX = p.x - normOffsetX * p.depth;
        const drawY = p.y - normOffsetY * p.depth;
        const strokeCol = p.isAmber
          ? 'rgba(251, 191, 36, 0.22)'
          : 'rgba(94, 234, 212, 0.18)';
        const fillCol = p.isAmber
          ? 'rgba(251, 191, 36, 0.028)'
          : 'rgba(20, 184, 166, 0.032)';

        ctx.save();
        drawRegularPolygon(ctx, drawX, drawY, p.radius, p.sides, p.angle);
        ctx.fillStyle = fillCol;
        ctx.fill();
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 1.1;
        ctx.stroke();

        // Subtle inscribed secondary geometry for architectural depth
        if (p.innerRing) {
          ctx.beginPath();
          ctx.arc(drawX, drawY, p.radius * 0.56, p.angle, p.angle + Math.PI * 1.45);
          ctx.strokeStyle = p.isAmber
            ? 'rgba(251, 191, 36, 0.18)'
            : 'rgba(153, 246, 228, 0.16)';
          ctx.lineWidth = 0.9;
          ctx.stroke();
        } else {
          drawRegularPolygon(ctx, drawX, drawY, p.radius * 0.55, p.sides, -p.angle * 1.3);
          ctx.strokeStyle = p.isAmber
            ? 'rgba(251, 191, 36, 0.12)'
            : 'rgba(94, 234, 212, 0.11)';
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }
        ctx.restore();
      }

      if (!prefersReducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      pointerRef.current.x = e.clientX;
      pointerRef.current.y = e.clientY;
      pointerRef.current.active = true;
    };
    const handleMouseLeave = () => {
      pointerRef.current.active = false;
    };

    resize();
    drawFrame(performance.now());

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
    <div className="fixed inset-0 overflow-hidden pointer-events-none bg-[#041418]" aria-hidden="true">
      {/* Base deep teal architectural gradient */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(110% 90% at 15% 15%, #0D3A3E 0%, #072227 48%, #041317 100%)',
        }}
      />

      {/* Compositor-only drifting atmospheric light fields */}
      <div
        className="absolute -top-32 -left-24 w-[42rem] h-[42rem] rounded-full animate-dbl-drift-a"
        style={{
          background:
            'radial-gradient(circle, rgba(20, 184, 166, 0.22) 0%, rgba(15, 118, 110, 0.08) 48%, transparent 72%)',
        }}
      />
      <div
        className="absolute -bottom-40 right-[-8rem] w-[46rem] h-[46rem] rounded-full animate-dbl-drift-b"
        style={{
          background:
            'radial-gradient(circle, rgba(13, 148, 136, 0.2) 0%, rgba(17, 94, 89, 0.08) 52%, transparent 74%)',
        }}
      />
      <div
        className="absolute top-1/3 left-1/2 -translate-x-1/2 w-[34rem] h-[34rem] rounded-full animate-dbl-drift-c"
        style={{
          background:
            'radial-gradient(circle, rgba(245, 158, 11, 0.1) 0%, rgba(217, 119, 6, 0.03) 45%, transparent 70%)',
        }}
      />

      {/* Precision SVG geometric orbital aperture rings */}
      <svg
        viewBox="0 0 900 900"
        className="absolute -left-56 -top-48 w-[46rem] h-[46rem] opacity-25 animate-dbl-spin-slow"
        fill="none"
      >
        <circle cx="450" cy="450" r="390" stroke="#5EEAD4" strokeWidth="1" strokeDasharray="18 14" />
        <polygon
          points="450,90 761.8,270 761.8,630 450,810 138.2,630 138.2,270"
          stroke="#2DD4BF"
          strokeWidth="1"
          opacity="0.65"
        />
        <circle cx="450" cy="450" r="240" stroke="#FBBF24" strokeWidth="1" strokeDasharray="6 18" opacity="0.7" />
      </svg>

      <svg
        viewBox="0 0 800 800"
        className="absolute -right-52 -bottom-44 w-[42rem] h-[42rem] opacity-20 animate-dbl-spin-reverse"
        fill="none"
      >
        <circle cx="400" cy="400" r="340" stroke="#99F6E4" strokeWidth="1" strokeDasharray="24 12" />
        <rect
          x="160"
          y="160"
          width="480"
          height="480"
          stroke="#2DD4BF"
          strokeWidth="1"
          transform="rotate(45 400 400)"
          opacity="0.65"
        />
        <rect
          x="195"
          y="195"
          width="410"
          height="410"
          stroke="#FBBF24"
          strokeWidth="1"
          opacity="0.55"
        />
      </svg>

      {/* Live interactive faceted triangular lattice & floating wireframe prisms */}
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
