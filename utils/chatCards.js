// utils/chatCards.js
// Image cards for chat levels (same night-café look as the staff bot's cards):
//   levelCard({ name, avatarUrl, level, xpInto, xpNeeded, rank, streak, bestStreak, messages })
//   topChatterCard({ weekLabel, top: [{ name, avatarUrl, count }], totalMessages, chatters })
// Both return a PNG Buffer, or null if something goes wrong (callers then just skip the image).

const path = require('path');
let canvasLib = null;
function lib() {
  if (canvasLib !== null) return canvasLib;
  try {
    canvasLib = require('canvas');
    const dir = path.join(__dirname, '..', 'assets');
    try { canvasLib.registerFont(path.join(dir, 'font-bold.ttf'), { family: 'KaviaFont', weight: 'bold' }); } catch {}
    try { canvasLib.registerFont(path.join(dir, 'font-regular.ttf'), { family: 'KaviaFontReg' }); } catch {}
  } catch (err) {
    console.error('[chat cards] canvas not available:', err.message);
    canvasLib = false;
  }
  return canvasLib;
}

async function loadAvatar(url) {
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await lib().loadImage(Buffer.from(await res.arrayBuffer()));
  } catch { return null; }
}

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

async function base(W, H) {
  const { createCanvas, loadImage } = lib();
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  try {
    const bg = await loadImage(path.join(__dirname, '..', 'assets', 'card-bg.png'));
    const s = Math.max(W / bg.width, H / bg.height);
    ctx.drawImage(bg, (W - bg.width * s) / 2, (H - bg.height * s) / 2, bg.width * s, bg.height * s);
    const small = createCanvas(Math.ceil(W / 5), Math.ceil(H / 5));
    small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
    ctx.drawImage(small, 0, 0, W, H);
  } catch {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#1b1040'); g.addColorStop(1, '#0b0620');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  ctx.fillStyle = 'rgba(8,4,22,0.58)'; ctx.fillRect(0, 0, W, H);
  const rad = ctx.createRadialGradient(W / 2, H / 2, H * 0.2, W / 2, H / 2, W * 0.7);
  rad.addColorStop(0, 'rgba(8,4,22,0)'); rad.addColorStop(1, 'rgba(8,4,22,0.6)');
  ctx.fillStyle = rad; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgb(235,65,185)'; ctx.fillRect(0, 0, W, 3);
  let g = ctx.createLinearGradient(0, 3, 0, 26); g.addColorStop(0, 'rgba(235,65,185,0.45)'); g.addColorStop(1, 'rgba(235,65,185,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 3, W, 23);
  ctx.fillStyle = 'rgb(100,118,255)'; ctx.fillRect(0, H - 3, W, 3);
  g = ctx.createLinearGradient(0, H - 24, 0, H - 3); g.addColorStop(0, 'rgba(100,118,255,0)'); g.addColorStop(1, 'rgba(100,118,255,0.45)');
  ctx.fillStyle = g; ctx.fillRect(0, H - 24, W, 21);
  return { canvas, ctx };
}

function neon(ctx, text, x, y, size, align = 'center') {
  ctx.save();
  ctx.font = `bold ${size}px KaviaFont`; ctx.textAlign = align;
  ctx.fillStyle = 'rgba(5,3,15,0.9)'; ctx.fillText(text, x + 3, y + 4);
  ctx.shadowColor = 'rgba(60,70,220,0.75)'; ctx.shadowBlur = 24; ctx.fillStyle = 'rgba(60,70,220,0.6)'; ctx.fillText(text, x, y);
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgb(155,165,255)'; ctx.fillText(text, x, y);
  ctx.fillStyle = 'rgb(232,228,255)'; ctx.fillText(text, x - 1, y - 1);
  ctx.restore();
}
function sub(ctx, text, x, y, W, size = 15) {
  ctx.save();
  const spaced = text.toUpperCase().split('').join(' ');
  ctx.font = `bold ${size}px KaviaFont`; ctx.textAlign = 'center';
  ctx.fillStyle = 'rgb(240,150,220)'; ctx.fillText(spaced, x, y);
  const w = ctx.measureText(spaced).width;
  ctx.strokeStyle = 'rgba(200,70,160,0.9)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(60, y - size / 3); ctx.lineTo(x - w / 2 - 18, y - size / 3);
  ctx.moveTo(x + w / 2 + 18, y - size / 3); ctx.lineTo(W - 60, y - size / 3); ctx.stroke();
  ctx.restore();
}
function fit(ctx, text, maxW, size, weight = 'bold', family = 'KaviaFont', min = 12) {
  let s = size; ctx.font = `${weight} ${s}px ${family}`;
  while (ctx.measureText(text).width > maxW && s > min) { s--; ctx.font = `${weight} ${s}px ${family}`; }
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text; while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  return t + '…';
}
function txt(ctx, text, x, y, color) {
  ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = 8; ctx.fillStyle = color; ctx.fillText(text, x, y); ctx.restore();
}
function avatar(ctx, img, cx, cy, r, ring, label) {
  ctx.save(); ctx.shadowColor = ring; ctx.shadowBlur = 22;
  ctx.beginPath(); ctx.arc(cx, cy, r + 5, 0, Math.PI * 2); ctx.fillStyle = ring; ctx.fill(); ctx.restore();
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.closePath(); ctx.clip();
  if (img) ctx.drawImage(img, cx - r, cy - r, r * 2, r * 2);
  else {
    ctx.fillStyle = '#2a1c55'; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    ctx.fillStyle = '#e8e4ff'; ctx.font = `bold ${Math.round(r * 0.9)}px KaviaFont`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(label || '?').slice(0, 1).toUpperCase(), cx, cy + 2);
  }
  ctx.restore();
}
function pill(ctx, x, y, w, h, stroke, text) {
  ctx.save(); rr(ctx, x, y, w, h, h / 2); ctx.fillStyle = 'rgba(20,12,50,0.8)'; ctx.fill();
  ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.font = 'bold 15px KaviaFontReg'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = 'rgb(230,228,255)';
  ctx.fillText(text, x + w / 2, y + h / 2 + 1); ctx.restore();
}
function pillRow(ctx, texts, y, W) {
  ctx.font = 'bold 15px KaviaFontReg';
  const ws = texts.map(t => ctx.measureText(t).width + 32);
  let x = (W - (ws.reduce((a, b) => a + b, 0) + 12 * (texts.length - 1))) / 2;
  texts.forEach((t, i) => { pill(ctx, x, y, ws[i], 30, i % 2 ? 'rgba(100,118,255,0.85)' : 'rgba(235,65,185,0.85)', t); x += ws[i] + 12; });
}

// ── /level card ──
async function levelCard(p) {
  try {
    if (!lib()) return null;
    const W = 900, H = 300;
    const { canvas, ctx } = await base(W, H);
    const img = await loadAvatar(p.avatarUrl);
    avatar(ctx, img, 150, 150, 92, 'rgb(235,65,185)', p.name);

    const X = 285, RW = W - X - 50;
    ctx.textAlign = 'left';
    const name = fit(ctx, p.name, RW - 170, 36);
    txt(ctx, name, X, 92, 'rgb(242,240,255)');
    ctx.textAlign = 'right'; ctx.font = 'bold 20px KaviaFont';
    txt(ctx, p.rank ? `RANK #${p.rank}` : 'UNRANKED', W - 50, 92, 'rgb(240,150,220)');

    // level badge
    ctx.textAlign = 'left';
    neon(ctx, `LEVEL ${p.level}`, X, 145, 40, 'left');

    // XP bar
    const by = 172, bh = 28;
    ctx.save(); rr(ctx, X, by, RW, bh, bh / 2); ctx.fillStyle = 'rgba(20,12,50,0.85)'; ctx.fill();
    ctx.strokeStyle = 'rgba(155,165,255,0.6)'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore();
    const pct = Math.max(0, Math.min(1, p.xpNeeded ? p.xpInto / p.xpNeeded : 0));
    if (pct > 0) {
      ctx.save(); rr(ctx, X, by, Math.max(bh, RW * pct), bh, bh / 2); ctx.clip();
      const g = ctx.createLinearGradient(X, 0, X + RW, 0); g.addColorStop(0, 'rgb(235,65,185)'); g.addColorStop(1, 'rgb(100,118,255)');
      ctx.fillStyle = g; ctx.fillRect(X, by, RW, bh); ctx.restore();
    }
    ctx.font = 'bold 15px KaviaFontReg'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    txt(ctx, `${p.xpInto.toLocaleString()} / ${p.xpNeeded.toLocaleString()} XP`, X + RW / 2, by + bh / 2 + 1, 'rgb(245,243,255)');
    ctx.textBaseline = 'alphabetic';

    // stat pills
    const stats = [`Streak: ${p.streak} day${p.streak === 1 ? '' : 's'}`, `Best: ${p.bestStreak}`, `Messages: ${p.messages.toLocaleString()}`];
    ctx.font = 'bold 15px KaviaFontReg';
    let x = X;
    for (const [i, s] of stats.entries()) {
      const w = ctx.measureText(s).width + 30;
      pill(ctx, x, 222, w, 32, i % 2 ? 'rgba(100,118,255,0.85)' : 'rgba(235,65,185,0.85)', s);
      x += w + 10;
    }
    return canvas.toBuffer('image/png');
  } catch (err) { console.error('[chat cards] level card failed:', err.message); return null; }
}

// ── 💬 Weekly Top Chatter card (podium) ──
async function topChatterCard({ weekLabel, top = [], totalMessages = 0, chatters = 0 }) {
  try {
    if (!lib()) return null;
    const W = 960, H = 500;
    const { canvas, ctx } = await base(W, H);
    neon(ctx, 'KAVIA CAFÉ', W / 2, 68, 48);
    sub(ctx, 'top chatters of the week', W / 2, 98, W);
    if (weekLabel) { ctx.font = '15px KaviaFontReg'; ctx.textAlign = 'center'; txt(ctx, weekLabel, W / 2, 124, 'rgb(200,200,235)'); }

    const M = [
      { ring: 'rgb(255,205,80)', label: '1ST', r: 66, x: W / 2, y: 228, h: 74 },
      { ring: 'rgb(205,215,235)', label: '2ND', r: 52, x: W / 2 - 250, y: 250, h: 54 },
      { ring: 'rgb(222,150,95)', label: '3RD', r: 52, x: W / 2 + 250, y: 250, h: 54 },
    ];
    const imgs = await Promise.all(top.slice(0, 3).map(t => loadAvatar(t.avatarUrl)));
    if (!top.length) { ctx.font = 'bold 24px KaviaFont'; ctx.textAlign = 'center'; txt(ctx, 'Nobody chatted this week…', W / 2, 250, 'rgb(230,228,255)'); }
    top.slice(0, 3).forEach((t, i) => {
      const m = M[i], bw = i === 0 ? 210 : 180, by = m.y + m.r + 54;
      const g = ctx.createLinearGradient(0, by, 0, by + m.h); g.addColorStop(0, 'rgba(60,40,130,0.85)'); g.addColorStop(1, 'rgba(25,15,60,0.4)');
      ctx.save(); ctx.beginPath();
      ctx.moveTo(m.x - bw / 2, by + m.h); ctx.lineTo(m.x - bw / 2, by + 10); ctx.arcTo(m.x - bw / 2, by, m.x - bw / 2 + 10, by, 10);
      ctx.lineTo(m.x + bw / 2 - 10, by); ctx.arcTo(m.x + bw / 2, by, m.x + bw / 2, by + 10, 10); ctx.lineTo(m.x + bw / 2, by + m.h); ctx.closePath();
      ctx.fillStyle = g; ctx.fill(); ctx.globalAlpha = 0.6; ctx.strokeStyle = m.ring; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore();
      ctx.font = 'bold 22px KaviaFont'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      txt(ctx, m.label, m.x, by + m.h / 2, m.ring); ctx.textBaseline = 'alphabetic';
      avatar(ctx, imgs[i], m.x, m.y, m.r, m.ring, t.name);
      ctx.textAlign = 'center';
      txt(ctx, fit(ctx, t.name, 230, i === 0 ? 26 : 21), m.x, m.y + m.r + 28, 'rgb(242,240,255)');
      ctx.font = '15px KaviaFontReg';
      txt(ctx, `${Number(t.count).toLocaleString()} messages`, m.x, m.y + m.r + 47, 'rgb(240,150,220)');
    });
    pillRow(ctx, [`Messages this week: ${totalMessages.toLocaleString()}`, `People chatting: ${chatters}`], H - 52, W);
    return canvas.toBuffer('image/png');
  } catch (err) { console.error('[chat cards] top chatter card failed:', err.message); return null; }
}

module.exports = { levelCard, topChatterCard };
