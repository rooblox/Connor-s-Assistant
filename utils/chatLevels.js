// utils/chatLevels.js
// Chat levels, daily streaks, the live leaderboard, the weekly Top Chatter card
// and the dead-chat detector. Everything is saved in MongoDB, so it survives restarts.
//
//  📈 Levels   — 15–25 XP per message, at most once a minute per person (no spam farming).
//                Level roles (set with /chatsetup levelrole) — only the highest one is kept.
//  🔥 Streaks  — chat at least once a day (New York time) to keep it going.
//  🏆 Board    — one live message in the leaderboard channel, refreshed every 10 minutes.
//  🎉 Shoutouts — level-ups (every 5 levels) and streak milestones are replied in the chat itself.
//  💬 Weekly   — Monday at noon (New York) the Top Chatters card for last week is posted.
//  💤 Revive   — if the chat channel is quiet for a while during the day, the bot posts a
//                question; the first 3 people to answer get bonus XP.
// Counting-channel messages don't count (the counting game has its own stats).

const { EmbedBuilder, AttachmentBuilder, ChannelType, PermissionFlagsBits } = require('discord.js');
const ChatProfile = require('../models/ChatProfile');
const GuildSettings = require('../models/GuildSettings');
const { topChatterCard } = require('./chatCards');

const TZ = 'America/New_York';
const XP_MIN = 15, XP_MAX = 25, XP_COOLDOWN_MS = 60_000;
const COUNT_COOLDOWN_MS = 10_000;          // weekly message counts: at most one every 10s
const STREAK_SHOUTOUTS = new Set([7, 14, 30, 50, 100, 150, 200, 365]);
const REVIVE_BONUS_XP = 25, REVIVE_BONUS_PEOPLE = 3, REVIVE_WINDOW_MS = 20 * 60_000;
const REVIVE_COOLDOWN_MS = 3 * 3600_000;   // at most one revive every 3 hours
const ACTIVE_HOURS = [10, 23];             // only revive between 10 AM and 11 PM New York

// ── Level maths ──
const xpToNext = level => 5 * level * level + 50 * level + 100;
function levelFromXp(xp) {
  let level = 0, left = xp;
  while (left >= xpToNext(level)) { left -= xpToNext(level); level++; }
  return { level, xpInto: left, xpNeeded: xpToNext(level) };
}

// ── Dates (New York) ──
function nyParts(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false, weekday: 'short' })
    .formatToParts(d).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, hour: +p.hour % 24, weekday: p.weekday };
}
const dayKey = (d = new Date()) => { const p = nyParts(d); return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; };
function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
function weekKey(d = new Date()) {
  const key = dayKey(d);
  const idx = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(nyParts(d).weekday);
  return addDays(key, -idx); // the Monday
}
const fmtDay = key => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); };

// ── Settings cache ──
const settingsCache = new Map();
async function getSettings(guildId, fresh = false) {
  const c = settingsCache.get(guildId);
  if (!fresh && c && Date.now() - c.at < 60_000) return c.doc;
  const doc = await GuildSettings.findOneAndUpdate({ guildId }, { $setOnInsert: { guildId } }, { upsert: true, new: true });
  settingsCache.set(guildId, { doc, at: Date.now() });
  return doc;
}
function clearSettingsCache(guildId) { settingsCache.delete(guildId); }

// ── Per-message handling ──
const lastHumanAt = new Map();   // channelId -> time of the last message from a person
let revive = null;               // { channelId, messageId, at, rewarded: Set }

// One message at a time per person, so two quick messages can't overwrite each other's XP
const userQueues = new Map();
function handleMessage(message, client) {
  const key = message.author.id;
  const run = (userQueues.get(key) || Promise.resolve()).then(() => processMessage(message, client))
    .catch(err => console.error('[levels] message failed:', err.message));
  userQueues.set(key, run);
  run.finally(() => { if (userQueues.get(key) === run) userQueues.delete(key); });
  return run;
}

