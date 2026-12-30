// models/ChatProfile.js
// One row per member: chat XP/level, daily streak and weekly message counts.

const mongoose = require('mongoose');

const chatProfileSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  xp: { type: Number, default: 0 },          // total XP ever
  level: { type: Number, default: 0 },
  messages: { type: Number, default: 0 },    // counted messages ever
  lastXpAt: { type: Date, default: null },
  lastCountedAt: { type: Date, default: null },

  // Weekly counts roll over by themselves (weeks start Monday, New York time)
  weekKey: { type: String, default: null },
  weekMessages: { type: Number, default: 0 },
  lastWeekKey: { type: String, default: null },
  lastWeekMessages: { type: Number, default: 0 },

  // Daily streak (days in a row with at least one message, New York time)
  streak: { type: Number, default: 0 },
  bestStreak: { type: Number, default: 0 },
  lastStreakDay: { type: String, default: null }, // 'YYYY-MM-DD'
});
chatProfileSchema.index({ guildId: 1, userId: 1 }, { unique: true });
chatProfileSchema.index({ guildId: 1, xp: -1 });

module.exports = mongoose.model('ChatProfile', chatProfileSchema);
