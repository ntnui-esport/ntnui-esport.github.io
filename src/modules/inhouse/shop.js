// ─── ⭐ Studiepoeng market ───────────────────────────────────
// One shop message (posted from the board panel) with a Buy button per item.
// Everything bought lasts until the season ends (End Season removes it).
// Nothing here affects balancing, results or fairness — it's all for fun and looks.

const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, SectionBuilder, ThumbnailBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, UserSelectMenuBuilder, ModalBuilder, LabelBuilder,
  TextInputBuilder, TextInputStyle, EmbedBuilder, MessageFlags,
} = require('discord.js');
const { ok, fail } = require('../../util/embeds');
const { colors } = require('../../config');

const I = () => require('./index')._; // the inhouse module's wallet & helpers (loaded when first needed)

const PRICE = () => ({ color: 800, title: 500, flair: 400, hype: 100, shoutout: 150, bountyMin: 100, giftPerDay: 200, ...(I().settings.shopPrices ?? {}) });
const COLORS = [
  ['Gold', 0xf5c542, '🟡'], ['Crimson', 0xe5484d, '🔴'], ['Sky', 0x4fb3ff, '🔵'], ['Mint', 0x3ddc97, '🟢'],
  ['Violet', 0xa66bff, '🟣'], ['Sunset', 0xff8a3d, '🟠'], ['Rose', 0xff6fb5, '🌸'], ['Snow', 0xf2f2f2, '⚪'],
];
const FLAIRS = ['🔥', '⚡', '👑', '🐐', '💎', '🌙', '🍀', '🦄', '🐉', '🎯', '🍕', '😈', '🧠', '🛡️', '🌊', '☕'];

const ITEMS = () => {
  const p = PRICE();
  return [
    { id: 'color', emoji: '🎨', name: 'Name Color', price: p.color, text: 'Your name in a color of your choice' },
    { id: 'title', emoji: '🏷️', name: 'Profile Title', price: p.title, text: 'A title on your /profile, like *The Jungle Diff*' },
    { id: 'flair', emoji: '✨', name: 'Queue Flair', price: p.flair, text: 'An emoji next to your name in every queue' },
    { id: 'hype', emoji: '📣', name: 'Hype Horn', price: p.hype, text: 'A loud entrance the next time you join a queue' },
    { id: 'bounty', emoji: '💰', name: 'Place a Bounty', price: p.bountyMin, text: 'Put Studiepoeng on someone\'s head — whoever beats them in an inhouse collects it', from: true },
    { id: 'shoutout', emoji: '🎤', name: 'Shoutout', price: p.shoutout, text: 'The bot posts your message in general (the board approves it first)' },
    { id: 'gift', emoji: '🎁', name: 'Gift', price: 0, text: `Send Studiepoeng to a friend (up to ${p.giftPerDay} a day)`, free: true },
  ];
};

const shopData = (gid) => (I().ih(gid).shop ??= { recent: [] });
const playerOf = (gid, uid) => I().ih(gid).players[uid];
const myShop = (gid, uid) => (playerOf(gid, uid).shop ??= {});

// ── The shop message ───────────────────────────────────────
const CATEGORIES = [
  { title: '🎨 Look the Part', items: ['color', 'title', 'flair'] },
  { title: '🎉 Make Some Noise', items: ['hype', 'shoutout'] },
  { title: '💰 Studiepoeng Moves', items: ['bounty', 'gift'] },
];
const BUY_EMOJI = { color: '🎨', title: '🏷️', flair: '✨', hype: '📣', shoutout: '🎤', bounty: '💰', gift: '🎁' };

/** A player's profile picture (null for old-bot records and test dummies). */
async function avatarOf(client, uid) {
  if (!/^\d{15,21}$/.test(uid) || I().isDummy(uid)) return null;
  const u = await client?.users?.fetch(uid).catch(() => null);
  return u?.displayAvatarURL?.({ extension: 'png', size: 128 }) ?? null;
}
const marketUrl = (gid) => { const d = shopData(gid); return d.channelId && d.messageId ? `https://discord.com/channels/${gid}/${d.channelId}/${d.messageId}` : null; };

