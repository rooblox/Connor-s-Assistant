// models/GuildSettings.js
// Stores per-server settings that should persist across bot restarts.
// Chat levels / leaderboard / dead-chat settings are set with /chatsetup.

const mongoose = require('mongoose');

const guildSettingsSchema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  autoDjEnabled: { type: Boolean, default: false },

  // 🏆 Leaderboard channel (live leaderboard, weekly Top Chatter card, shoutouts)
  leaderboardChannelId: { type: String, default: null },
  leaderboardMessageId: { type: String, default: null },
  lastWeeklyPost: { type: String, default: null },   // week key of the last Top Chatter post

  // 💤 Dead-chat detector
  deadChatChannelId: { type: String, default: null },
  deadChatMinutes: { type: Number, default: 120 },
  deadChatEnabled: { type: Boolean, default: true },
  lastReviveAt: { type: Date, default: null },        // saved so a restart can't post another question too soon

  // 📈 Level roles: reaching `level` gives `roleId` (only the highest one is kept)
  levelRoles: { type: [{ level: Number, roleId: String }], default: [] },
});

module.exports = mongoose.model('GuildSettings', guildSettingsSchema);
