// Studiepoeng (virtual, non-monetary points): wallets, ledger, bounties, spectator predictions and /studiepoeng.

const {
  SlashCommandBuilder, EmbedBuilder, MessageFlags, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, SectionBuilder, ThumbnailBuilder,
} = require('discord.js');
const store = require('../../store');
const { inhouse: settings } = require('../../config');
const { ok, fail } = require('../../util/embeds');
const { GAMES } = require('./games');
const { hasAsset } = require('../../util/brand');
const Core = require('./core');
const Lobby = require('./lobby');
const Members = require('./members');
const Results = require('./results');

// ── 💰 Bounties ─────────────────────────────────────────────
const BOUNTY_AT = () => settings.bountyStreak ?? 4;
function bountiesFor(gid, game, entries) {
  const stats = Core.statsOf(gid, game);
  const placed = Core.ih(gid).placedBounties ?? {}; // ⭐ bounties players put on someone with Studiepoeng
  return entries.filter((e) => !Core.isDummy(e.userId) && ((stats[e.userId]?.streak ?? 0) >= BOUNTY_AT() || placed[e.userId]?.amount > 0))
    .map((e) => ({ userId: e.userId, streak: stats[e.userId]?.streak ?? 0, placed: placed[e.userId]?.amount ?? 0 }));
}
/** What a bounty pays: the streak part (from 4 wins) + whatever players put on their head. */
const bountyValue = (b) => ((b.streak ?? 0) >= BOUNTY_AT() ? bountyWorth(b.streak) : 0) + (b.placed ?? 0);

// ── ⭐ Studiepoeng (SP) — the inhouse currency ───────────────
// Everyone who registers gets 500. Spend them on 🔮 predictions (bets), earn them by
// predicting right or by ending someone's 💰 bounty streak.
const SP = '⭐';
const START_SP = () => settings.startStudiepoeng ?? 500;
const MIN_BET = () => settings.minBet ?? 10;
const spNum = (n) => Math.round(n).toLocaleString('en-US').replace(/,/g, ' ');
const sp = (n) => `${SP} **${spNum(n)}**`;
const isRegistered = (gid, uid) => Object.keys(GAMES).some((g) => Core.ih(gid).players[uid]?.[g]);
/** Make sure a registered player has a wallet (500 to start). Returns true if it was just created. */
function ensureWallet(gid, uid) {
  const p = Core.ih(gid).players[uid];
  if (!p || typeof p.sp === 'number' || !isRegistered(gid, uid)) return false;
  p.sp = START_SP();
  p.spStats = { betWon: 0, betLost: 0, bounty: 0, bestWin: 0 };
  ledger(gid, uid, p.sp, p.sp, 'starting balance');
  return true;
}
const balanceOf = (gid, uid) => { ensureWallet(gid, uid); return Core.ih(gid).players[uid]?.sp ?? null; };

// 📒 Studiepoeng ledger: every balance change is written down with a reason and, where it belongs to
// something, a reference (e.g. "match:12", "bounty:<user>", "market:color"). The newest 5000 are kept.
const LEDGER_MAX = 5000;
function ledger(gid, uid, n, bal, why, ref = null) {
  const L = (Core.ih(gid).spLedger ??= []);
  L.push({ t: Date.now(), u: uid, n, bal, why, ...(ref ? { ref } : {}) });
  if (L.length > LEDGER_MAX) L.splice(0, L.length - LEDGER_MAX);
}
/**
 * Change someone's Studiepoeng. Balances never go below 0 (a payment that is too big is cut to what they have,
 * and the ledger shows what was really taken). Returns the new balance, or null if they have no wallet.
 */
function addSP(gid, uid, n, why = 'adjustment', ref = null) {
  ensureWallet(gid, uid);
  const p = Core.ih(gid).players[uid];
  if (!p || typeof p.sp !== 'number' || !Number.isFinite(Number(n))) return null;
  const before = Number.isFinite(p.sp) ? p.sp : 0;
  p.sp = Math.max(0, before + Math.round(n));
  if (p.sp !== before) ledger(gid, uid, p.sp - before, p.sp, why, ref);
  return p.sp;
}
/** The ledger lines for one player (newest first). */
const ledgerOf = (gid, uid, limit = 20) => (Core.ih(gid).spLedger ?? []).filter((x) => x.u === uid).slice(-limit).reverse();
const spStats = (gid, uid) => (Core.ih(gid).players[uid].spStats ??= { betWon: 0, betLost: 0, bounty: 0, bestWin: 0 });

