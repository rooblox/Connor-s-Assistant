// events/countingGame.js
// Counting game: math expressions (3x3, 9/3, 4+5), MongoDB persistence,
// streaks, milestones, and Save Tokens.
//
// - Correct count: ✅ (💯 on exactly 100, 🎉 on every later multiple of 100)
// - Bust: ❌, call-out, "you lost it at N", count resets to 1, badge role moves.
//   If the person holds a Save Token they get 30 seconds to spend it and
//   keep the count. The count is paused while they decide.
// - Every 50 correct counts earns a Save Token (max 3 held).
// - Milestones (100, 500, then every 1000) get an announcement embed.
// - Anti-sabotage: busts that look deliberate (way-off numbers, joke numbers,
//   3+ busts in 24h, deleting/editing a count) earn a strike and a call-out.
//   The count is NOT reset - it stays where it was. 3 strikes in 24h locks the
//   person out of counting for 1 hour.

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');
const CountingState = require('../models/CountingState');
const CountingStats = require('../models/CountingStats');

const TOKEN_EVERY = 50;        // correct counts needed to earn a Save Token
const MAX_TOKENS = 3;          // most tokens one person can hold
const SAVE_WINDOW_MS = 30_000; // time to use a token after busting

// Only digits, + - * / . and whitespace are allowed - anything else means
// it's not a math expression at all, so we just ignore the message.
// Anti-sabotage settings
const WINDOW_MS = 24 * 60 * 60 * 1000;  // how long busts/strikes are remembered
const REPEAT_BUST_LIMIT = 3;            // this many busts in the window = suspicious
const STRIKES_FOR_LOCKOUT = 3;          // strikes in the window before a lockout
const LOCKOUT_MS = 60 * 60 * 1000;      // 1 hour
const TROLL_NUMBERS = new Set([67, 69, 420, 666, 1337, 6969]);
const lockoutNoticeAt = new Map();      // userId -> last time we posted the "you're locked out" notice

const SAFE_MATH_PATTERN = /^[0-9+\-*/.\s]+$/;

// Set while a bust is waiting on the 30s Save Token decision.
// Counting messages are ignored while this is set.
let pendingBust = null;

// Counts are processed one at a time through this chain (see execute).
let countQueue = Promise.resolve();

function tryEvaluateMath(rawContent) {
  // Let people use "x" or "X" as multiplication too
  const normalized = rawContent.trim().replace(/x/gi, '*');

  if (!SAFE_MATH_PATTERN.test(normalized)) return null;
  if (normalized.trim() === '') return null;

  try {
    // Character set is locked down above to digits/operators only,
    // so this is safe from arbitrary code execution.
    const result = Function(`"use strict"; return (${normalized})`)();
    if (typeof result !== 'number' || !Number.isFinite(result)) return null;
    return result;
  } catch {
    return null;
  }
}

// Which reaction a correct count gets
function reactionFor(number) {
  if (number === 100) return '💯';
  if (number % 100 === 0) return '🎉';
  return '✅';
}

function isMilestone(number) {
  return number === 100 || number === 500 || (number >= 1000 && number % 1000 === 0);
}

function bustReason(isSameUserTwice, expectedNumber) {
  return isSameUserTwice
    ? `you can't count twice in a row — let someone else go!`
    : `that wasn't the right number. Next number was **${expectedNumber}**.`;
}