async function shopMessage(client, gid) {
  const { SP, spNum, richest, ih } = I();
  const items = Object.fromEntries(ITEMS().map((it) => [it.id, it]));
  const price = (it) => (it.free ? '`you choose`' : `\`${SP} ${it.from ? 'from ' : ''}${spNum(it.price)}\``);
  // Shop window
  const shopC = new ContainerBuilder().setAccentColor(0xf5c542)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(require('../../util/brand').bannerFor('market'))))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${SP} Studiepoeng Market\nTreat yourself — **everything lasts until the season ends.**\n-# 💸 Earn more: **+20** per inhouse · **+10** for MVP · win bets · collect bounties`));
  for (const cat of CATEGORIES) {
    shopC.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${cat.title}`));
    for (const id of cat.items) {
      const it = items[id];
      shopC.addSectionComponents(new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${it.name}** ${price(it)}\n-# ${it.text}`))
        .setButtonAccessory(new ButtonBuilder().setCustomId(`sp:buy:${id}`).setLabel(it.free ? 'Send' : 'Buy').setEmoji(BUY_EMOJI[id]).setStyle(it.id === 'bounty' ? ButtonStyle.Danger : ButtonStyle.Success)));
    }
  }
  // Market watch: who's rich, who's wanted, what's selling
  const watch = new ContainerBuilder().setAccentColor(0x5b3cc4)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## 📈 Market Watch'));
  const rich = richest(gid, 3);
  if (rich.length) {
    const pic = await avatarOf(client, rich[0][0]);
    const t = new TextDisplayBuilder().setContent(`### 👑 Richest\n<@${rich[0][0]}> · **${SP} ${spNum(rich[0][1].sp)}**${rich.slice(1).map(([u, p], k) => `\n-# ${['🥈', '🥉'][k]} <@${u}> · ${SP} ${spNum(p.sp)}`).join('')}`);
    if (pic) watch.addSectionComponents(new SectionBuilder().addTextDisplayComponents(t).setThumbnailAccessory(new ThumbnailBuilder().setURL(pic)));
    else watch.addTextDisplayComponents(t);
  }
  const wanted = Object.entries(ih(gid).placedBounties ?? {}).filter(([, b]) => b.amount > 0).sort((a, b) => b[1].amount - a[1].amount);
  if (wanted.length) {
    const pic = await avatarOf(client, wanted[0][0]);
    const t = new TextDisplayBuilder().setContent(`### 🎯 Most Wanted\n<@${wanted[0][0]}> · **${SP} ${spNum(wanted[0][1].amount)}** on their head${wanted.slice(1, 3).map(([u, b]) => `\n-# <@${u}> · ${SP} ${spNum(b.amount)}`).join('')}\n-# Beat them in an inhouse to collect it!`);
    if (pic) watch.addSectionComponents(new SectionBuilder().addTextDisplayComponents(t).setThumbnailAccessory(new ThumbnailBuilder().setURL(pic)));
    else watch.addTextDisplayComponents(t);
  }
  const recent = shopData(gid).recent.slice(0, 3);
  watch.addTextDisplayComponents(new TextDisplayBuilder().setContent(recent.length ? `### 🛍️ Just Bought\n${recent.map((r) => `-# ${r}`).join('\n')}` : '-# 🛍️ Nothing bought yet — be the first!'))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('sp:me').setLabel('My Studiepoeng & Items').setEmoji('🎒').setStyle(ButtonStyle.Secondary)));
  return { components: [shopC, watch], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

async function postShop(client, gid, channel) {
  const msg = await channel.send(await shopMessage(client, gid)).catch((err) => { console.error('[shop] post', err); return null; });
  if (!msg) return null;
  Object.assign(shopData(gid), { channelId: channel.id, messageId: msg.id });
  I().store.save();
  return msg;
}
async function refreshShop(client, gid) {
  const d = shopData(gid);
  if (!d.channelId) return;
  const ch = await client.channels.fetch(d.channelId).catch(() => null);
  await ch?.messages.edit(d.messageId, await shopMessage(client, gid)).catch(() => {});
}

/** Inhouse chat (e.g. #general-inhouse) — for bounty announcements. Falls back to general. */
async function inhouseChat(client, gid) {
  const d = I().ih(gid);
  const id = d.inhouseChatChannelId ?? d.generalChannelId ?? Object.values(d.games ?? {}).map((g) => g?.announceChannelId).find(Boolean);
  return id ? client.channels.fetch(id).catch(() => null) : null;
}

/** 🎯 "A price on their head!" — posted in the inhouse chat when someone places a bounty (the buyer stays anonymous). */
async function bountyAnnouncement(client, gid, target, added, total) {
  const { SP, spNum } = I();
  const pic = await avatarOf(client, target);
  const t = new TextDisplayBuilder().setContent(`## 🎯 A Price on Their Head!\n### <@${target}>\nSomeone just put **${SP} ${spNum(added)}** on their head.${total > added ? `\nThe bounty is now **${SP} ${spNum(total)}**!` : ''}`);
  const c = new ContainerBuilder().setAccentColor(0xe5484d);
  if (pic) c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(t).setThumbnailAccessory(new ThumbnailBuilder().setURL(pic)));
  else c.addTextDisplayComponents(t);
  c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('-# 💰 Beat them in an inhouse to collect it — the winning team splits the bounty.'));
  const url = marketUrl(gid);
  if (url) c.addActionRowComponents(new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel('Studiepoeng Market').setEmoji('🛒')));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { users: [target] } };
}

/** 🎤 The shoutout card posted in general. */
async function shoutoutCard(client, gid, so) {
  const pic = so.avatar ?? await avatarOf(client, so.userId);
  const head = new TextDisplayBuilder().setContent(`## 🎤 Shoutout!\n-# from <@${so.userId}> · <t:${Math.floor(Date.now() / 1000)}:R>`);
  const c = new ContainerBuilder().setAccentColor([0xf5c542, 0xff6fb5, 0x4fb3ff, 0x3ddc97, 0xa66bff][Math.floor(Math.random() * 5)]);
  if (pic) c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(head).setThumbnailAccessory(new ThumbnailBuilder().setURL(pic)));
  else c.addTextDisplayComponents(head);
  c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`>>> ${so.text}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('-# ⭐ Bought with Studiepoeng — want your own shoutout?'));
  const url = marketUrl(gid);
  if (url) c.addActionRowComponents(new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel('Studiepoeng Market').setEmoji('🛒')));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

// ── Paying ─────────────────────────────────────────────────
/** Charge the player. Returns false (and tells them) if they can't afford it. */
async function charge(i, amount, why = 'market purchase', ref = 'market') {
  const { balanceOf, addSP, sp } = I();
  const bal = balanceOf(i.guildId, i.user.id);
  if (bal === null) { await fail(i, 'Register for any inhouse first — you get 500 Studiepoeng to start with!'); return false; }
  if (bal < amount) { await fail(i, `That costs ${sp(amount)} — you have ${sp(bal)}. Play some inhouses to earn more! 🎮`); return false; }
  addSP(i.guildId, i.user.id, -amount, why, ref);
  return true;
}
function bought(i, text) {
  const { log, store } = I();
  const d = shopData(i.guildId);
  d.recent.unshift(`<@${i.user.id}> ${text}`);
  d.recent = d.recent.slice(0, 5);
  store.save();
  log(i.client, i.guildId, `🛍️ <@${i.user.id}> ${text}`);
  refreshShop(i.client, i.guildId).catch(() => {});
}

// ── Buttons / menus ────────────────────────────────────────
async function onButton(i) {
  const [, action, arg, extra] = i.customId.split(':');
  const gid = i.guildId;
  const { ih, sp, spNum, balanceOf, isStaff, store, addSP, SP } = I();
  const P = PRICE();
  const me = () => myShop(gid, i.user.id);

  if (action === 'me') {
    const bal = balanceOf(gid, i.user.id);
    if (bal === null) return fail(i, 'Register for any inhouse first — you get 500 Studiepoeng to start with!');
    store.save();
    const s = playerOf(gid, i.user.id).shop ?? {};
    const color = s.colorRoleId ? COLORS.find((c) => c[0] === s.colorName) : null;
    const items = [
      color ? `🎨 Name color: ${color[2]} **${color[0]}**` : null,
      s.title ? `🏷️ Title: *${s.title}*` : null,
      s.flair ? `✨ Queue flair: ${s.flair}` : null,
      s.hype ? '📣 Hype horn: ready for your next queue' : null,
      Object.values(ih(gid).shop?.shoutouts ?? {}).some((x) => x.userId === i.user.id) ? '🎤 Shoutout: ⏳ waiting for the board (you get your Studiepoeng back if it is declined)' : null,
      ih(gid).placedBounties && Object.entries(ih(gid).placedBounties).some(([, b]) => b.by?.includes(i.user.id)) ? '💰 You have a bounty out on someone' : null,
    ].filter(Boolean);
    return i.reply({ embeds: [new EmbedBuilder().setColor(0xf5c542).setTitle(`🎒 ${SP} ${spNum(bal)} Studiepoeng`)
      .setDescription(`${items.length ? `**Your items** (until the season ends)\n${items.join('\n')}` : 'No items yet — pick something from the market!'}${(() => { const l = I().ledgerOf?.(gid, i.user.id, 5) ?? []; return l.length ? `\n\n**Recent transactions**\n${l.map((x) => `${x.n > 0 ? '+' : ''}${spNum(x.n)} · ${x.why} · <t:${Math.floor(x.t / 1000)}:R>`).join('\n')}\n-# Full history: /studiepoeng history` : ''; })()}`)],
    flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }

  if (action === 'buy') {
    if (balanceOf(gid, i.user.id) === null) return fail(i, 'Register for any inhouse first — you get 500 Studiepoeng to start with!');
    store.save();
    // 2.0: every purchase shows what you have and what is left afterwards, before you pay
    const bal = balanceOf(gid, i.user.id);
    const after = (price) => (bal >= price ? `\n-# You have ${sp(bal)} · after buying: ${sp(bal - price)}` : `\n-# ⚠️ You have ${sp(bal)}: you need ${sp(price - bal)} more.`);
    if (arg === 'color') {
      return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(0xf5c542).setTitle('🎨 Pick Your Name Color').setDescription(`Costs ${sp(P.color)} · lasts until the season ends${me().colorRoleId ? '\n-# Picking a new one replaces your current color.' : ''}${after(P.color)}`)],
        components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('sp:color').setPlaceholder('Choose a color')
          .addOptions(COLORS.map(([name, , emoji]) => ({ label: name, value: name, emoji }))))] });
    }
    if (arg === 'flair') {
      return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(0xf5c542).setTitle('✨ Pick Your Queue Flair').setDescription(`Costs ${sp(P.flair)} · shows next to your name in every queue until the season ends${after(P.flair)}`)],
        components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('sp:flair').setPlaceholder('Choose an emoji')
          .addOptions(FLAIRS.map((f) => ({ label: f, value: f }))))] });
    }
    if (arg === 'title') {
      return i.showModal(new ModalBuilder().setCustomId('sp:title').setTitle('🏷️ Your Profile Title').addLabelComponents(
        new LabelBuilder().setLabel(`Your title (${spNum(P.title)} Studiepoeng)`).setDescription('Shown on your /profile. Keep it fun — the board can remove titles that cross the line.')
          .setTextInputComponent(new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Short).setMinLength(2).setMaxLength(32).setPlaceholder('The Jungle Diff'))));
    }
    if (arg === 'hype') {
      if (me().hype) return fail(i, 'You already have a hype horn ready — join a queue to use it! 📣');
      if (bal !== null && bal < P.hype) return fail(i, `That costs ${sp(P.hype)} — you have ${sp(bal)}. Play some inhouses to earn more! 🎮`);
      if (extra !== 'yes') { // a preview first: nothing is paid until "Buy"
        return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(0xf5c542).setTitle('📣 Buy a Hype Horn?').setDescription(`Your next queue join gets a loud entrance. Costs ${sp(P.hype)}, used once.${after(P.hype)}`)],
          components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('sp:buy:hype:yes').setLabel(`Buy for ${spNum(P.hype)}`).setEmoji('📣').setStyle(ButtonStyle.Success).setDisabled(bal < P.hype))] });
      }
      if (!(await charge(i, P.hype, 'market: hype', 'market:hype'))) return;
      me().hype = true;
      bought(i, 'bought a 📣 Hype Horn');
      return ok(i, 'Your next queue join gets a loud entrance! 📣', '📣 Hype Horn Ready');
    }
    if (arg === 'shoutout') {
      return i.showModal(new ModalBuilder().setCustomId('sp:shoutout').setTitle('🎤 Shoutout in General').addLabelComponents(
        new LabelBuilder().setLabel(`Your message (${spNum(P.shoutout)} Studiepoeng)`).setDescription('The board approves it before it\'s posted. If it\'s declined, you get your Studiepoeng back.')
          .setTextInputComponent(new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMinLength(3).setMaxLength(300))));
    }
    if (arg === 'bounty' || arg === 'gift') {
      return i.reply({ flags: MessageFlags.Ephemeral,
        embeds: [new EmbedBuilder().setColor(0xf5c542).setTitle(arg === 'bounty' ? '💰 Who Gets the Bounty?' : '🎁 Who Is the Gift For?')
          .setDescription(arg === 'bounty' ? `From ${sp(P.bountyMin)}. Whoever beats them in an inhouse splits it.` : `Up to ${sp(P.giftPerDay)} a day.`)],
        components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(`sp:pick:${arg}`).setPlaceholder('Pick a player'))] });
    }
    return fail(i, 'That item isn\'t available.');
  }

  if (action === 'color') {
    const choice = COLORS.find((c) => c[0] === i.values?.[0]);
    if (!choice) return fail(i, 'Pick a color from the list.');
    await i.deferUpdate().catch(() => {});
    const guild = i.guild;
    const member = await guild.members.fetch(i.user.id).catch(() => null);
    if (!member) return fail(i, 'I couldn\'t find you in the server.');
    if (!(await charge(i, P.color, 'market: color', 'market:color'))) return;
    const s = me();
    try {
      // One shared role per color, kept just under the bot's own role so the color shows
      let role = guild.roles.cache.find((r) => r.name === `⭐ ${choice[0]}`);
      if (!role) role = await guild.roles.create({ name: `⭐ ${choice[0]}`, color: choice[1], reason: 'Studiepoeng market name color', permissions: [] });
      const top = guild.members.me?.roles?.highest?.position;
      if (top && role.position < top - 1) await role.setPosition(top - 1).catch(() => {});
      if (s.colorRoleId && s.colorRoleId !== role.id) await member.roles.remove(s.colorRoleId).catch(() => {});
      await member.roles.add(role);
      Object.assign(s, { colorRoleId: role.id, colorName: choice[0] });
      (ih(gid).shopRoles ??= []).includes(role.id) || ih(gid).shopRoles.push(role.id);
    } catch (err) {
      addSP(gid, i.user.id, P.color, 'refund: name colour failed', 'market:color'); // refund
      store.save();
      console.error('[shop] color role', err);
      return fail(i, 'I couldn\'t give you the color (my role may be too low in the server settings). You got your Studiepoeng back.');
    }
    bought(i, `got a ${choice[2]} **${choice[0]}** name color`);
    return i.editReply({ embeds: [new EmbedBuilder().setColor(choice[1]).setTitle(`🎨 You're ${choice[0]} Now!`).setDescription('Your name has its new color until the season ends.\n-# Don\'t see it? Another colored role of yours may be higher up.')], components: [] });
  }

  if (action === 'flair') {
    const f = i.values?.[0];
    if (!FLAIRS.includes(f)) return fail(i, 'Pick an emoji from the list.');
    if (!(await charge(i, P.flair, 'market: flair', 'market:flair'))) return;
    me().flair = f;
    bought(i, `got the ${f} queue flair`);
    I().refreshPanel && Object.keys(I().GAMES).forEach((g) => I().refreshPanel(i.client, gid, g).catch(() => {}));
    return i.update({ embeds: [new EmbedBuilder().setColor(0xf5c542).setTitle(`✨ ${f} Is Yours`).setDescription('It shows next to your name in every queue until the season ends.')], components: [] });
  }

  if (action === 'pick') {
    const target = i.values?.[0];
    const user = i.users?.get?.(target);
    if (!target || user?.bot) return fail(i, 'Pick a real player.');
    if (target === i.user.id) return fail(i, arg === 'bounty' ? 'You can\'t put a bounty on yourself. 😄' : 'You can\'t gift yourself. 😄');
    if (balanceOf(gid, target) === null) return fail(i, `<@${target}> isn't registered for any inhouse yet.`);
    store.save();
    return i.showModal(new ModalBuilder().setCustomId(`sp:amount:${arg}:${target}`).setTitle(arg === 'bounty' ? '💰 How Big Is the Bounty?' : '🎁 How Much?').addLabelComponents(
      new LabelBuilder().setLabel(`Studiepoeng (you have ${spNum(balanceOf(gid, i.user.id))})`)
        .setDescription(arg === 'bounty' ? `At least ${P.bountyMin}.` : `Up to ${P.giftPerDay - giftedToday(gid, i.user.id)} more today.`)
        .setTextInputComponent(new TextInputBuilder().setCustomId('amount').setStyle(TextInputStyle.Short).setMaxLength(7).setPlaceholder(arg === 'bounty' ? String(P.bountyMin) : '50'))));
  }

  // Board: approve / decline a shoutout, remove a title
  if (action === 'approve' || action === 'decline' || action === 'rmtitle') {
    if (!isStaff(i.member, gid)) return fail(i, 'Only the board can do that.');
    const d = shopData(gid);
    if (action === 'rmtitle') {
      const s = playerOf(gid, arg)?.shop;
      if (!s?.title) return fail(i, 'That title is already gone.');
      const old = s.title; delete s.title;
      addSP(gid, arg, P.title, 'refund: title removed by the board', 'market:title'); // refund — the board removed it
      store.save();
      I().log(i.client, gid, `🏷️ <@${i.user.id}> removed <@${arg}>'s title *${old}* (refunded)`);
      return i.update({ components: [] }).catch(() => ok(i, 'Title removed and refunded.'));
    }
    const so = d.shoutouts?.[arg];
    if (!so) return fail(i, 'That shoutout was already handled.');
    delete d.shoutouts[arg];
    if (action === 'decline') {
      addSP(gid, so.userId, P.shoutout, 'refund: shoutout declined', 'market:shoutout');
      store.save();
      await i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setTitle('🎤 Shoutout Declined').setDescription(`From <@${so.userId}> — refunded.\n> ${so.text}`)], components: [], allowedMentions: { parse: [] } }).catch(() => {});
      const u = await i.client.users.fetch(so.userId).catch(() => null);
      await u?.send({ embeds: [new EmbedBuilder().setColor(colors.muted).setTitle('🎤 Your Shoutout Wasn\'t Approved').setDescription(`You got your ${sp(P.shoutout)} back.\n> ${so.text}`)] }).catch(() => {});
      return;
    }
    const gen = await generalChannel(i.client, gid);
    const posted = await gen?.send(await shoutoutCard(i.client, gid, so)).catch(() => null);
    store.save();
    await i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle('🎤 Shoutout Approved').setDescription(`From <@${so.userId}>${posted ? ` — [posted](${posted.url})` : ' — but I couldn\'t post it (no general channel set)'}.\n> ${so.text}`)], components: [], allowedMentions: { parse: [] } }).catch(() => {});
    return;
  }
}

