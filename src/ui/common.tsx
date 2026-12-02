import type { CSSProperties, ReactNode } from 'react';
import { Dumbbell, Eye, Feather, Flame, Ghost, Heart, Moon, Orbit, PenLine, Shield, Snowflake, Sparkles, TriangleAlert, Wand2, Wind, Zap } from 'lucide-react';
import type { AbilityId } from '../engine/types';

export function Range({ value, min, max, step = 1, onChange, label }: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; label?: string }) {
  const p = ((value - min) / (max - min)) * 100;
  return <input type="range" aria-label={label} min={min} max={max} step={step} value={value} style={{ '--p': `${p}%` } as CSSProperties} onChange={(e) => onChange(parseFloat(e.target.value))} />;
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button className={`toggle ${on ? 'on' : ''}`} role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} />;
}

export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <defs>
        <radialGradient id="lg" cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor="#fff" />
          <stop offset="0.6" stopColor="#e9d5ff" />
          <stop offset="1" stopColor="#a78bfa" />
        </radialGradient>
      </defs>
      <path d="M32 4 C34.5 22 42 29.5 60 32 C42 34.5 34.5 42 32 60 C29.5 42 22 34.5 4 32 C22 29.5 29.5 22 32 4Z" fill="url(#lg)" />
      <path d="M52 6 C52.6 10 54 11.4 58 12 C54 12.6 52.6 14 52 18 C51.4 14 50 12.6 46 12 C50 11.4 51.4 10 52 6Z" fill="#ddd6fe" />
    </svg>
  );
}

export const ABILITY_ICON: Record<AbilityId, (p: { size?: number }) => ReactNode> = {
  flight: (p) => <Feather size={p.size ?? 17} />,
  teleport: (p) => <Wand2 size={p.size ?? 17} />,
  energyBlast: (p) => <Zap size={p.size ?? 17} />,
  superSpeed: (p) => <Wind size={p.size ?? 17} />,
  superStrength: (p) => <Dumbbell size={p.size ?? 17} />,
  shield: (p) => <Shield size={p.size ?? 17} />,
  fire: (p) => <Flame size={p.size ?? 17} />,
  ice: (p) => <Snowflake size={p.size ?? 17} />,
  gravity: (p) => <Orbit size={p.size ?? 17} />,
  invisibility: (p) => <Ghost size={p.size ?? 17} />,
};

export function MemIcon({ kind, size = 16 }: { kind: string; size?: number }) {
  switch (kind) {
    case 'heart':
      return <Heart size={size} />;
    case 'bolt':
      return <Zap size={size} />;
    case 'eye':
      return <Eye size={size} />;
    case 'brush':
      return <PenLine size={size} />;
    case 'moon':
      return <Moon size={size} />;
    case 'alert':
      return <TriangleAlert size={size} />;
    default:
      return <Sparkles size={size} />;
  }
}

export function timeAgo(t: number) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
