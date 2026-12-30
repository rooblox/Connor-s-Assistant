// commands/level.js
// /level [user] — your chat level card: level, XP bar, rank, streak and messages.

const { SlashCommandBuilder, AttachmentBuilder, EmbedBuilder } = require('discord.js');
const ChatProfile = require('../models/ChatProfile');
const { levelFromXp, rankOf, dayKey, addDays } = require('../utils/chatLevels');
const { levelCard } = require('../utils/chatCards');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('level')
    .setDescription('See your chat level, XP, rank and streak (or someone else\'s)')
    .addUserOption(o => o.setName('user').setDescription('Whose level to show (default: you)').setRequired(false)),

  async execute(interaction) {
    const user = interaction.options.getUser('user') || interaction.user;
    if (user.bot) return interaction.reply({ content: '🤖 Bots don\'t have levels.', ephemeral: true });
    await interaction.deferReply();
    const p = await ChatProfile.findOne({ guildId: interaction.guildId, userId: user.id }).lean();
    const xp = p?.xp || 0;
    const { level, xpInto, xpNeeded } = levelFromXp(xp);
    const today = dayKey();
    const streak = p && [today, addDays(today, -1)].includes(p.lastStreakDay) ? p.streak : 0; // broken streaks show 0
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);
    const name = member?.displayName || user.globalName || user.username;
    const rank = xp > 0 ? await rankOf(interaction.guildId, xp) : null;

    const png = await levelCard({
      name, avatarUrl: (member || user).displayAvatarURL({ extension: 'png', size: 256 }),
      level, xpInto, xpNeeded, rank, streak, bestStreak: p?.bestStreak || 0, messages: p?.messages || 0,
    });
    if (png) return interaction.editReply({ files: [new AttachmentBuilder(png, { name: 'level.png' })] });
    // fallback if the image couldn't be made
    return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xEB41B9).setTitle(`📈 ${name} — Level ${level}`)
      .setDescription(`**${xpInto}/${xpNeeded} XP** to the next level${rank ? ` · Rank **#${rank}**` : ''}\n🔥 Streak: **${streak}** days (best ${p?.bestStreak || 0}) · 💬 ${p?.messages || 0} messages`)] });
  },
};
