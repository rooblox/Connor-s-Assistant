// events/countingMessageDelete.js
// If someone deletes the last correct count (to mess up the next person),
// call them out, give them a strike, and tell everyone the next number.

const CountingState = require('../models/CountingState');
const { recordSabotage, strikeLine } = require('./countingGame');

module.exports = {
  name: 'messageDelete',
  async execute(message) {
    if (message.channelId !== process.env.COUNTING_CHANNEL_ID) return;

    const state = await CountingState.findById('counting_state');
    if (!state || !state.lastMessageId || state.lastMessageId !== message.id) return;

    const culprit = state.lastUserId;
    state.lastMessageId = null; // only call it out once
    await state.save();
    if (!culprit) return;

    const result = await recordSabotage(culprit);
    await message.channel.send(
      `🕵️ <@${culprit}> deleted their count to purposely mess up the next person! ` +
      `The next number is **${state.currentCount}**.\n${strikeLine(culprit, result)}`
    ).catch(() => {});
  },
};