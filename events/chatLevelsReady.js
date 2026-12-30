// events/chatLevelsReady.js
// Starts the leaderboard refresh, weekly Top Chatters post and dead-chat detector.

const { start } = require('../utils/chatLevels');

module.exports = {
  name: 'ready',
  once: true,
  async execute(client) {
    start(client);
  },
};