/** What a bounty is worth: 100 at 4 wins, ×1.5 for every extra win (rounded to 5). */
const bountyWorth = (streak) => Math.round(((settings.bountyBase ?? 100) * (settings.bountyGrowth ?? 1.5) ** Math.max(0, streak - BOUNTY_AT())) / 5) * 5;

function betPot(m) {
  const pot = { 1: 0, 2: 0 };
  for (const b of Object.values(m.bets ?? {})) pot[b.team] += b.amount;
  return pot;
}

/** Give every bet back (match cancelled / test match). */
function refundBets(gid, m) {
  for (const [u, b] of Object.entries(m.bets ?? {})) addSP(gid, u, b.amount, 'bet refunded', `match:${m.id}`);
  if (m.bets && Object.keys(m.bets).length) m.betsRefunded = true;
}

/** Pay out: winners get their bet back + a share of the losing side's pot (by how much they bet). */
function settleBets(gid, m) {
  const bets = Object.entries(m.bets ?? {});
  if (!bets.length) return;
  const pot = betPot(m);
  const W = pot[m.winner]; const L = pot[3 - m.winner];
  const results = [];
  for (const [u, b] of bets) {
    const st = spStats(gid, u);
    if (b.team === m.winner) {
      const profit = W ? Math.floor((L * b.amount) / W) : 0;
      addSP(gid, u, b.amount + profit, 'bet won', `match:${m.id}`);
      st.betWon += profit; st.bestWin = Math.max(st.bestWin ?? 0, profit);
      results.push({ u, profit });
    } else {
      st.betLost += b.amount;
      results.push({ u, profit: -b.amount });
    }
  }
  m.betResult = { pot: W + L, results: results.sort((a, b) => b.profit - a.profit) };
}

/** Bounties: the team that ends a streak shares its worth. */
function payBounties(gid, m) {
  for (const b of m.bountyClaims ?? []) {
    const pb = Core.ih(gid).placedBounties?.[b.userId];
    b.placed = Math.min(b.placed ?? 0, pb?.amount ?? 0); // removed by the board during the match → not paid out
    b.worth = bountyValue(b);
    if (pb && b.placed) {
      // Take the collected part off what each buyer still has "in" the bounty (for fair refunds later)
      const left = Math.max(0, pb.amount - b.placed);
      if (pb.from && pb.amount > 0) for (const u of Object.keys(pb.from)) pb.from[u] = Math.floor(pb.from[u] * (left / pb.amount));
      pb.amount = left;
      if (!pb.amount) delete Core.ih(gid).placedBounties[b.userId];
    }
    const hunters = m.teams[b.by - 1].map((p) => p.userId).filter((u) => !Core.isDummy(u) && balanceOf(gid, u) !== null);
    b.share = hunters.length ? Math.floor(b.worth / hunters.length) : 0;
    for (const u of hunters) { addSP(gid, u, b.share, `bounty on <@${b.userId}>`, `match:${m.id}`); spStats(gid, u).bounty += b.share; }
    b.hunters = hunters;
  }
}

function betModal(gid, m, team, uid) {
  const bal = balanceOf(gid, uid) ?? 0;
  const old = m.bets?.[uid];
  const free = bal + (old?.amount ?? 0);
  return new ModalBuilder().setCustomId(`ih:bet:${m.id}:${team}`).setTitle(`🔮 Bet on ${Results.sideName(team)} — Match #${m.id}`).addLabelComponents(
    new LabelBuilder().setLabel(`How many Studiepoeng? (you have ${spNum(free)})`)
      .setDescription(`Min ${MIN_BET()}. Win = your bet back + a share of the other side's bets. Type "all" to go all in.`)
      .setTextInputComponent(new TextInputBuilder().setCustomId('amount').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(9)
        .setPlaceholder(old ? `Now: ${spNum(old.amount)} on ${Results.sideName(old.team)}` : `e.g. ${Math.min(free, 100)}`)));
}