async function processMessage(message, client) {
  if (message.author.bot || !message.guild) return;
  if (process.env.GUILD_ID && message.guild.id !== process.env.GUILD_ID) return;
  lastHumanAt.set(message.channel.id, Date.now());
  if (message.channel.id === process.env.COUNTING_CHANNEL_ID) return;
  if ((message.content || '').trim().length < 2 && !message.attachments.size) return;

  const now = new Date();
  const guildId = message.guild.id, userId = message.author.id;
  const p = await ChatProfile.findOneAndUpdate({ guildId, userId }, { $setOnInsert: { guildId, userId } }, { upsert: true, new: true });

  // Weekly + total message count (spam-limited)
  const wk = weekKey(now);
  if (p.weekKey !== wk) {
    p.lastWeekKey = p.weekKey; p.lastWeekMessages = p.weekMessages || 0;
    p.weekKey = wk; p.weekMessages = 0;
  }
  if (!p.lastCountedAt || now - p.lastCountedAt >= COUNT_COOLDOWN_MS) {
    p.weekMessages++; p.messages++; p.lastCountedAt = now;
  }

  // Daily streak
  const today = dayKey(now);
  let streakHit = null;
  if (p.lastStreakDay !== today) {
    p.streak = p.lastStreakDay === addDays(today, -1) ? (p.streak || 0) + 1 : 1;
    p.lastStreakDay = today;
    if (p.streak > (p.bestStreak || 0)) p.bestStreak = p.streak;
    if (STREAK_SHOUTOUTS.has(p.streak)) streakHit = p.streak;
  }

  // XP (once a minute)
  let gained = 0;
  if (!p.lastXpAt || now - p.lastXpAt >= XP_COOLDOWN_MS) {
    gained = XP_MIN + Math.floor(Math.random() * (XP_MAX - XP_MIN + 1));
    p.lastXpAt = now;
  }
  // Dead-chat revive bonus: first 3 people to answer
  let reviveBonus = false;
  if (revive && revive.channelId === message.channel.id && now - revive.at < REVIVE_WINDOW_MS &&
      revive.rewarded.size < REVIVE_BONUS_PEOPLE && !revive.rewarded.has(userId)) {
    revive.rewarded.add(userId); gained += REVIVE_BONUS_XP; reviveBonus = true;
  }
  const before = p.level || 0;
  if (gained) { p.xp += gained; p.level = levelFromXp(p.xp).level; }
  await p.save();

  if (reviveBonus) message.react('☕').catch(() => {});
  if (p.level > before) await onLevelUp(message, p, before, client).catch(err => console.error('[levels] level-up failed:', err.message));
  else await syncRole(message, p).catch(() => {}); // quietly give roles people already earned (e.g. roles added later)
  if (streakHit) await shoutout(message, `🔥 <@${userId}> is on a **${streakHit}-day chat streak**! Keep it going!`).catch(() => {});
}

async function onLevelUp(message, p, before, client) {
  message.react('🎉').catch(() => {});
  const settings = await getSettings(p.guildId);
  const roles = [...(settings.levelRoles || [])].sort((a, b) => a.level - b.level);
  const earned = roles.filter(r => r.level <= p.level);
  const top = earned[earned.length - 1];
  let newRole = null;
  if (top) {
    const member = message.member || await message.guild.members.fetch(p.userId).catch(() => null);
    if (member) {
      if (!member.roles.cache.has(top.roleId)) {
        await member.roles.add(top.roleId).catch(err => console.error('[levels] could not add role:', err.message));
        if (top.level > before) newRole = top.roleId;
      }
      for (const r of roles) if (r.roleId !== top.roleId && member.roles.cache.has(r.roleId)) await member.roles.remove(r.roleId).catch(() => {});
    }
  }
  if (newRole || p.level % 5 === 0) {
    // Role shown by name (not a mention), so nobody with that role gets pinged or highlighted
    const roleName = newRole ? (message.guild.roles.cache.get(newRole)?.name || 'a new role') : null;
    await shoutout(message, `🎉 <@${p.userId}> just reached **Level ${p.level}**!${roleName ? ` They unlocked the **${roleName}** role.` : ''}`);
  }
}