async function getStats(userId) {
  // Atomic "find or create" so two messages at once can't create duplicates
  return CountingStats.findOneAndUpdate(
    { userId },
    { $setOnInsert: { userId } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
}

function sortedDigits(n) {
  return String(Math.abs(n)).split('').sort().join('');
}

// A near-miss or swapped digits (e.g. 45 instead of 54) is a normal human mistake.
function isTypoLike(submitted, expected) {
  if (!Number.isInteger(submitted) || !Number.isInteger(expected)) return false;
  if (Math.abs(submitted - expected) <= 2) return true;
  return sortedDigits(submitted) === sortedDigits(expected);
}

// Returns a short reason string if the bust looks deliberate, otherwise null.
function judgeBust({ submitted, expected, isSameUserTwice, recentBustCount }) {
  if (recentBustCount >= REPEAT_BUST_LIMIT) return `${recentBustCount} busts in 24 hours`;
  if (isSameUserTwice) return null; // usually just an accident
  if (!Number.isInteger(submitted)) return null;
  if (isTypoLike(submitted, expected)) return null;
  if (TROLL_NUMBERS.has(submitted)) return `joke number`;
  if (Math.abs(submitted - expected) > Math.max(10, expected * 0.1)) return 'nowhere near the real number';
  return null;
}

// Adds a strike (used for suspicious busts, and by the delete/edit watchers).
// Returns { strikes, lockedOut } so callers can word their message.
async function recordSabotage(userId) {
  const stats = await getStats(userId);
  const now = Date.now();

  stats.sabotageStrikes = (stats.sabotageStrikes || []).filter(t => now - new Date(t).getTime() < WINDOW_MS);
  stats.sabotageStrikes.push(new Date(now));
  stats.totalSabotage = (stats.totalSabotage || 0) + 1;

  let lockedOut = false;
  let strikes = stats.sabotageStrikes.length;
  if (strikes >= STRIKES_FOR_LOCKOUT) {
    stats.cooldownUntil = new Date(now + LOCKOUT_MS);
    stats.sabotageStrikes = [];
    lockedOut = true;
    strikes = STRIKES_FOR_LOCKOUT;
  }
  await stats.save();
  return { strikes, lockedOut };
}

function strikeLine(userId, { strikes, lockedOut }) {
  return lockedOut
    ? `🚫 ${STRIKES_FOR_LOCKOUT} strikes in 24 hours — <@${userId}> is locked out of counting for **1 hour**.`
    : `Strike **${strikes}/${STRIKES_FOR_LOCKOUT}** — ${STRIKES_FOR_LOCKOUT} in 24 hours means a 1 hour lockout.`;
}

module.exports = {
  name: 'messageCreate',
  async execute(message) {
    if (message.channel.id !== process.env.COUNTING_CHANNEL_ID) return;
    if (message.author.bot) return;

    const submittedNumber = tryEvaluateMath(message.content);
    if (submittedNumber === null) return; // not a math expression at all, ignore

    // Handle counts strictly one at a time, in the order they arrived. Without
    // this, a second message can read the count before the first one has been
    // saved and wrongly get marked as a bust.
    countQueue = countQueue
      .then(() => processCount(message, submittedNumber))
      .catch(error => console.error('[counting] Failed to process a count:', error));
    return countQueue;
  },

  // Shared with the edit/delete watchers and /countstats
  tryEvaluateMath,
  recordSabotage,
  strikeLine,
  TOKEN_EVERY,
  MAX_TOKENS,
};

async function processCount(message, submittedNumber) {
  if (pendingBust) return; // count is paused while someone decides on a Save Token

  // Locked out for sabotage? Quietly remove their counts for the duration.
  const sender = await CountingStats.findOne({ userId: message.author.id });
  if (sender && sender.cooldownUntil && new Date(sender.cooldownUntil).getTime() > Date.now()) {
    await message.delete().catch(() => {});
    const last = lockoutNoticeAt.get(message.author.id) || 0;
    if (Date.now() - last > 60_000) {
      lockoutNoticeAt.set(message.author.id, Date.now());
      const mins = Math.ceil((new Date(sender.cooldownUntil).getTime() - Date.now()) / 60000);
      const notice = await message.channel.send(`🚫 <@${message.author.id}> you're locked out of counting for **${mins}** more minute${mins === 1 ? '' : 's'}.`).catch(() => null);
      if (notice) setTimeout(() => notice.delete().catch(() => {}), 8000);
    }
    return;
  }

  // Load persisted state (creates it if this is the very first run)
  let state = await CountingState.findById('counting_state');
  if (!state) {
    state = await CountingState.create({ _id: 'counting_state' });
  }

  const isCorrectNumber = submittedNumber === state.currentCount;
  const isSameUserTwice = message.author.id === state.lastUserId;

  if (isCorrectNumber && !isSameUserTwice) {
    await handleCorrectCount(message, state);
    return;
  }

  await handleBust(message, state, isSameUserTwice, submittedNumber);
}

async function handleCorrectCount(message, state) {
  const countedNumber = state.currentCount;

  state.currentCount += 1;
  state.lastUserId = message.author.id;
  state.lastMessageId = message.id; // so we can catch it if they delete or edit it

  // Tally this user's contribution to the current run
  if (!state.runContributions) state.runContributions = [];
  const entry = state.runContributions.find(e => e.userId === message.author.id);
  if (entry) {
    entry.count += 1;
  } else {
    state.runContributions.push({ userId: message.author.id, count: 1 });
  }

  // Saving the new count is the ONLY thing the next person has to wait for.
  await state.save();

  // Reaction, stats, tokens and milestones happen in the background so a slow
  // Discord or database call never holds up the next count.
  finishCorrectCount(message, state, countedNumber)
    .catch(error => console.error('[counting] Post-count work failed:', error));
}

async function finishCorrectCount(message, state, countedNumber) {
  const userId = message.author.id;

  await message.react(reactionFor(countedNumber)).catch(() => {});

  // Atomic updates so overlapping counts can't overwrite each other
  const stats = await CountingStats.findOneAndUpdate(
    { userId },
    { $inc: { correctCount: 1, currentStreak: 1 } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );

  if (stats.currentStreak > stats.bestStreak) {
    await CountingStats.updateOne({ userId }, { $max: { bestStreak: stats.currentStreak } });
  }

  if (stats.correctCount % TOKEN_EVERY === 0) {
    const boosted = await CountingStats.findOneAndUpdate(
      { userId, saveTokens: { $lt: MAX_TOKENS } },
      { $inc: { saveTokens: 1 } },
      { new: true }
    );
    if (boosted) {
      await message.channel.send(
        `🛡️ <@${userId}> earned a **Save Token** for hitting ${stats.correctCount} correct counts! ` +
        `You're holding ${boosted.saveTokens}/${MAX_TOKENS}. If you bust the count you'll get 30 seconds to use one.`
      ).catch(() => {});
    }
  }

  if (isMilestone(countedNumber)) {
    await announceMilestone(message.channel, state, countedNumber);
  }
}

async function announceMilestone(channel, state, number) {
  const medals = ['🥇', '🥈', '🥉'];
  const top = [...(state.runContributions || [])]
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);

  const contributorLines = top.map((entry, i) => `${medals[i]} <@${entry.userId}> — **${entry.count}** counts`);

  const record = state.highScore || 0;
  const recordLine = number > record
    ? `🏆 Past the server record of **${record}**!`
    : `Server record: **${record}**`;

  const embed = new EmbedBuilder()
    .setTitle(`🏁 Milestone: ${number}!`)
    .setColor(0xF1C40F)
    .setDescription(`The count just hit **${number}**!`)
    .setFooter({ text: recordLine.replace(/\*\*/g, '') });

  if (contributorLines.length > 0) {
    embed.addFields({ name: 'Top counters this run', value: contributorLines.join('\n') });
  }

  await channel.send({ embeds: [embed] }).catch(() => {});
}

async function handleBust(message, state, isSameUserTwice, submittedNumber) {
  pendingBust = { userId: message.author.id };
  let waitingOnSave = false;

  try {
    await message.react('❌').catch(() => {});

    // Remember this bust, then decide whether it looks deliberate
    const stats = await getStats(message.author.id);
    const now = Date.now();
    stats.recentBusts = (stats.recentBusts || []).filter(t => now - new Date(t).getTime() < WINDOW_MS);
    stats.recentBusts.push(new Date(now));
    await stats.save();

    const verdict = judgeBust({
      submitted: submittedNumber,
      expected: state.currentCount,
      isSameUserTwice,
      recentBustCount: stats.recentBusts.length,
    });

    if (verdict) {
      await message.react('🚩').catch(() => {});
      const result = await recordSabotage(message.author.id);
      await rejectSabotage(message, verdict, result);
      return;
    }

    if (stats.saveTokens > 0) {
      await offerSave(message, state, isSameUserTwice);
      waitingOnSave = true; // the collector clears pendingBust when it ends
      return;
    }

    await finalizeBust(message, isSameUserTwice);
  } catch (error) {
    console.error('[counting] Bust handling failed:', error);
  } finally {
    if (!waitingOnSave) pendingBust = null;
  }
}

// Sabotage: call them out and leave the count exactly where it was.
async function rejectSabotage(message, verdict, result) {
  const userId = message.author.id;

  const state = await CountingState.findById('counting_state');
  const next = state ? state.currentCount : 1;

  await message.channel.send(
    `🚨 <@${userId}> tried to sabotage the count, according to our systems (${verdict}).\n` +
    `Nice try — the count is unchanged. The next number is still **${next}**.\n` +
    strikeLine(userId, result)
  ).catch(() => {});

  const stats = await getStats(userId);
  stats.ruinCount = (stats.ruinCount || 0) + 1;
  stats.currentStreak = 0;
  await stats.save();

  await transferBadgeRole(message);
}

async function offerSave(message, state, isSameUserTwice) {
  const userId = message.author.id;

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('counting_save')
      .setLabel('Use Save Token')
      .setEmoji('🛡️')
      .setStyle(ButtonStyle.Success),
  );

  const prompt = await message.reply({
    content:
      `❌ <@${userId}> messed up! But you're holding a 🛡️ **Save Token**.\n` +
      `Use it in the next **30 seconds** to keep the count at **${state.currentCount}**, or it resets to 1. ` +
      `The count is paused until then.`,
    components: [row],
  });

  const collector = prompt.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: SAVE_WINDOW_MS,
  });

  collector.on('collect', async (interaction) => {
    if (interaction.user.id !== userId) {
      await interaction.reply({
        content: `Only the person who messed up can use their Save Token.`,
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
      return;
    }

    // Spend the token atomically - only succeeds if they still have one
    const updated = await CountingStats.findOneAndUpdate(
      { userId, saveTokens: { $gte: 1 } },
      { $inc: { saveTokens: -1 } },
      { new: true }
    );

    if (!updated) {
      await interaction.reply({ content: `You don't have a Save Token anymore.`, flags: MessageFlags.Ephemeral }).catch(() => {});
      return;
    }

    await interaction.update({
      content: `🛡️ <@${userId}> used a Save Token! The count stays at **${state.currentCount}**. (${updated.saveTokens} token${updated.saveTokens === 1 ? '' : 's'} left)`,
      components: [],
    }).catch(() => {});

    collector.stop('saved');
  });

  collector.on('end', async (_collected, reason) => {
    try {
      if (reason === 'saved') return;

      // Window closed without a save - remove the button and do the normal bust
      await prompt.edit({ components: [] }).catch(() => {});
      await finalizeBust(message, isSameUserTwice);
    } catch (error) {
      console.error('[counting] Finalizing bust after save window failed:', error);
    } finally {
      pendingBust = null;
    }
  });
}

// The "real" bust: reset the count, record the high score, update stats, move the badge role
async function finalizeBust(message, isSameUserTwice, extraLines = []) {
  const userId = message.author.id;

  const state = await CountingState.findById('counting_state');
  if (!state) return;

  const expectedNumber = state.currentCount;
  const reached = expectedNumber - 1;
  const previousRecord = state.highScore || 0;
  const isNewRecord = reached > previousRecord;

  state.highScore = Math.max(previousRecord, reached);
  state.currentCount = 1;
  state.lastUserId = null;
  state.lastMessageId = null;
  state.runContributions = [];
  await state.save();

  const lines = [`❌ Busted, <@${userId}> — ${bustReason(isSameUserTwice, expectedNumber)}`, ...extraLines];
  if (reached > 0) {
    lines.push(`💥 You lost it at **${reached}**.`);
    lines.push(
      isNewRecord
        ? `🏆 **New server record!** (previous: ${previousRecord})`
        : `Server record: **${previousRecord}**`
    );
  }
  lines.push(`Count reset to **1**.`);

  await message.channel.send(lines.join('\n'));

  // Ruined-count stat + reset their personal streak
  const stats = await getStats(userId);
  stats.ruinCount = (stats.ruinCount || 0) + 1;
  stats.currentStreak = 0;
  await stats.save();

  await transferBadgeRole(message);
}

async function transferBadgeRole(message) {
  const roleId = process.env.COUNTING_BADGE_ROLE_ID;
  const guild = message.guild;
  const role = guild.roles.cache.get(roleId);
  if (!role) {
    console.warn(`[counting] Badge role ${roleId} not found in guild.`);
    return;
  }

  const currentHolders = role.members;
  for (const [, member] of currentHolders) {
    if (member.id !== message.author.id) {
      await member.roles.remove(role).catch(() => {});
    }
  }

  const member = await guild.members.fetch(message.author.id).catch(() => null);
  if (member) {
    await member.roles.add(role).catch(() => {});
  }
}