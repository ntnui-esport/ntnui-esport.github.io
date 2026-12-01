const { EmbedBuilder, MessageFlags } = require('discord.js');
const { colors } = require('../config');

function makeEmbed({ title, description, color = colors.primary, fields, footer } = {}) {
  const e = new EmbedBuilder().setColor(color);
  if (title) e.setTitle(title);
  if (description) e.setDescription(description);
  if (fields?.length) e.addFields(fields);
  if (footer) e.setFooter({ text: footer });
  return e;
}

/** Reply to any interaction with an embed (ephemeral by default). */
async function respond(i, description, { title, color = colors.primary, ephemeral = true, components } = {}) {
  const payload = { embeds: [makeEmbed({ title, description, color })] };
  if (components) payload.components = components;
  if (i.deferred && !i.replied) return i.editReply(payload);
  if (ephemeral) payload.flags = MessageFlags.Ephemeral;
  if (i.replied) return i.followUp(payload);
  return i.reply(payload);
}

const ok = (i, description, title = '✅ Done') => respond(i, description, { title, color: colors.success });
const fail = (i, description, title = '⚠️ Hold up') => respond(i, description, { title, color: colors.danger });
const info = (i, description, title) => respond(i, description, { title, color: colors.primary });

/** "#ff8800" / "ff8800" → number, or fallback. */
function parseColor(hex, fallback) {
  if (!hex) return fallback;
  const clean = String(hex).replace('#', '').trim();
  return /^[0-9a-f]{6}$/i.test(clean) ? parseInt(clean, 16) : fallback;
}

function isUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** Discord ping that only pings the role given (or @everyone if that "role" was chosen). */
function rolePing(guildId, roleId) {
  if (!roleId) return { content: undefined, allowedMentions: { parse: [] } };
  if (roleId === guildId) return { content: '@everyone', allowedMentions: { parse: ['everyone'] } };
  return { content: `<@&${roleId}>`, allowedMentions: { roles: [roleId] } };
}

module.exports = { makeEmbed, respond, ok, fail, info, parseColor, isUrl, chunk, rolePing };