// Give the right level role without any message (used for people who earned it before the role existed)
async function syncRole(message, p) {
  const settings = await getSettings(p.guildId);
  const roles = [...(settings.levelRoles || [])].sort((a, b) => a.level - b.level);
  const top = roles.filter(r => r.level <= p.level).pop();
  if (!top) return;
  const member = message.member;
  if (!member || member.roles.cache.has(top.roleId)) return;
  await member.roles.add(top.roleId).catch(() => {});
  for (const r of roles) if (r.roleId !== top.roleId && member.roles.cache.has(r.roleId)) await member.roles.remove(r.roleId).catch(() => {});
}

// Shoutouts go in the chat where it happened, as a reply to their message — no pings at all
// (the leaderboard channel is only for the leaderboard and the weekly Top Chatters card)
async function shoutout(message, text) {
  await message.reply({ content: text, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
}

// ── Rank lookup for /level ──
async function rankOf(guildId, xp) {
  return 1 + await ChatProfile.countDocuments({ guildId, xp: { $gt: xp } });
}

// ── 🏆 Live leaderboard ──
function weekCount(p, key) {
  if (p.weekKey === key) return p.weekMessages || 0;
  if (p.lastWeekKey === key) return p.lastWeekMessages || 0;
  return 0;
}
async function leaderboardEmbed(guildId) {
  const today = dayKey(), yesterday = addDays(today, -1), wk = weekKey();
  const [byXp, byStreak, byWeek] = await Promise.all([
    ChatProfile.find({ guildId, xp: { $gt: 0 } }).sort({ xp: -1 }).limit(10).lean(),
    ChatProfile.find({ guildId, streak: { $gt: 1 }, lastStreakDay: { $in: [today, yesterday] } }).sort({ streak: -1 }).limit(5).lean(),
    ChatProfile.find({ guildId, weekKey: wk, weekMessages: { $gt: 0 } }).sort({ weekMessages: -1 }).limit(5).lean(),
  ]);
  const medal = i => ['🥇', '🥈', '🥉'][i] || `\`${String(i + 1).padStart(2, ' ')}\``;
  return new EmbedBuilder().setColor(0xEB41B9).setTitle('🏆 Kavià Café Chat Leaderboard')
    .setDescription('Chat anywhere in the server to earn XP and level up. Use `/level` to see your own card!')
    .addFields(
      { name: '📈 Top Levels', value: byXp.map((p, i) => `${medal(i)} <@${p.userId}> — Level **${p.level}** · ${p.xp.toLocaleString()} XP`).join('\n') || '*Nobody yet — start chatting!*' },
      { name: '🔥 Longest Active Streaks', value: byStreak.map((p, i) => `${medal(i)} <@${p.userId}> — **${p.streak}** days`).join('\n') || '*No streaks yet — chat 2 days in a row to start one!*', inline: true },
      { name: '💬 Top Chatters This Week', value: byWeek.map((p, i) => `${medal(i)} <@${p.userId}> — **${p.weekMessages}** messages`).join('\n') || '*Quiet so far this week*', inline: true },
    )
    .setFooter({ text: 'Updates every 10 minutes · Top Chatters card every Monday' }).setTimestamp();
}
async function refreshLeaderboard(client, guildId) {
  const settings = await getSettings(guildId, true);
  if (!settings.leaderboardChannelId) return;
  const ch = await client.channels.fetch(settings.leaderboardChannelId).catch(() => null);
  if (!ch?.isTextBased()) return;
  const payload = { embeds: [await leaderboardEmbed(guildId)], allowedMentions: { parse: [] } };
  const msg = settings.leaderboardMessageId ? await ch.messages.fetch(settings.leaderboardMessageId).catch(() => null) : null;
  if (msg) { await msg.edit(payload).catch(() => {}); return; }
  const sent = await ch.send(payload).catch(err => { console.error('[levels] leaderboard post failed:', err.message); return null; });
  if (sent) {
    await sent.pin().catch(() => {});
    await GuildSettings.updateOne({ guildId }, { leaderboardMessageId: sent.id });
    clearSettingsCache(guildId);
  }
}

// ── 💬 Weekly Top Chatters card (Monday from noon, New York) ──
async function postWeeklyIfDue(client, guildId, force = false) {
  const settings = await getSettings(guildId, true);
  if (!settings.leaderboardChannelId) return false;
  const thisWeek = weekKey(), lastWeek = addDays(thisWeek, -7);
  if (!settings.lastWeeklyPost && !force) { // first run: start from now, don't post an empty week
    await GuildSettings.updateOne({ guildId }, { lastWeeklyPost: thisWeek }); clearSettingsCache(guildId); return false;
  }
  if (!force && (settings.lastWeeklyPost === thisWeek || nyParts().hour < 12)) return false;

  const rows = (await ChatProfile.find({ guildId, $or: [{ weekKey: lastWeek }, { lastWeekKey: lastWeek }] }).lean())
    .map(p => ({ p, n: weekCount(p, lastWeek) })).filter(r => r.n > 0).sort((a, b) => b.n - a.n);
  const ch = await client.channels.fetch(settings.leaderboardChannelId).catch(() => null);
  if (!ch?.isTextBased()) return false;
  const guild = client.guilds.cache.get(guildId);
  const top = await Promise.all(rows.slice(0, 3).map(async ({ p, n }) => {
    const m = guild ? await guild.members.fetch(p.userId).catch(() => null) : null;
    const u = m?.user || await client.users.fetch(p.userId).catch(() => null);
    return { name: m?.displayName || u?.globalName || u?.username || 'Member', avatarUrl: (m || u)?.displayAvatarURL?.({ extension: 'png', size: 256 }), count: n, id: p.userId };
  }));
  const total = rows.reduce((a, r) => a + r.n, 0);
  const png = await topChatterCard({ weekLabel: `Week of ${fmtDay(lastWeek)} – ${fmtDay(addDays(lastWeek, 6))}, ${lastWeek.slice(0, 4)}`, top, totalMessages: total, chatters: rows.length });
  const embed = new EmbedBuilder().setColor(0xFFCD50).setTitle('💬 Top Chatters of the Week')
    .setDescription(top.length
      ? `${top.map((t, i) => `${['🥇', '🥈', '🥉'][i]} <@${t.id}> — **${t.count}** messages`).join('\n')}\n\nThanks to all **${rows.length}** people who chatted last week! A new week starts now. ☕`
      : 'Nobody chatted last week… let\'s change that! ☕');
  if (png) embed.setImage('attachment://top-chatters.png');
  await ch.send({ content: top.length ? `Congrats ${top.map(t => `<@${t.id}>`).join(' ')}! 🎉` : undefined, embeds: [embed],
    files: png ? [new AttachmentBuilder(png, { name: 'top-chatters.png' })] : [], allowedMentions: { users: top.map(t => t.id) } }).catch(() => {});
  await GuildSettings.updateOne({ guildId }, { lastWeeklyPost: thisWeek }); clearSettingsCache(guildId);
  return true;
}

// ── 💤 Dead-chat detector ──
const REVIVE_QUESTIONS = [
  "What's your go-to café drink order? ☕",
  'If you could add one new drink to the Kavià menu, what would it be?',
  "What's the best game you've played this month?",
  "What's one song you've had on repeat lately? 🎵",
  'Hot take time: what food is overrated?',
  "What's your dream vacation spot? 🌴",
  "What's the funniest thing that's happened to you this week?",
  'Morning person or night owl? 🦉',
  "What's a show or movie you'd recommend to everyone here?",
  'If you had to work one job in the café forever, which would it be?',
  "What's your most-used emoji? 👀",
  "What's something small that made your day better recently?",
];
const WOULD_YOU_RATHER = [
  ['Only drink iced coffee forever', 'Only drink hot coffee forever'],
  ['Have a café on the beach', 'Have a café in the mountains'],
  ['Be able to fly', 'Be able to teleport'],
  ['Never use your phone again', 'Never play games again'],
  ['Free food for life', 'Free travel for life'],
  ['Live in summer forever', 'Live in winter forever'],
  ['Be the best barista ever', 'Be the best customer ever'],
];
async function aiQuestion() {
  try {
    if (!process.env.OPENAI_API_KEY) return null;
    const openai = require('../ai/openaiClient');
    const r = await openai.chat.completions.create({
      model: 'gpt-4o-mini', max_tokens: 60,
      messages: [{ role: 'user', content: 'Write ONE fun, friendly, easy-to-answer question to start a conversation in a Roblox café community Discord (teens and young adults). Under 20 words, one emoji, no quotes, nothing personal or sensitive.' }],
    });
    const q = r.choices[0]?.message?.content?.trim();
    return q && q.length < 200 ? q : null;
  } catch { return null; }
}
async function checkDeadChat(client, guildId) {
  const settings = await getSettings(guildId);
  if (!settings.deadChatEnabled || !settings.deadChatChannelId) return;
  const { hour } = nyParts();
  if (hour < ACTIVE_HOURS[0] || hour >= ACTIVE_HOURS[1]) return;
  if (revive && Date.now() - revive.at < REVIVE_COOLDOWN_MS) return;
  if (settings.lastReviveAt && Date.now() - new Date(settings.lastReviveAt).getTime() < REVIVE_COOLDOWN_MS) return; // survives restarts
  const chId = settings.deadChatChannelId;
  const ch = await client.channels.fetch(chId).catch(() => null);
  if (!ch?.isTextBased()) return;
  let last = lastHumanAt.get(chId);
  if (!last) { // after a restart: look at the channel
    const msgs = await ch.messages.fetch({ limit: 10 }).catch(() => null);
    const lastMsg = msgs?.first();
    if (lastMsg?.author.id === client.user.id) { revive = revive || { channelId: chId, messageId: lastMsg.id, at: lastMsg.createdTimestamp, rewarded: new Set() }; return; }
    const human = msgs ? [...msgs.values()].find(m => !m.author.bot) : null;
    last = human ? human.createdTimestamp : 0;
    lastHumanAt.set(chId, last || Date.now());
  }
  if (Date.now() - last < (settings.deadChatMinutes || 120) * 60_000) return;

  const bonus = `\n-# ☕ First ${REVIVE_BONUS_PEOPLE} people to reply get **+${REVIVE_BONUS_XP} bonus XP**!`;
  let sent;
  if (Math.random() < 0.35) {
    const [a, b] = WOULD_YOU_RATHER[Math.floor(Math.random() * WOULD_YOU_RATHER.length)];
    sent = await ch.send({ embeds: [new EmbedBuilder().setColor(0x6476FF).setTitle('🤔 Would you rather…')
      .setDescription(`🅰️ **${a}**\n\nor\n\n🅱️ **${b}**\n\nVote below and tell us why!${bonus}`)] }).catch(() => null);
    if (sent) { await sent.react('🅰️').catch(() => {}); await sent.react('🅱️').catch(() => {}); }
  } else {
    const q = await aiQuestion() || REVIVE_QUESTIONS[Math.floor(Math.random() * REVIVE_QUESTIONS.length)];
    sent = await ch.send({ embeds: [new EmbedBuilder().setColor(0xEB41B9).setTitle('💬 Chat question!').setDescription(`${q}${bonus}`)] }).catch(() => null);
  }
  if (sent) {
    revive = { channelId: chId, messageId: sent.id, at: Date.now(), rewarded: new Set() };
    await GuildSettings.updateOne({ guildId }, { lastReviveAt: new Date() }); clearSettingsCache(guildId);
    console.log('[levels] posted a dead-chat question');
  }
}

// Roles older versions of this bot created — now replaced by the server's "Level N" roles
const DEFAULT_LEVEL_ROLES = [
  { level: 5, name: '☕ Regular', color: 0xC9A27E },
  { level: 15, name: '💜 Café Friend', color: 0xB57BFF },
  { level: 30, name: '👑 Café Legend', color: 0xFFCD50 },
];

// ── First-time setup (runs on every startup, only fills in what's missing) ──
// • Leaderboard channel: reuses a channel with "leaderboard" in its name, or creates
//   "🏆・leaderboard" next to the main chat (everyone can read + react, only the bot can post).
// • Dead-chat detector: watches the main chat channel unless /chatsetup set another one.
const MAIN_CHAT_ID = process.env.MAIN_CHAT_CHANNEL_ID || '1543622130816655422';
async function ensureSetup(client, guildId) {
  const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) return;
  const settings = await getSettings(guildId, true);
  const update = {};
  const mainChat = await guild.channels.fetch(MAIN_CHAT_ID).catch(() => null);

  const current = settings.leaderboardChannelId ? await guild.channels.fetch(settings.leaderboardChannelId).catch(() => null) : null;
  if (!current) {
    const all = await guild.channels.fetch().catch(() => null);
    let ch = all?.find(c => c?.type === ChannelType.GuildText && /leaderboard/i.test(c.name)) || null;
    if (!ch) {
      ch = await guild.channels.create({
        name: '🏆・leaderboard',
        type: ChannelType.GuildText,
        parent: mainChat?.parentId || null,
        topic: 'Chat levels, streaks and the weekly Top Chatters. Use /level to see your card!',
        permissionOverwrites: [
          { id: guild.roles.everyone.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AddReactions],
            deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.CreatePrivateThreads] },
          { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ReadMessageHistory] },
        ],
        reason: 'Chat levels: leaderboard channel',
      }).catch(err => { console.error('[levels] could not create the leaderboard channel (needs Manage Channels):', err.message); return null; });
      if (ch && mainChat) await ch.setPosition(mainChat.position + 1).catch(() => {});
      if (ch) console.log(`[levels] created #${ch.name}`);
    }
    if (ch) { update.leaderboardChannelId = ch.id; update.leaderboardMessageId = null; }
  }
  if (!settings.deadChatChannelId && mainChat) update.deadChatChannelId = mainChat.id;

  // Level roles — uses the server's own "Level 5", "Level 10", … "Level 100" roles.
  // Only fills them in when nothing custom is set (changes made with /chatsetup levelrole are kept).
  // If the bot made its old ☕ Regular / 💜 Café Friend / 👑 Café Legend roles before, it switches
  // to the Level roles and deletes those three. Restarts never create or delete anything again.
  const roles = await guild.roles.fetch().catch(() => null);
  const levelNamed = roles ? [...roles.values()]
    .map(r => ({ m: r.name.trim().match(/^level\s*(\d+)$/i), r }))
    .filter(x => x.m && Number(x.m[1]) >= 5 && Number(x.m[1]) % 5 === 0)
    .map(x => ({ level: Number(x.m[1]), roleId: x.r.id }))
    .sort((a, b) => a.level - b.level) : [];
  const defaultNames = new Set(DEFAULT_LEVEL_ROLES.map(d => d.name));
  const saved = settings.levelRoles || [];
  const savedAreOldDefaults = saved.length > 0 && saved.every(x => defaultNames.has(roles?.get(x.roleId)?.name));
  if (levelNamed.length && (!saved.length || savedAreOldDefaults)) {
    update.levelRoles = levelNamed;
    console.log(`[levels] using ${levelNamed.length} existing Level roles (Level ${levelNamed[0].level}–${levelNamed[levelNamed.length - 1].level})`);
    for (const r of roles.values()) {
      if (defaultNames.has(r.name)) {
        await r.delete('Chat levels: replaced by the server\'s Level roles').catch(err => console.error(`[levels] could not delete old role ${r.name}:`, err.message));
      }
    }
  }
  if (Object.keys(update).length) {
    await GuildSettings.updateOne({ guildId }, update);
    clearSettingsCache(guildId);
  }
}

// ── Start loops (called once on ready) ──
let started = false;
function start(client) {
  if (started) return; started = true;
  const guildId = process.env.GUILD_ID;
  if (!guildId) { console.warn('[levels] GUILD_ID not set — chat levels loops not started'); return; }
  const safe = (name, fn) => () => fn().catch(err => console.error(`[levels] ${name} failed:`, err.message));
  setTimeout(safe('setup', async () => { await ensureSetup(client, guildId); await refreshLeaderboard(client, guildId); }), 10_000);
  setInterval(safe('leaderboard', () => refreshLeaderboard(client, guildId)), 10 * 60_000);
  setInterval(safe('weekly', () => postWeeklyIfDue(client, guildId)), 5 * 60_000);
  setInterval(safe('dead chat', () => checkDeadChat(client, guildId)), 5 * 60_000);
  console.log('[levels] chat levels, leaderboard, weekly card and dead-chat detector running');
}

module.exports = {
  handleMessage, start, levelFromXp, rankOf, getSettings, clearSettingsCache,
  refreshLeaderboard, postWeeklyIfDue, leaderboardEmbed, dayKey, addDays, ensureSetup,
};