function giftedToday(gid, uid) {
  const g = myShop(gid, uid).gifts;
  return g && g.day === new Date().toDateString() ? g.amount : 0;
}

async function generalChannel(client, gid) {
  const d = I().ih(gid);
  const id = d.generalChannelId ?? Object.values(d.games ?? {}).map((g) => g?.announceChannelId).find(Boolean);
  return id ? client.channels.fetch(id).catch(() => null) : null;
}

async function onModal(i) {
  const [, action, arg, target] = i.customId.split(':');
  const gid = i.guildId;
  const { ih, sp, spNum, addSP, balanceOf, store, log } = I();
  const P = PRICE();

  if (action === 'title') {
    const text = i.fields.getTextInputValue('text').trim().replace(/[*_`~|<>@#]/g, '');
    if (text.length < 2) return fail(i, 'That title is too short.');
    if (!(await charge(i, P.title, 'market: title', 'market:title'))) return;
    myShop(gid, i.user.id).title = text;
    bought(i, `is now known as *${text}*`);
    // The board sees every new title with a one-click remove (refunds the player)
    const logCh = ih(gid).logChannelId && await i.client.channels.fetch(ih(gid).logChannelId).catch(() => null);
    await logCh?.send({ embeds: [new EmbedBuilder().setColor(0xf5c542).setDescription(`🏷️ <@${i.user.id}> set their profile title to **${text}**`)], allowedMentions: { parse: [] },
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`sp:rmtitle:${i.user.id}`).setLabel('Remove & refund').setStyle(ButtonStyle.Danger))], keepEmbeds: true }).catch(() => {});
    return ok(i, `Your /profile now says **${text}** until the season ends.`, '🏷️ Title Set');
  }

  if (action === 'shoutout') {
    const text = i.fields.getTextInputValue('text').trim();
    const logCh = ih(gid).logChannelId && await i.client.channels.fetch(ih(gid).logChannelId).catch(() => null);
    if (!logCh) return fail(i, 'Shoutouts aren\'t set up yet (the board needs a staff log channel).');
    if (!(await charge(i, P.shoutout, 'market: shoutout', 'market:shoutout'))) return;
    const d = shopData(gid);
    const id = String(Date.now());
    (d.shoutouts ??= {})[id] = { userId: i.user.id, text, name: i.member?.displayName ?? i.user.username, avatar: i.user.displayAvatarURL?.({ extension: 'png', size: 128 }) ?? null };
    store.save();
    await logCh.send({ embeds: [new EmbedBuilder().setColor(0xf5c542).setTitle('🎤 Shoutout Waiting for Approval').setDescription(`From <@${i.user.id}>:\n> ${text.replace(/\n/g, '\n> ')}`)], allowedMentions: { parse: [] }, keepEmbeds: true,
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`sp:approve:${id}`).setLabel('Approve & post').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`sp:decline:${id}`).setLabel('Decline & refund').setStyle(ButtonStyle.Danger))] }).catch(() => {});
    bought(i, 'sent a 🎤 shoutout for approval');
    return ok(i, 'The board will look at it soon. If it\'s declined, you get your Studiepoeng back.', '🎤 Shoutout Sent');
  }

  if (action === 'amount') {
    const amount = Number(i.fields.getTextInputValue('amount').replace(/[\s.,]/g, ''));
    if (!Number.isInteger(amount) || amount <= 0) return fail(i, 'Type a whole number, like `100`.');
    if (balanceOf(gid, target) === null) return fail(i, 'That player isn\'t registered any more.');
    if (arg === 'bounty') {
      if (amount < P.bountyMin) return fail(i, `The smallest bounty is ${sp(P.bountyMin)}.`);
      if (!(await charge(i, amount, `bounty on <@${target}>`, `bounty:${target}`))) return;
      const pb = ((ih(gid).placedBounties ??= {})[target] ??= { amount: 0, by: [], from: {} });
      pb.amount += amount;
      if (!pb.by.includes(i.user.id)) pb.by.push(i.user.id);
      (pb.from ??= {})[i.user.id] = (pb.from[i.user.id] ?? 0) + amount; // who paid what (for refunds)
      bought(i, `put a ${sp(amount)} bounty on <@${target}>`);
      const chat = await inhouseChat(i.client, gid);
      const ann = chat ? await chat.send(await bountyAnnouncement(i.client, gid, target, amount, pb.amount)).catch(() => null) : null;
      return ok(i, `<@${target}> now has ${sp(pb.amount)} on their head. Whoever beats them in an inhouse splits it! 💰${ann ? `\n-# Announced in ${chat} — you stay anonymous.` : ''}`, '💰 Bounty Placed');
    }
    if (arg === 'gift') {
      const left = P.giftPerDay - giftedToday(gid, i.user.id);
      if (amount > left) return fail(i, left > 0 ? `You can gift ${sp(left)} more today.` : 'You\'ve reached today\'s gift limit — try again tomorrow. 🎁');
      if (!(await charge(i, amount, `gift to <@${target}>`, 'market:gift'))) return;
      addSP(gid, target, amount, `gift from <@${i.user.id}>`, 'market:gift');
      const s = myShop(gid, i.user.id);
      s.gifts = { day: new Date().toDateString(), amount: giftedToday(gid, i.user.id) + amount };
      store.save();
      log(i.client, gid, `🎁 <@${i.user.id}> gifted ${sp(amount)} to <@${target}>`);
      const u = await i.client.users.fetch(target).catch(() => null);
      await u?.send({ embeds: [new EmbedBuilder().setColor(0xf5c542).setTitle('🎁 You Got a Gift!').setDescription(`<@${i.user.id}> sent you ${sp(amount)} Studiepoeng. Spend them in the market! ⭐`)], allowedMentions: { parse: [] } }).catch(() => {});
      return ok(i, `Sent ${sp(amount)} to <@${target}>. 💜`, '🎁 Gift Sent');
    }
  }
}

/** Board: list of bounties players have placed (for "Remove a Bounty"). */
function placedBounties(gid) {
  return Object.entries(I().ih(gid).placedBounties ?? {}).filter(([, b]) => b.amount > 0).sort((a, b) => b[1].amount - a[1].amount);
}

/** Board: remove a placed bounty and give everyone who paid for it their Studiepoeng back. */
async function removeBounty(client, gid, target, byUserId) {
  const { ih, addSP, store, log, sp } = I();
  const pb = ih(gid).placedBounties?.[target];
  if (!pb || !(pb.amount > 0)) return null;
  // Who paid what — older bounties (before amounts were tracked) are split evenly
  let from = pb.from && Object.keys(pb.from).length ? { ...pb.from } : null;
  if (!from) { const each = Math.floor(pb.amount / Math.max(1, pb.by.length)); from = Object.fromEntries(pb.by.map((u) => [u, each])); }
  const paid = Object.values(from).reduce((a, b) => a + b, 0);
  const scale = paid > pb.amount ? pb.amount / paid : 1; // part of it may already have been collected
  const refunds = [];
  for (const [u, amt] of Object.entries(from)) {
    const back = Math.floor(amt * scale);
    if (back > 0) { addSP(gid, u, back, `refund: bounty on <@${target}> removed`, `bounty:${target}`); refunds.push([u, back]); }
  }
  delete ih(gid).placedBounties[target];
  store.save();
  log(client, gid, `🧹 <@${byUserId}> removed the ${sp(pb.amount)} bounty on <@${target}> — refunded ${refunds.map(([u, a]) => `<@${u}> ${sp(a)}`).join(', ') || 'nobody'}`);
  for (const [u, a] of refunds) {
    const user = await client.users.fetch(u).catch(() => null);
    await user?.send({ embeds: [new EmbedBuilder().setColor(0xf5c542).setTitle('💰 Your Bounty Was Removed')
      .setDescription(`The board removed the bounty on <@${target}>. You got your **${sp(a)}** back.`)], allowedMentions: { parse: [] } }).catch(() => {});
  }
  refreshShop(client, gid).catch(() => {});
  return { amount: pb.amount, refunds };
}

/** End of season: take back colors, titles, flair and hype horns (bounties carry over). */
async function clearSeasonItems(client, gid) {
  const d = I().ih(gid);
  for (const p of Object.values(d.players)) if (p.shop) { delete p.shop.colorRoleId; delete p.shop.colorName; delete p.shop.title; delete p.shop.flair; delete p.shop.hype; }
  const guild = await client.guilds.fetch(gid).catch(() => null);
  for (const id of d.shopRoles ?? []) await guild?.roles.delete(id, 'Season ended').catch(() => {});
  d.shopRoles = [];
  shopData(gid).recent = [];
  I().store.save();
  refreshShop(client, gid).catch(() => {});
}

module.exports = { placedBounties, removeBounty, bountyAnnouncement, shoutoutCard, name: 'shop', prefix: 'sp', commands: [], commandNames: [], onButton, onModal, shopMessage, postShop, refreshShop, clearSeasonItems, ITEMS, COLORS };