async function onBetModal(i, matchId, team) {
  const gid = i.guildId;
  const m = Core.ih(gid).matches[matchId];
  if (!m || m.status !== 'live') return fail(i, 'This match is over.');
  if (Results.inMatch(m, i.user.id)) return fail(i, 'You\'re playing in this match — no betting on yourself! 😄');
  if (!predictionOpen(m)) return fail(i, 'Betting closed while you were typing. Catch the next one! 🔮');
  const bal = balanceOf(gid, i.user.id);
  if (bal === null) return fail(i, `Register for any inhouse first — you get ${sp(START_SP())} Studiepoeng to start with!`);
  const old = m.bets?.[i.user.id];
  const free = bal + (old?.amount ?? 0);
  const raw = i.fields.getTextInputValue('amount').trim().toLowerCase().replace(/[\s.,]/g, '');
  const amount = ['all', 'alt', 'allin', 'max'].includes(raw) ? free : Number(raw);
  if (!Number.isInteger(amount) || amount <= 0) return fail(i, 'Type a whole number, like `100` (or `all`).');
  if (amount < MIN_BET()) return fail(i, `The smallest bet is ${sp(MIN_BET())}.`);
  if (amount > free) return fail(i, `You only have ${sp(free)}.`);
  if (old) addSP(gid, i.user.id, old.amount, 'bet changed', `match:${m.id}`); // swap the old bet for the new one
  addSP(gid, i.user.id, -amount, 'bet placed', `match:${m.id}`);
  (m.bets ??= {})[i.user.id] = { team: Number(team), amount, at: Date.now() };
  (m.predictions ??= {})[i.user.id] = Number(team);
  store.save();
  Lobby.refreshOngoing(i.client, gid).catch(() => {});
  Core.log(i.client, gid, `🔮 <@${i.user.id}> bet ${sp(amount)} on **${Results.teamLabel(m, Number(team))}** in ${Core.gTag(m.game)} match **#${m.id}**`);
  const pot = betPot(m);
  return ok(i, `${old ? 'Changed to' : 'You bet'} ${sp(amount)} on **${Results.teamLabel(m, Number(team))}** in Match #${m.id}.\n` +
    `Pot right now: 🔵 ${sp(pot[1])} vs 🔴 ${sp(pot[2])}\nYou have ${sp(balanceOf(gid, i.user.id))} left. You can change your bet until <t:${Math.floor((m.createdAt + (settings.predictionMinutes ?? 8) * 60_000) / 1000)}:t>.`, '🔮 Bet placed');
}

