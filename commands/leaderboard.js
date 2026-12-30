// commands/leaderboard.js
// /leaderboard — top levels, streaks and this week's top chatters (only you can see it).

const { SlashCommandBuilder } = require('discord.js');
const { leaderboardEmbed } = require('../utils/chatLevels');

module.exports = {
  data: new SlashCommandBuilder().setName('leaderboard').setDescription('See the chat leaderboard (levels, streaks, top chatters)'),
  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    await interaction.editReply({ embeds: [await leaderboardEmbed(interaction.guildId)], allowedMentions: { parse: [] } });
  },
};
