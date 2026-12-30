// events/chatLevels.js
// Every message → chat XP, daily streak and weekly count (see utils/chatLevels.js).

const { handleMessage } = require('../utils/chatLevels');

module.exports = {
  name: 'messageCreate',
  async execute(message, client) {
    await handleMessage(message, client);
  },
};
