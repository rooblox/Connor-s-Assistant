const mongoose = require('mongoose');

const countingStatsSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true },
  correctCount: { type: Number, default: 0 },
  currentStreak: { type: Number, default: 0 },
  bestStreak: { type: Number, default: 0 },
  ruinCount: { type: Number, default: 0 },
  saveTokens: { type: Number, default: 0 },

  // Anti-sabotage
  recentBusts: { type: [Date], default: [] },      // busts in the last 24h
  sabotageStrikes: { type: [Date], default: [] },  // strikes in the last 24h
  totalSabotage: { type: Number, default: 0 },     // lifetime "on purpose" count
  cooldownUntil: { type: Date, default: null },    // locked out of counting until
});

module.exports = mongoose.model('CountingStats', countingStatsSchema);