/** 💀 Bounty-claimed poster with crossed-out profile pictures (posted in match history). */
async function claimedPoster(client, gid, m) {
  const { crossedAvatar } = require('./claimed');
  const c = new ContainerBuilder().setAccentColor(0xef4444)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 💀 BOUNTY CLAIMED\n-# ${GAMES[m.game].logo} ${GAMES[m.game].name} · Match #${m.id}`));
  const files = [];
  for (const b of m.bountyClaims) {
    const user = await client.users.fetch(b.userId).catch(() => null);
    const pic = await crossedAvatar(user?.displayAvatarURL?.({ extension: 'png', size: 128, forceStatic: true }));
    const text = `### ~~<@${b.userId}>~~\n` +
      `${b.streak >= BOUNTY_AT() ? `🧊 Their **${b.streak}-win streak** is over` : '🎯 The price on their head was collected'}\n` +
      `${SP} **${spNum(b.worth)}** split between ${Results.teamLabel(m, b.by)}${b.hunters?.length ? ` — **+${spNum(b.share)}** each` : ''}`;
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    if (pic) {
      const name = `claimed-${b.userId}.png`;
      files.push({ attachment: pic, name });
      c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(`attachment://${name}`).setDescription('Claimed')));
    } else c.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  }
  return { components: [c], files, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/** ⭐ Richest players (shown under the prediction leaderboard and in /studiepoeng top). */
function richest(gid, n = 10) {
  return Object.entries(Core.ih(gid).players).filter(([u, p]) => typeof p.sp === 'number' && !Members.hasLeft(gid, u))
    .sort((a, b) => b[1].sp - a[1].sp).slice(0, n);
}
function richestEmbed(gid) {
  const medals = ['🥇', '🥈', '🥉'];
  const rows = richest(gid);
  return new EmbedBuilder().setColor(0xf5c542).setThumbnail('attachment://plain').setTitle(`${SP} Studiepoeng — richest players`)
    .setDescription(rows.length ? rows.map(([u, p], k) => `${medals[k] ?? `\`${String(k + 1).padStart(2, '0')}\``} <@${u}> — ${sp(p.sp)}`).join('\n') : '-# Nobody has Studiepoeng yet — register to get 500!');
}

const studiepoengCommand = new SlashCommandBuilder()
  .setName('studiepoeng').setDescription('⭐ Studiepoeng — the inhouse currency')
  .addSubcommand((s) => s.setName('balance').setDescription('How many Studiepoeng you (or someone) have')
    .addUserOption((o) => o.setName('user').setDescription('Whose balance (default: yours)')))
  .addSubcommand((s) => s.setName('top').setDescription('The richest players'))
  .addSubcommand((s) => s.setName('history').setDescription('Where your Studiepoeng came from and went (the last 25 changes)')
    .addUserOption((o) => o.setName('user').setDescription('Staff: someone else\'s history')))
  .addSubcommand((s) => s.setName('give').setDescription('Staff: give (or take, with a minus) Studiepoeng')
    .addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true))
    .addIntegerOption((o) => o.setName('amount').setDescription('How many (negative to take away)').setRequired(true).setMinValue(-100000).setMaxValue(100000))
    .addStringOption((o) => o.setName('reason').setDescription('Why (shown in the staff log)').setMaxLength(200)));

/** 📒 A player's Studiepoeng history: the last 25 changes, newest first, with what they were for. */
function historyEmbed(gid, user, bal) {
  const ui = require('../../util/ui');
  const rows = ledgerOf(gid, user.id, 25);
  const pretty = (why) => String(why).replace(/^staff: <@\d+>/, 'staff');
  return ui.card({
    title: `📒 Studiepoeng History`, kind: 'money',
    lines: [
      `${user.id ? `<@${user.id}> · ` : ''}now ${sp(bal)}`, '',
      ...(rows.length ? rows.map((x) => `${ui.ts(x.t, 'd')} \`${ui.signed(x.n).padStart(6)}\` → ${spNum(x.bal)} · ${ui.fit(pretty(x.why), 70)}${x.ref?.startsWith('match:') ? ` (#${x.ref.slice(6)})` : ''}`)
        : ['No changes recorded yet. Changes are written down from bot version 1.1.0 on.']),
    ],
    note: 'Studiepoeng are just for fun: they can\'t be bought, sold or swapped for money.',
  });
}

