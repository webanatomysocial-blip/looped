import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { authApi } from '../services/api';
import Knot from '../components/Brand/Knot';
import '../css/pages/Login.css';


export default function Login() {
  const { user, login } = useAuth();
  const [email, setEmail]       = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  // "Forgot password?" — email a one-time reset link
  const [mode, setMode] = useState<'login' | 'forgot'>('login');
  const [resetMsg, setResetMsg] = useState('');

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setResetMsg(''); setLoading(true);
    try {
      const r = await authApi.forgotPassword(email);
      setResetMsg(r.data?.message || 'If an account exists for that email, a reset link has been sent.');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not send the reset link. Try again.');
    } finally { setLoading(false); }
  };
  const [error, setError]       = useState('');
  const [loading, setLoading]   = useState(false);

  // Back to where they came from (e.g. a shared ticket), same site only: "/x" but never "//other.site"
  const next = new URLSearchParams(window.location.search).get('next');
  const safeNext = next && /^\/(?!\/)/.test(next) && !next.includes('\\') ? next : null;
  if (user) return <Navigate to={safeNext ?? (user.role === 'client' ? '/projects' : '/dashboard')} replace />;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(email, password);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Invalid credentials');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page login-split">
      <div className="login-art">
        <div className="login-brand"><Knot size={48} /> Loooped</div>
        <Knot className="login-art__knot" size="100%" colors={['#ffdd00', '#fff', '#878787']} draw tickets={5} />
        <h1>Keep every ticket in the loop.</h1>
      </div>
      <div className="login-card">
        <div className="login-panel">
          <h2>{mode === 'login' ? 'Welcome back' : 'Reset your password'}</h2>
          <p style={{ fontSize: 13, color: 'var(--ink-muted)', marginBottom: 24 }}>{mode === 'login' ? 'Sign in to your workspace' : "Enter your account email and we'll send you a reset link."}</p>

          {error && <div className="modal-error" style={{ marginBottom: 16 }}>{error}</div>}

          {mode === 'forgot' ? (
            <form onSubmit={handleForgot} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {resetMsg && <div role="status" style={{ fontSize: 13, color: '#1f7a4d', background: 'rgba(31,122,77,0.1)', border: '1px solid rgba(31,122,77,0.3)', borderRadius: 12, padding: '10px 12px' }}>{resetMsg} Check your inbox (and spam folder).</div>}
              <div>
                <label className="form-label" htmlFor="forgot-email">Email</label>
                <input id="forgot-email" type="email" className="form-input" placeholder="you@agency.com" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
              </div>
              <div style={{ paddingTop: 4 }}>
                <button type="submit" disabled={loading} className="login-submit">{loading ? 'Sending…' : 'Send reset link'}</button>
              </div>
              <button type="button" onClick={() => { setMode('login'); setError(''); setResetMsg(''); }}
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--ink-muted)', fontWeight: 600 }}>
                ← Back to sign in
              </button>
            </form>
          ) : (
          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <label className="form-label">Email</label>
              <input
                type="email"
                className="form-input"
                placeholder="you@agency.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoFocus
              />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <label className="form-label" htmlFor="login-password">Password</label>
                <button type="button" onClick={() => { setMode('forgot'); setError(''); setResetMsg(''); }}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, color: 'var(--accent, #000)', padding: 0 }}>
                  Forgot password?
                </button>
              </div>
              <div style={{ position: 'relative' }}>
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  className="form-input"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  style={{ paddingRight: 44 }}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  title={showPassword ? 'Hide password' : 'Show password'}
                  style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', borderRadius: 8, cursor: 'pointer', color: 'var(--ink-muted)', padding: 0 }}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>
            <div style={{ paddingTop: 4 }}>
              <button type="submit" disabled={loading} className="login-submit">
                {loading ? 'Signing in…' : 'Sign in'}
              </button>
            </div>
          </form>
          )}


        </div>
      </div>
    </div>
  );
}
