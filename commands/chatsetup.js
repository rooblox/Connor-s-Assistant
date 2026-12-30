// commands/chatsetup.js
// /chatsetup — admin settings for chat levels, the leaderboard and the dead-chat detector.

const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder } = require('discord.js');
const GuildSettings = require('../models/GuildSettings');
const ChatProfile = require('../models/ChatProfile');
const { getSettings, clearSettingsCache, refreshLeaderboard, postWeeklyIfDue, levelFromXp } = require('../utils/chatLevels');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('chatsetup')
    .setDescription('Set up chat levels, the leaderboard and the dead-chat detector')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(s => s.setName('leaderboard').setDescription('Pick the channel for the live leaderboard, weekly Top Chatters and shoutouts')
      .addChannelOption(o => o.setName('channel').setDescription('Leaderboard channel').addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName('deadchat').setDescription('Set up the dead-chat detector')
      .addChannelOption(o => o.setName('channel').setDescription('The main chat channel to watch').addChannelTypes(ChannelType.GuildText).setRequired(true))
      .addIntegerOption(o => o.setName('quiet_minutes').setDescription('How long it must be quiet before a question (default 120)').setMinValue(30).setMaxValue(720))
      .addBooleanOption(o => o.setName('enabled').setDescription('Turn it on or off (default on)')))
    .addSubcommand(s => s.setName('levelrole').setDescription('Give a role when people reach a level (pick the same level again to change it)')
      .addIntegerOption(o => o.setName('level').setDescription('Level needed').setMinValue(1).setMaxValue(500).setRequired(true))
      .addRoleOption(o => o.setName('role').setDescription('Role to give (leave empty to remove the reward for this level)')))
    .addSubcommand(s => s.setName('view').setDescription('See the current chat settings'))
    .addSubcommand(s => s.setName('postweekly').setDescription('Post last week\'s Top Chatters card now (for testing)'))
    .addSubcommand(s => s.setName('setxp').setDescription('Fix someone\'s XP (e.g. if they were farming)')
      .addUserOption(o => o.setName('user').setDescription('Member').setRequired(true))
      .addIntegerOption(o => o.setName('xp').setDescription('New total XP').setMinValue(0).setRequired(true))),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;
    await interaction.deferReply({ ephemeral: true });
    await getSettings(guildId, true); // make sure the settings row exists

    if (sub === 'leaderboard') {
      const ch = interaction.options.getChannel('channel');
      await GuildSettings.updateOne({ guildId }, { leaderboardChannelId: ch.id, leaderboardMessageId: null });
      clearSettingsCache(guildId);
      await refreshLeaderboard(interaction.client, guildId);
      return interaction.editReply(`✅ Leaderboard channel set to ${ch}. The live leaderboard is posted and pinned there. The Monday Top Chatters card goes there too. Level-up and streak shoutouts are posted in chat.`);
    }
    if (sub === 'deadchat') {
      const ch = interaction.options.getChannel('channel');
      const mins = interaction.options.getInteger('quiet_minutes') ?? 120;
      const enabled = interaction.options.getBoolean('enabled') ?? true;
      await GuildSettings.updateOne({ guildId }, { deadChatChannelId: ch.id, deadChatMinutes: mins, deadChatEnabled: enabled });
      clearSettingsCache(guildId);
      return interaction.editReply(enabled
        ? `✅ Watching ${ch}. If it's quiet for **${mins} minutes** between 10 AM and 11 PM (New York), I'll post a question (at most once every 3 hours). The first 3 people to reply get bonus XP.`
        : `⏸️ The dead-chat detector is **off**.`);
    }
    if (sub === 'levelrole') {
      const level = interaction.options.getInteger('level');
      const role = interaction.options.getRole('role');
      const s = await getSettings(guildId, true);
      const list = (s.levelRoles || []).filter(r => r.level !== level);
      if (role) {
        if (role.managed || role.id === guildId) return interaction.editReply('❌ That role can\'t be given out.');
        const me = interaction.guild.members.me;
        if (me && role.position >= me.roles.highest.position) return interaction.editReply(`❌ ${role} is above my highest role, so I can't give it. Move my role above it in Server Settings → Roles.`);
        list.push({ level, roleId: role.id });
      }
      await GuildSettings.updateOne({ guildId }, { levelRoles: list.sort((a, b) => a.level - b.level) });
      clearSettingsCache(guildId);
      return interaction.editReply(role ? `✅ Reaching **Level ${level}** now gives ${role}. People get it the next time they level up.` : `🗑️ Removed the role reward for **Level ${level}**.`);
    }
    if (sub === 'view') {
      const s = await getSettings(guildId, true);
      const roles = (s.levelRoles || []).map(r => `Level **${r.level}** → <@&${r.roleId}>`).join('\n') || '*None yet — add some with `/chatsetup levelrole`*';
      return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xEB41B9).setTitle('⚙️ Chat settings').addFields(
        { name: '🏆 Leaderboard channel', value: s.leaderboardChannelId ? `<#${s.leaderboardChannelId}>` : '*Not set*', inline: true },
        { name: '💤 Dead-chat detector', value: s.deadChatChannelId && s.deadChatEnabled ? `<#${s.deadChatChannelId}> · after ${s.deadChatMinutes} min quiet` : '*Off*', inline: true },
        { name: '📈 Level roles', value: roles },
        { name: 'ℹ️ How XP works', value: '15–25 XP per message, at most once a minute. Counting-channel messages don\'t count.' })] });
    }
    if (sub === 'postweekly') {
      const ok = await postWeeklyIfDue(interaction.client, guildId, true);
      return interaction.editReply(ok ? '✅ Posted last week\'s Top Chatters card.' : '❌ Set a leaderboard channel first with `/chatsetup leaderboard`.');
    }
    if (sub === 'setxp') {
      const user = interaction.options.getUser('user'), xp = interaction.options.getInteger('xp');
      const { level } = levelFromXp(xp);
      await ChatProfile.updateOne({ guildId, userId: user.id }, { $set: { xp, level } }, { upsert: true });
      return interaction.editReply(`✅ ${user} now has **${xp} XP** (Level ${level}).`);
    }
  },
};
