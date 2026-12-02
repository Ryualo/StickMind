export type ParticleKind = 'glow' | 'spark' | 'heart' | 'z' | 'ring' | 'shard' | 'smoke' | 'note';

interface Particle {
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  g: number;
  drag: number;
  rot: number;
  vr: number;
}

const spriteCache = new Map<string, HTMLCanvasElement>();
function glowSprite(color: string) {
  let c = spriteCache.get(color);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, '#ffffff');
  grd.addColorStop(0.18, color);
  grd.addColorStop(0.55, color + '55');
  grd.addColorStop(1, color + '00');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  spriteCache.set(color, c);
  return c;
}

export interface EmitOpts {
  kind?: ParticleKind;
  count?: number;
  color?: string | string[];
  speed?: number;
  spread?: number; // radians
  angle?: number;
  life?: number;
  size?: number;
  gravity?: number;
  drag?: number;
  jitter?: number; // spawn position jitter
}

const MAX = 900;

export class Particles {
  list: Particle[] = [];

  emit(x: number, y: number, o: EmitOpts = {}) {
    const n = o.count ?? 10;
    for (let i = 0; i < n && this.list.length < MAX; i++) {
      const a = (o.angle ?? -Math.PI / 2) + (Math.random() - 0.5) * (o.spread ?? Math.PI * 2);
      const sp = (o.speed ?? 120) * (0.4 + Math.random() * 0.8);
      const cols = Array.isArray(o.color) ? o.color : [o.color ?? '#a78bfa'];
      const life = (o.life ?? 0.9) * (0.6 + Math.random() * 0.6);
      const j = o.jitter ?? 0;
      this.list.push({
        kind: o.kind ?? 'glow',
        x: x + (Math.random() - 0.5) * j,
        y: y + (Math.random() - 0.5) * j,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life,
        max: life,
        size: (o.size ?? 8) * (0.6 + Math.random() * 0.8),
        color: cols[(Math.random() * cols.length) | 0],
        g: o.gravity ?? 0,
        drag: o.drag ?? 1.5,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 6,
      });
    }
  }

  ring(x: number, y: number, color: string, size = 60, life = 0.6) {
    this.list.push({ kind: 'ring', x, y, vx: 0, vy: 0, life, max: life, size, color, g: 0, drag: 0, rot: 0, vr: 0 });
  }

  update(dt: number) {
    const l = this.list;
    let w = 0;
    for (let i = 0; i < l.length; i++) {
      const p = l[i];
      p.life -= dt;
      if (p.life <= 0) continue;
      const d = Math.exp(-p.drag * dt);
      p.vx *= d;
      p.vy = p.vy * d + p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      l[w++] = p;
    }
    l.length = w;
  }

  render(ctx: CanvasRenderingContext2D) {
    for (const p of this.list) {
      const t = p.life / p.max; // 1 → 0
      switch (p.kind) {
        case 'glow': {
          const s = p.size * (0.5 + t * 0.8);
          ctx.globalAlpha = Math.min(1, t * 1.4);
          ctx.drawImage(glowSprite(p.color), p.x - s, p.y - s, s * 2, s * 2);
          break;
        }
        case 'smoke': {
          const s = p.size * (1.6 - t);
          ctx.globalAlpha = t * 0.35;
          ctx.drawImage(glowSprite(p.color), p.x - s, p.y - s, s * 2, s * 2);
          break;
        }
        case 'spark':
        case 'shard': {
          ctx.globalAlpha = t;
          ctx.strokeStyle = p.color;
          ctx.lineWidth = p.kind === 'shard' ? 2.2 : 1.6;
          ctx.lineCap = 'round';
          ctx.beginPath();
          if (p.kind === 'spark') {
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p.x - p.vx * 0.04, p.y - p.vy * 0.04);
          } else {
            const c = Math.cos(p.rot) * p.size * 0.5,
              s = Math.sin(p.rot) * p.size * 0.5;
            ctx.moveTo(p.x - c, p.y - s);
            ctx.lineTo(p.x + c, p.y + s);
          }
          ctx.stroke();
          break;
        }
        case 'ring': {
          const r = p.size * (1 - t * t) + 4;
          ctx.globalAlpha = t * 0.9;
          ctx.strokeStyle = p.color;
          ctx.lineWidth = 2 + t * 4;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.stroke();
          break;
        }
        case 'heart':
        case 'z':
        case 'note': {
          ctx.globalAlpha = Math.min(1, t * 2);
          ctx.fillStyle = p.color;
          ctx.font = `${Math.round(p.size)}px Caveat, cursive`;
          ctx.textAlign = 'center';
          ctx.fillText(p.kind === 'heart' ? '♥' : p.kind === 'z' ? 'z' : '♪', p.x, p.y);
          break;
        }
      }
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'start';
  }
}