async function onStudiepoeng(i) {
  const gid = i.guildId;
  const sub = i.options.getSubcommand();
  if (sub === 'top') {
    return i.reply({ embeds: [richestEmbed(gid)], allowedMentions: { parse: [] }, flags: MessageFlags.Ephemeral });
  }
  if (sub === 'history') {
    const user = i.options.getUser('user') ?? i.user;
    if (user.id !== i.user.id && !Core.isStaff(i.member, gid)) return fail(i, 'You can only see your own Studiepoeng history.');
    const bal = balanceOf(gid, user.id);
    store.save();
    if (bal === null) return fail(i, user.id === i.user.id ? `You don't have Studiepoeng yet — register for any inhouse and you get ${sp(START_SP())}!` : `${user} isn't registered for any inhouse yet.`);
    return i.reply({ embeds: [historyEmbed(gid, user, bal)], allowedMentions: { parse: [] }, flags: MessageFlags.Ephemeral });
  }
  if (sub === 'balance') {
    const user = i.options.getUser('user') ?? i.user;
    const bal = balanceOf(gid, user.id);
    store.save();
    if (bal === null) return fail(i, user.id === i.user.id ? `You don't have Studiepoeng yet — register for any inhouse and you get ${sp(START_SP())}!` : `${user} isn't registered for any inhouse yet.`);
    const st = spStats(gid, user.id);
    const rank = richest(gid, 9999).findIndex(([u]) => u === user.id);
    return i.reply({ embeds: [new EmbedBuilder().setColor(0xf5c542).setAuthor({ name: user.displayName ?? user.username, iconURL: user.displayAvatarURL?.() ?? undefined })
      .setTitle(`${SP} ${spNum(bal)} Studiepoeng`)
      .setDescription([
        rank >= 0 ? `🏦 **#${rank + 1}** richest player` : null,
        `🔮 Predictions: **+${spNum(st.betWon)}** won · **-${spNum(st.betLost)}** lost${st.bestWin ? ` · best win **+${spNum(st.bestWin)}**` : ''}`,
        `💰 Bounties collected: **+${spNum(st.bounty)}**`,
        '-# Bet on matches with 🔮 in #ongoing-matches · end win streaks for bounties',
      ].filter(Boolean).join('\n'))], allowedMentions: { parse: [] }, flags: MessageFlags.Ephemeral });
  }
  // give
  if (!Core.isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can give Studiepoeng.');
  const user = i.options.getUser('user', true);
  const amount = i.options.getInteger('amount', true);
  if (balanceOf(gid, user.id) === null) return fail(i, `${user} isn't registered for any inhouse, so they have no wallet yet.`);
  const reason = i.options.getString('reason');
  const now = addSP(gid, user.id, amount, `staff: <@${i.user.id}>${reason ? ` — ${reason.slice(0, 100)}` : ''}`, 'staff');
  Core.audit(gid, i.user.id, amount >= 0 ? 'Studiepoeng given' : 'Studiepoeng taken', { target: user.id, before: now - amount, after: now, reason: reason ?? undefined });
  store.save();
  Core.log(i.client, gid, `🛠️ <@${i.user.id}> ${amount >= 0 ? 'gave' : 'took'} ${sp(Math.abs(amount))} ${amount >= 0 ? 'to' : 'from'} <@${user.id}> → now ${sp(now)}${reason ? ` — ${reason}` : ''}`);
  return ok(i, `${user} now has ${sp(now)}.`, `${SP} Studiepoeng ${amount >= 0 ? 'given' : 'taken'}`);
}

// ── 🔮 Spectator predictions ────────────────────────────────
const predictionOpen = (m) => m.status === 'live' && Date.now() < m.createdAt + (settings.predictionMinutes ?? 8) * 60_000;
function scorePredictions(gid, m) {
  if (m.test || !m.predictions) return;
  const data = Core.ih(gid);
  const st = ((data.predStats ??= {})[m.game] ??= {});
  let right = 0;
  for (const [u, t] of Object.entries(m.predictions)) {
    const s = (st[u] ??= { c: 0, t: 0 });
    s.t++;
    if (t === m.winner) { s.c++; right++; }
  }
  m.predRight = right;
}
/** 🔮 Prediction leaderboard: one card per game (logo + the top predictor's picture) and the richest players. */
async function predictionBoard(client, gid) {
  const data = Core.ih(gid);
  const medals = ['🥇', '🥈', '🥉'];
  const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  const bar = (p) => '▰'.repeat(Math.round(p * 10)) + '▱'.repeat(10 - Math.round(p * 10));
  const pic = async (u) => {
    if (!/^\d{15,21}$/.test(u) || Core.isDummy(u)) return null;
    const user = await client?.users?.fetch(u).catch(() => null);
    return user?.displayAvatarURL?.({ extension: 'png', size: 128 }) ?? null;
  };
  const withThumb = (c, text, url) => (url ? c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text)).setThumbnailAccessory(new ThumbnailBuilder().setURL(url))) : c.addTextDisplayComponents(new TextDisplayBuilder().setContent(text)));
  const out = [];
  out.push(new ContainerBuilder().setAccentColor(0x8b5cf6).addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `# 🔮 Prediction Leaderboard\nBet ${SP} Studiepoeng on the winner in #ongoing-matches during the **first ${settings.predictionMinutes ?? 8} minutes** of a match.\n-# Call it right → your bet back + a share of the other side's pot.`)));
  for (const def of Object.values(GAMES)) {
    const rows = Object.entries(data.predStats?.[def.key] ?? {}).filter(([, st]) => st.t > 0)
      .sort((a2, b2) => b2[1].c - a2[1].c || (b2[1].c / b2[1].t) - (a2[1].c / a2[1].t) || a2[1].t - b2[1].t).slice(0, 8);
    const c = new ContainerBuilder().setAccentColor(def.color);
    withThumb(c, `## ${def.logo} ${def.name}\n-# ${rows.length ? `${rows.length} predictor${rows.length > 1 ? 's' : ''} so far` : 'No predictions yet — be the first!'}`, hasAsset(`logo-${def.key}.png`) ? `attachment://logo-${def.key}.png` : null);
    if (rows.length) {
      const [u, st] = rows[0];
      c.addSeparatorComponents(sep());
      withThumb(c, `### 👑 <@${u}>\n**${st.c}/${st.t}** called right · **${Math.round((st.c / st.t) * 100)}%**\n\`${bar(st.c / st.t)}\``, await pic(u));
      if (rows.length > 1) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(rows.slice(1).map(([u2, s2], k) => `${medals[k + 1] ?? `\`${String(k + 2).padStart(2, '0')}\``} <@${u2}> · **${s2.c}/${s2.t}** · ${Math.round((s2.c / s2.t) * 100)}%`).join('\n')));
    }
    out.push(c);
  }
  const rich = richest(gid, 8);
  const rc = new ContainerBuilder().setAccentColor(0xf5c542);
  if (rich.length) {
    withThumb(rc, `## ${SP} Richest Players\n### 👑 <@${rich[0][0]}>\n**${spNum(rich[0][1].sp)}** Studiepoeng`, await pic(rich[0][0]));
    if (rich.length > 1) rc.addTextDisplayComponents(new TextDisplayBuilder().setContent(rich.slice(1).map(([u, p2], k) => `${medals[k + 1] ?? `\`${String(k + 2).padStart(2, '0')}\``} <@${u}> · ${SP} ${spNum(p2.sp)}`).join('\n')));
  } else rc.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${SP} Richest Players\n-# Nobody has Studiepoeng yet — register for an inhouse to get 500!`));
  out.push(rc);
  return { components: out, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
function refreshPredictionBoard(client, gid) {
  return Core.serial(`pred:${gid}`, async () => {
    const data = Core.ih(gid);
    if (!data.predBoard?.channelId) return;
    const ch = await client.channels.fetch(data.predBoard.channelId).catch(() => null);
    if (!ch) return;
    const p = await predictionBoard(client, gid);
    const edited = data.predBoard.messageId ? await ch.messages.edit(data.predBoard.messageId, p).catch(() => null) : null;
    if (edited) return;
    // The old-style board can't be turned into the new layout by editing → post a new one and remove the old one
    const msg = await ch.send(p).catch((err) => { console.error('[inhouse] prediction board', err); return null; });
    if (msg) {
      if (data.predBoard.messageId) await ch.messages.delete(data.predBoard.messageId).catch(() => {});
      data.predBoard.messageId = msg.id; store.save();
    }
  });
}

Object.assign(module.exports, {
  BOUNTY_AT, bountiesFor, bountyValue, SP, START_SP, MIN_BET, spNum, sp, isRegistered, ensureWallet, balanceOf, LEDGER_MAX, ledger, addSP, ledgerOf, spStats, bountyWorth, betPot, refundBets, settleBets, payBounties, betModal, onBetModal, claimedPoster, richest, richestEmbed, studiepoengCommand, onStudiepoeng, historyEmbed, predictionOpen, scorePredictions, predictionBoard, refreshPredictionBoard,
});
