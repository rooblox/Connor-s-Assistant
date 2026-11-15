require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits, Collection, Partials } = require('discord.js');
const mongoose = require('mongoose');

// --- Connect to MongoDB ---
mongoose.connect(process.env.MONGODB_URI)
  .then(() => console.log('[mongo] Connected successfully.'))
  .catch(err => console.error('[mongo] Connection failed:', err));

// --- Client setup ---
// Intents = which categories of events Discord will send us.
// We only request what we actually need.
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,            // needed for basically everything (slash commands, roles, etc)
    GatewayIntentBits.GuildMessages,      // needed to see messages (counting game, chat commands)
    GatewayIntentBits.MessageContent,     // needed to read message TEXT content (must also be enabled in Dev Portal)
  ],
  partials: [Partials.Message, Partials.Channel],
});

// Collection to hold all our slash commands, keyed by command name
client.commands = new Collection();

// --- Load commands from /commands folder ---
const commandsPath = path.join(__dirname, 'commands');
if (fs.existsSync(commandsPath)) {
  const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));
  for (const file of commandFiles) {
    const command = require(path.join(commandsPath, file));
    if ('data' in command && 'execute' in command) {
      client.commands.set(command.data.name, command);
    } else {
      console.warn(`[WARNING] Command file ${file} is missing "data" or "execute".`);
    }
  }
}

// --- Load events from /events folder ---
const eventsPath = path.join(__dirname, 'events');
if (fs.existsSync(eventsPath)) {
  const eventFiles = fs.readdirSync(eventsPath).filter(file => file.endsWith('.js'));
  for (const file of eventFiles) {
    const event = require(path.join(eventsPath, file));
    if (event.once) {
      client.once(event.name, (...args) => event.execute(...args, client));
    } else {
      client.on(event.name, (...args) => event.execute(...args, client));
    }
  }
}

client.login(process.env.DISCORD_TOKEN);

// --- Uno abandoned-game cleanup ---
// Every 30 minutes, check for Uno game channels older than 24 hours that
// never finished, and delete them.
const UnoGame = require('./models/UnoGame');
const unoGameManager = require('./games/uno/gameManager');

setInterval(async () => {
  try {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const staleGames = await UnoGame.find({ status: { $ne: 'finished' }, createdAt: { $lt: cutoff } });

    for (const staleGame of staleGames) {
      const channel = await client.channels.fetch(staleGame.channelId).catch(() => null);
      if (channel) await channel.delete().catch(() => {});
      unoGameManager.deleteGame(staleGame.channelId);
      await UnoGame.findByIdAndUpdate(staleGame._id, { status: 'finished' });
      console.log(`[uno] Cleaned up abandoned game channel ${staleGame.channelId}`);
    }
  } catch (error) {
    console.error('[uno] Cleanup check failed:', error);
  }
}, 30 * 60 * 1000);